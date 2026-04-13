"use client";

import {
  startTransition,
  useCallback,
  useDeferredValue,
  useEffect,
  useRef,
  useState,
} from "react";

import { DiffViewer } from "@/components/diff-viewer";
import { cn } from "@/lib/cn";
import {
  extractDisplayResponseBody,
  formatJson,
  redactJsonKeys,
  REDACTED_JSON_VALUE_MARKER,
  tryParseTextAsJson,
} from "@/lib/json";
import type {
  Provider,
  RelayConfig,
  SavedTurn,
  SavedTurnSummary,
} from "@/lib/types";

type InspectorTab = "payload" | "headers" | "response" | "raw";
type CompareMode = "previous" | "custom" | "none";
type DisplayMode = "changes" | "all";

interface GroupedTurn {
  id: string;
  provider: SavedTurnSummary["provider"];
  sessionId: string;
  turnIndex: number;
  model: string;
  calls: SavedTurnSummary[];
  latestAt: string;
}

interface SessionOption {
  id: string;
  latestAt: string;
}

const defaultRelayConfig: RelayConfig = {
  claudeBaseUrl: "https://api.anthropic.com",
  codexBaseUrl: "https://api.openai.com/v1",
};
const ALL_SESSIONS = "__all_sessions__";
const hiddenPayloadKeys = new Set(["encrypted_content"]);
const payloadLineTruncationLimit = 1000;

const serifTextClass = "font-['Iowan_Old_Style','Palatino_Linotype',serif]";
const monoTextClass =
  "font-['IBM_Plex_Mono','SFMono-Regular','Consolas','Liberation_Mono',monospace]";
const surfaceClass =
  "rounded-[24px] border border-[rgba(45,61,74,0.12)] bg-[rgba(255,252,246,0.82)] shadow-[0_18px_45px_rgba(24,42,55,0.09)] backdrop-blur-[10px] max-[760px]:rounded-[20px]";
const panelClass = cn(surfaceClass, "p-5 max-[760px]:p-4");
const sectionLabelClass =
  "mb-1.5 text-[0.78rem] font-bold uppercase tracking-[0.11em] text-[#5f6e79]";
const panelTitleClass = cn(serifTextClass, "text-[1.48rem]");
const splitRowClass =
  "flex items-center justify-between gap-3 max-[760px]:flex-col max-[760px]:items-stretch";
const panelHeaderClass =
  "mb-[18px] flex items-start justify-between gap-4 max-[760px]:flex-col max-[760px]:items-stretch";
const toolbarGroupClass = "flex flex-wrap items-center gap-2.5";
const toolbarControlsClass =
  "flex flex-wrap items-center justify-end gap-2.5 max-[760px]:justify-stretch";
const diffControlsClass =
  "flex flex-nowrap items-center justify-end gap-2.5 overflow-x-auto pb-1 max-[760px]:justify-start";
const ghostButtonClass =
  "cursor-pointer rounded-full bg-[rgba(18,78,102,0.08)] px-[18px] py-3 font-bold text-[#124e66] transition duration-150 hover:-translate-y-px disabled:cursor-wait disabled:opacity-60";
const inputClass =
  "w-full rounded-[16px] border border-[rgba(18,78,102,0.18)] bg-[rgba(255,255,255,0.8)] px-[14px] py-3 text-[#1d2933] transition [font:inherit] focus:border-[rgba(18,78,102,0.48)] focus:outline-none focus:ring-4 focus:ring-[rgba(18,78,102,0.12)]";
const compactInputClass = cn(inputClass, "min-w-[220px] rounded-[14px] px-3 py-2.5");
const summaryChipClass =
  "inline-flex items-center rounded-full bg-[rgba(18,78,102,0.08)] px-2.5 py-1 text-[0.76rem] font-extrabold text-[#124e66]";
const statusPillBaseClass =
  "inline-flex items-center rounded-full px-2.5 py-1 text-[0.76rem] font-extrabold";
const mutedTextClass = "text-[0.92rem] text-[#5f6e79]";
const statusMessageBaseClass =
  "inline-flex max-w-full items-center whitespace-pre-wrap rounded-[14px] px-3 py-[9px] text-[0.88rem] leading-[1.5]";
const toolbarTabBaseClass =
  "cursor-pointer rounded-[16px] border px-[14px] py-2.5 font-bold transition duration-150 focus-visible:border-[rgba(18,78,102,0.3)] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[rgba(18,78,102,0.12)]";
const toolbarTabInactiveClass =
  "border-transparent bg-[rgba(18,78,102,0.08)] text-[#5f6e79] hover:bg-[rgba(18,78,102,0.14)] hover:text-[#1d2933]";
const toolbarTabActiveClass =
  "border-[rgba(18,78,102,0.18)] bg-[linear-gradient(135deg,#124e66_0%,#0f3f52_100%)] text-white shadow-[0_8px_18px_rgba(18,78,102,0.2)] hover:-translate-y-px hover:text-white";
const providerSwitchClass =
  "grid mb-4 w-full grid-cols-2 gap-1.5 rounded-[20px] border border-[rgba(18,78,102,0.12)] bg-[linear-gradient(180deg,rgba(255,255,255,0.88)_0%,rgba(245,239,228,0.9)_100%)] p-[5px] shadow-[inset_0_1px_0_rgba(255,255,255,0.7),0_8px_20px_rgba(24,42,55,0.05)]";
const providerSwitchItemClass =
  "cursor-pointer whitespace-nowrap rounded-[16px] border border-transparent bg-[rgba(255,255,255,0.32)] px-4 py-3 font-bold leading-[1.2] text-[#5f6e79] transition duration-150 hover:bg-[rgba(255,255,255,0.78)] hover:text-[#1d2933] focus-visible:border-[rgba(18,78,102,0.3)] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[rgba(18,78,102,0.12)]";
const providerSwitchItemActiveClass =
  "border-[rgba(18,78,102,0.18)] bg-[linear-gradient(135deg,#124e66_0%,#0f3f52_100%)] text-white shadow-[0_8px_18px_rgba(18,78,102,0.2)] hover:-translate-y-px hover:text-white";
const modeToggleClass =
  "inline-grid shrink-0 grid-cols-2 gap-1.5 rounded-[18px] border border-[rgba(18,78,102,0.12)] bg-[linear-gradient(180deg,rgba(255,255,255,0.88)_0%,rgba(245,239,228,0.9)_100%)] p-[5px] shadow-[inset_0_1px_0_rgba(255,255,255,0.7),0_8px_20px_rgba(24,42,55,0.05)] max-[760px]:grid-cols-1 max-[760px]:w-full";
const modeToggleItemClass =
  "cursor-pointer whitespace-nowrap rounded-[14px] border border-transparent bg-[rgba(255,255,255,0.32)] px-[14px] py-[9px] font-bold leading-[1.2] text-[#5f6e79] transition duration-150 hover:bg-[rgba(255,255,255,0.78)] hover:text-[#1d2933] focus-visible:border-[rgba(18,78,102,0.3)] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[rgba(18,78,102,0.12)]";
const modeToggleItemActiveClass =
  "border-[rgba(18,78,102,0.18)] bg-[linear-gradient(135deg,#124e66_0%,#0f3f52_100%)] text-white shadow-[0_8px_18px_rgba(18,78,102,0.2)] hover:-translate-y-px hover:text-white";
const plainViewerClass = cn(
  monoTextClass,
  "overflow-auto rounded-[20px] border border-[rgba(18,78,102,0.12)] bg-[rgba(255,255,255,0.58)] px-[18px] py-4 text-[0.9rem] leading-[1.6] whitespace-pre-wrap break-words max-h-[min(78vh,1200px)]",
);

function providerLabel(provider: Provider) {
  return provider === "claude" ? "Claude Code" : "Codex";
}

function formatMaybeJson(value: unknown): string {
  if (typeof value === "string") {
    const parsed = tryParseTextAsJson(value);
    return parsed === null ? value : formatJson(parsed);
  }
  return formatJson(value);
}

function formatPayloadForDisplay(value: unknown, hideNoiseFields: boolean): string {
  if (!hideNoiseFields) {
    return formatMaybeJson(value);
  }

  const normalizedValue =
    typeof value === "string" ? (tryParseTextAsJson(value) ?? value) : value;

  return formatMaybeJson(redactJsonKeys(normalizedValue, hiddenPayloadKeys));
}

function extractJsonStringValue(line: string): string | null {
  const colonIndex = line.indexOf(":");
  if (colonIndex === -1) {
    return null;
  }

  let startIndex = colonIndex + 1;
  while (startIndex < line.length && /\s/.test(line[startIndex])) {
    startIndex += 1;
  }

  if (line[startIndex] !== '"') {
    return null;
  }

  let escaped = false;
  let endIndex = startIndex + 1;

  while (endIndex < line.length) {
    const character = line[endIndex];
    if (escaped) {
      escaped = false;
      endIndex += 1;
      continue;
    }

    if (character === "\\") {
      escaped = true;
      endIndex += 1;
      continue;
    }

    if (character === '"') {
      break;
    }

    endIndex += 1;
  }

  if (line[endIndex] !== '"') {
    return null;
  }

  try {
    const parsed = JSON.parse(line.slice(startIndex, endIndex + 1)) as unknown;
    return typeof parsed === "string" ? parsed : null;
  } catch {
    return null;
  }
}

function extractJsonLineKey(line: string): string | null {
  const match = line.match(/^\s*"([^"\\]+)"\s*:/);
  return match?.[1] ?? null;
}

function expandEscapedLineBreaks(value: string): string {
  return value
    .replace(/\r\n/g, "\n")
    .replace(/\\r\\n/g, "\n")
    .replace(/\\n/g, "\n");
}

function buildPayloadLinePreview(line: string) {
  const parsedValue = extractJsonStringValue(line);
  const key = extractJsonLineKey(line);
  const normalizedValue =
    parsedValue === REDACTED_JSON_VALUE_MARKER ? "hidden" : parsedValue;

  return {
    key,
    originalLine: line,
    expandedText: expandEscapedLineBreaks(normalizedValue ?? line),
  };
}

function shortId(value: string) {
  if (!value) {
    return "unknown";
  }
  if (value.length <= 16) {
    return value;
  }
  return `${value.slice(0, 8)}...${value.slice(-6)}`;
}

function statusTone(call: SavedTurnSummary) {
  return cn(
    statusPillBaseClass,
    call.response.ok ? "bg-[#e6f7eb] text-[#17623a]" : "bg-[#fde9e4] text-[#a5432c]",
  );
}

function statusMessageTone(kind: "success" | "error") {
  return cn(
    statusMessageBaseClass,
    kind === "success"
      ? "bg-[#e6f7eb] text-[#17623a]"
      : "bg-[#fde9e4] text-[#a5432c]",
  );
}

function inspectorTabHint(tab: InspectorTab) {
  if (tab === "payload") {
    return "Payload shows the captured request body. In the current transparent relay, the client payload and upstream payload are identical, so they are merged into one view. Click a payload line to expand escaped multi-line string values. Long lines can be truncated in-place without changing diff matching.";
  }

  if (tab === "headers") {
    return "Headers shows both the client headers received by the relay and the sanitized headers forwarded upstream.";
  }

  if (tab === "response") {
    return "Response shows the readable final result. For JSON responses it shows the completed response JSON, and for SSE responses it shows the final response reconstructed from streamed events, including tool use and other structured output.";
  }

  return "Raw response shows the upstream body exactly as captured before any display-friendly extraction.";
}

function inspectorTabLabel(tab: InspectorTab) {
  if (tab === "raw") {
    return "raw response";
  }
  return tab;
}

function groupTurns(calls: SavedTurnSummary[]) {
  const grouped = new Map<string, GroupedTurn>();

  for (const call of calls) {
    const existing = grouped.get(call.turnId);
    if (!existing) {
      grouped.set(call.turnId, {
        id: call.turnId,
        provider: call.provider,
        sessionId: call.sessionId,
        turnIndex: call.turnIndex,
        model: call.model,
        calls: [call],
        latestAt: call.createdAt,
      });
      continue;
    }

    existing.calls.push(call);
    if (call.createdAt > existing.latestAt) {
      existing.latestAt = call.createdAt;
    }
  }

  return [...grouped.values()]
    .map((turn) => ({
      ...turn,
      calls: [...turn.calls].sort((left, right) => left.callIndex - right.callIndex),
    }))
    .sort((left, right) => right.latestAt.localeCompare(left.latestAt));
}

function buildSessionOptions(calls: SavedTurnSummary[]) {
  const sessions = new Map<string, SessionOption>();

  for (const call of calls) {
    const existing = sessions.get(call.sessionId);
    if (!existing) {
      sessions.set(call.sessionId, {
        id: call.sessionId,
        latestAt: call.createdAt,
      });
      continue;
    }

    if (call.createdAt > existing.latestAt) {
      existing.latestAt = call.createdAt;
    }
  }

  return [...sessions.values()].sort((left, right) =>
    right.latestAt.localeCompare(left.latestAt),
  );
}

function sortCallsForComparison(calls: SavedTurnSummary[]) {
  return [...calls].sort((left, right) => {
    const createdAtOrder = left.createdAt.localeCompare(right.createdAt);
    if (createdAtOrder !== 0) {
      return createdAtOrder;
    }

    const turnOrder = left.turnIndex - right.turnIndex;
    if (turnOrder !== 0) {
      return turnOrder;
    }

    const callOrder = left.callIndex - right.callIndex;
    if (callOrder !== 0) {
      return callOrder;
    }

    return left.id.localeCompare(right.id);
  });
}

async function copyText(value: string) {
  await navigator.clipboard.writeText(value);
}

export function HarnessViewerApp() {
  const [relayConfig, setRelayConfig] = useState<RelayConfig>(defaultRelayConfig);
  const [proxyOrigin, setProxyOrigin] = useState("");
  const [selectedProvider, setSelectedProvider] = useState<Provider>("codex");
  const [selectedSessionId, setSelectedSessionId] = useState(ALL_SESSIONS);
  const [calls, setCalls] = useState<SavedTurnSummary[]>([]);
  const [callDetailsById, setCallDetailsById] = useState<Record<string, SavedTurn>>(
    {},
  );
  const [selectedCallId, setSelectedCallId] = useState("");
  const [compareMode, setCompareMode] = useState<CompareMode>("previous");
  const [displayMode, setDisplayMode] = useState<DisplayMode>("all");
  const [compareCallId, setCompareCallId] = useState("");
  const [tab, setTab] = useState<InspectorTab>("payload");
  const [hidePayloadNoise, setHidePayloadNoise] = useState(false);
  const [truncatePayloadLines, setTruncatePayloadLines] = useState(true);
  const [foldCommand, setFoldCommand] = useState<{
    action: "expand-all" | "collapse-all";
    nonce: number;
  } | null>(null);
  const [expandedPayloadLine, setExpandedPayloadLine] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(true);
  const [busyMessage, setBusyMessage] = useState("Loading relay state...");
  const [errorMessage, setErrorMessage] = useState("");
  const [successMessage, setSuccessMessage] = useState("");
  const callDetailsRef = useRef<Record<string, SavedTurn>>({});
  const inFlightCallIdsRef = useRef<Set<string>>(new Set());

  async function refreshHistory() {
    const response = await fetch("/api/history", { cache: "no-store" });
    const json = (await response.json()) as {
      calls?: SavedTurnSummary[];
      turns?: SavedTurnSummary[];
    };
    const nextCalls = Array.isArray(json.calls)
      ? json.calls
      : Array.isArray(json.turns)
        ? json.turns
        : [];
    const nextCallIds = new Set(nextCalls.map((call) => call.id));

    inFlightCallIdsRef.current = new Set(
      [...inFlightCallIdsRef.current].filter((id) => nextCallIds.has(id)),
    );

    startTransition(() => {
      setCalls(nextCalls);
      setCallDetailsById((current) => {
        const nextEntries = Object.fromEntries(
          Object.entries(current).filter(([id]) => nextCallIds.has(id)),
        );

        return Object.keys(nextEntries).length === Object.keys(current).length
          ? current
          : nextEntries;
      });
      setSelectedCallId((current) => {
        if (current && nextCalls.some((call) => call.id === current)) {
          return current;
        }
        return "";
      });
    });
  }

  useEffect(() => {
    callDetailsRef.current = callDetailsById;
  }, [callDetailsById]);

  const ensureCallLoaded = useCallback(async (id: string) => {
    if (
      !id ||
      callDetailsRef.current[id] ||
      inFlightCallIdsRef.current.has(id)
    ) {
      return;
    }

    inFlightCallIdsRef.current.add(id);

    try {
      const response = await fetch(`/api/history/${encodeURIComponent(id)}`, {
        cache: "no-store",
      });
      const json = (await response.json()) as { turn?: SavedTurn; error?: string };

      if (!response.ok || !json.turn) {
        throw new Error(json.error || "Failed to load call details.");
      }

      startTransition(() => {
        setCallDetailsById((current) => {
          if (current[id]) {
            return current;
          }
          return {
            ...current,
            [id]: json.turn!,
          };
        });
      });
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Failed to load call details.",
      );
    } finally {
      inFlightCallIdsRef.current.delete(id);
    }
  }, []);

  async function refreshConfig() {
    const response = await fetch("/api/config", { cache: "no-store" });
    const json = (await response.json()) as { config?: RelayConfig };

    if (json.config) {
      startTransition(() => {
        setRelayConfig(json.config ?? defaultRelayConfig);
      });
    }
  }

  useEffect(() => {
    let active = true;
    let timer: number | undefined;

    async function boot() {
      try {
        if (typeof window !== "undefined") {
          setProxyOrigin(window.location.origin);
        }
        await Promise.all([refreshConfig(), refreshHistory()]);
      } catch (error) {
        if (active) {
          setErrorMessage(
            error instanceof Error ? error.message : "Failed to load relay state.",
          );
        }
      } finally {
        if (active) {
          setIsBusy(false);
          setBusyMessage("");
        }
      }

      timer = window.setInterval(() => {
        void refreshHistory();
      }, 2500);
    }

    void boot();
    return () => {
      active = false;
      if (timer) {
        window.clearInterval(timer);
      }
    };
  }, []);

  const providerCalls = calls.filter((call) => call.provider === selectedProvider);
  const sessionOptions = buildSessionOptions(providerCalls);
  const visibleCalls =
    selectedSessionId === ALL_SESSIONS
      ? providerCalls
      : providerCalls.filter((call) => call.sessionId === selectedSessionId);
  const visibleCallsForComparison = sortCallsForComparison(visibleCalls);
  const turns = groupTurns(visibleCalls);
  const providerCallOptions = turns.flatMap((turn) => turn.calls);
  const selectedCallSummary =
    visibleCalls.find((call) => call.id === selectedCallId) ??
    turns[0]?.calls.at(-1) ??
    null;
  const selectedCall = selectedCallSummary
    ? callDetailsById[selectedCallSummary.id] ?? null
    : null;
  const selectedTurn = selectedCallSummary
    ? turns.find((turn) => turn.id === selectedCallSummary.turnId) ?? null
    : null;

  useEffect(() => {
    setSelectedSessionId(ALL_SESSIONS);
  }, [selectedProvider]);

  useEffect(() => {
    if (
      selectedSessionId !== ALL_SESSIONS &&
      !sessionOptions.some((session) => session.id === selectedSessionId)
    ) {
      setSelectedSessionId(ALL_SESSIONS);
    }
  }, [selectedSessionId, sessionOptions]);

  useEffect(() => {
    if (!selectedCallId || !visibleCalls.some((call) => call.id === selectedCallId)) {
      setSelectedCallId(turns[0]?.calls.at(-1)?.id ?? "");
    }
  }, [selectedCallId, turns, visibleCalls]);

  useEffect(() => {
    if (compareCallId && !visibleCalls.some((call) => call.id === compareCallId)) {
      setCompareCallId("");
    }
  }, [compareCallId, visibleCalls]);

  useEffect(() => {
    setExpandedPayloadLine(null);
  }, [
    compareCallId,
    compareMode,
    displayMode,
    hidePayloadNoise,
    selectedCallId,
    selectedProvider,
    selectedSessionId,
    tab,
    truncatePayloadLines,
  ]);

  useEffect(() => {
    if (!expandedPayloadLine) {
      return;
    }

    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setExpandedPayloadLine(null);
      }
    }

    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [expandedPayloadLine]);

  const selectedCallIndex = selectedCallSummary
    ? visibleCallsForComparison.findIndex((call) => call.id === selectedCallSummary.id)
    : -1;
  const previousCallSummary =
    selectedCallIndex > 0
      ? visibleCallsForComparison[selectedCallIndex - 1]
      : null;
  const customCompareCallSummary =
    providerCallOptions.find((call) => call.id === compareCallId) ?? null;
  const compareCallSummary =
    compareMode === "previous"
      ? previousCallSummary
      : compareMode === "custom"
        ? customCompareCallSummary
        : null;
  const compareCall = compareCallSummary
    ? callDetailsById[compareCallSummary.id] ?? null
    : null;
  const supportsDiff = tab === "payload" || tab === "headers";

  useEffect(() => {
    if (selectedCallSummary) {
      void ensureCallLoaded(selectedCallSummary.id);
    }
  }, [ensureCallLoaded, selectedCallSummary]);

  useEffect(() => {
    if (compareCallSummary) {
      void ensureCallLoaded(compareCallSummary.id);
    }
  }, [compareCallSummary, ensureCallLoaded]);

  const isSelectedCallLoading = Boolean(selectedCallSummary && !selectedCall);
  const isCompareCallLoading = Boolean(compareCallSummary && !compareCall);
  const currentPanelText = !selectedCall
    ? ""
    : tab === "payload"
      ? formatPayloadForDisplay(selectedCall.request.upstreamPayload, hidePayloadNoise)
      : tab === "headers"
        ? formatJson({
          incoming: selectedCall.request.incomingHeaders,
          upstream: selectedCall.request.headers,
        })
        : tab === "response"
          ? formatMaybeJson(
            extractDisplayResponseBody(
              selectedCall.provider,
              selectedCall.response.mode,
              selectedCall.response.body,
            ),
          )
          : formatMaybeJson(selectedCall.response.body);

  const comparePanelText = !compareCall
    ? null
    : tab === "payload"
      ? formatPayloadForDisplay(compareCall.request.upstreamPayload, hidePayloadNoise)
      : tab === "headers"
        ? formatJson({
          incoming: compareCall.request.incomingHeaders,
          upstream: compareCall.request.headers,
        })
        : tab === "response"
          ? formatMaybeJson(
            extractDisplayResponseBody(
              compareCall.provider,
              compareCall.response.mode,
              compareCall.response.body,
            ),
          )
          : formatMaybeJson(compareCall.response.body);

  const deferredCurrentPanelText = useDeferredValue(currentPanelText);
  const deferredComparePanelText = useDeferredValue(comparePanelText);
  const expandedPayloadLinePreview = expandedPayloadLine
    ? buildPayloadLinePreview(expandedPayloadLine)
    : null;

  const claudeProxyUrl = proxyOrigin
    ? `${proxyOrigin}/api/relay/claude`
    : "/api/relay/claude";
  const codexProxyUrl = proxyOrigin
    ? `${proxyOrigin}/api/relay/codex`
    : "/api/relay/codex";
  const activeProxyUrl = selectedProvider === "claude" ? claudeProxyUrl : codexProxyUrl;
  const activeBaseUrl =
    selectedProvider === "claude"
      ? relayConfig.claudeBaseUrl
      : relayConfig.codexBaseUrl;

  async function handleSaveConfig() {
    setIsBusy(true);
    setBusyMessage("Saving relay config...");
    setErrorMessage("");
    setSuccessMessage("");

    try {
      const response = await fetch("/api/config", {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify(relayConfig),
      });
      const json = (await response.json()) as {
        config?: RelayConfig;
        error?: string;
      };

      if (!response.ok || !json.config) {
        throw new Error(json.error || "Failed to save relay config.");
      }

      setRelayConfig(json.config);
      setSuccessMessage("Relay config saved.");
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Failed to save relay config.",
      );
    } finally {
      setIsBusy(false);
      setBusyMessage("");
    }
  }

  async function handleClearHistory() {
    setIsBusy(true);
    setBusyMessage("Clearing captured calls...");
    setErrorMessage("");
    setSuccessMessage("");

    try {
      const response = await fetch("/api/history", { method: "DELETE" });
      if (!response.ok) {
        throw new Error("Failed to clear history.");
      }

      startTransition(() => {
        setCalls([]);
        setCallDetailsById({});
        setSelectedCallId("");
      });
      setSuccessMessage("History cleared.");
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Failed to clear history.",
      );
    } finally {
      setIsBusy(false);
      setBusyMessage("");
    }
  }

  return (
    <main className="mx-auto w-[min(1480px,calc(100vw-40px))] pb-11 pt-9 max-[760px]:w-[min(100vw-24px,100%)] max-[760px]:pb-7 max-[760px]:pt-[18px] max-[720px]:pt-[22px]">
      <section className="mb-[18px] grid items-stretch gap-[22px] [grid-template-columns:minmax(0,1.6fr)_minmax(280px,0.8fr)] max-[1160px]:grid-cols-1">
        <div>
          <p className="mb-[10px] text-[0.84rem] font-bold uppercase tracking-[0.14em] text-[#124e66]">
            Harness Viewer
          </p>
          <h1 className={cn(serifTextClass, "max-w-none text-[clamp(1.9rem,3vw,3.2rem)] leading-[0.95]")}>
            Transparent relay for Claude Code and Codex.
          </h1>
          <p className="mt-3 max-w-[58ch] text-[1.02rem] leading-[1.6] text-[#5f6e79]">
            Inspect real LLM payloads with the reading experience centered on the
            inspector instead of the setup flow.
          </p>
        </div>

        <div className={cn(surfaceClass, "self-end p-[22px] max-[760px]:p-4")}>
          <span className="mb-3 block text-[0.76rem] uppercase tracking-[0.12em] text-[#5f6e79]">
            Live capture
          </span>
          <strong className="mb-2.5 block text-[1.25rem]">{visibleCalls.length} visible calls</strong>
          <p className="m-0 leading-[1.6] text-[#5f6e79]">
            Reading stays focused on the inspector while setup and navigation stay
            available but quieter.
          </p>
        </div>
      </section>

      <section
        className={cn(
          panelClass,
          "mb-[18px] border-[rgba(18,78,102,0.08)] bg-[rgba(255,252,246,0.72)] shadow-[0_10px_24px_rgba(24,42,55,0.045)]",
        )}
      >
        <div className={cn(panelHeaderClass, "mb-2.5")}>
          <div>
            <p className={sectionLabelClass}>Setup</p>
            <h2 className={panelTitleClass}>Relay configuration</h2>
          </div>
          <div className={toolbarControlsClass}>
            <button
              className={ghostButtonClass}
              onClick={() => void copyText(activeProxyUrl)}
              type="button"
            >
              Copy relay URL
            </button>
          </div>
        </div>

        <div className={providerSwitchClass} role="tablist" aria-label="Provider switch">
          {(["claude", "codex"] as Provider[]).map((provider) => (
            <button
              aria-selected={selectedProvider === provider}
              className={cn(
                providerSwitchItemClass,
                selectedProvider === provider && providerSwitchItemActiveClass,
              )}
              key={provider}
              onClick={() => setSelectedProvider(provider)}
              role="tab"
              type="button"
            >
              {providerLabel(provider)}
            </button>
          ))}
        </div>

        <div className="mb-2 flex flex-wrap gap-2.5">
          <span className={summaryChipClass}>{providerLabel(selectedProvider)}</span>
          <span className="inline-flex max-w-full items-center rounded-full bg-[rgba(18,78,102,0.06)] px-3 py-2 text-[#5f6e79] [overflow-wrap:anywhere]">
            Relay: {activeProxyUrl}
          </span>
          <span className="inline-flex max-w-full items-center rounded-full bg-[rgba(18,78,102,0.06)] px-3 py-2 text-[#5f6e79] [overflow-wrap:anywhere]">
            Upstream: {activeBaseUrl}
          </span>
        </div>

        <div className="mb-[18px] grid gap-[10px]">
          {[
            `Start Harness Viewer and copy the relay URL for ${providerLabel(selectedProvider)}.`,
            "Set your local client base URL to the relay URL. Keep the same key.",
            "Interact with Claude Code or Codex. Calls will appear below automatically.",
          ].map((step, index) => (
            <div
              className="grid items-start gap-3 rounded-[18px] border border-[rgba(18,78,102,0.1)] bg-[rgba(255,255,255,0.5)] px-[14px] py-3 [grid-template-columns:36px_minmax(0,1fr)]"
              key={step}
            >
              <span className="grid h-9 w-9 place-items-center rounded-full bg-[rgba(18,78,102,0.1)] font-extrabold text-[#124e66]">
                {index + 1}
              </span>
              <p className="m-0 leading-[1.55] text-[#5f6e79]">{step}</p>
            </div>
          ))}
        </div>

        <div className="grid grid-cols-1 gap-[14px]">
          <div className="rounded-[20px] border border-[rgba(18,78,102,0.12)] bg-[rgba(255,255,255,0.68)] p-4">
            <p className={sectionLabelClass}>{providerLabel(selectedProvider)} relay URL</p>
            <div
              className={cn(
                splitRowClass,
                "mb-[14px] rounded-[16px] bg-[rgba(18,78,102,0.06)] px-[14px] py-3",
              )}
            >
              <code className={cn(monoTextClass, "block min-w-0 text-[0.84rem] leading-[1.55] [overflow-wrap:anywhere]")}>
                {activeProxyUrl}
              </code>
              <button
                className={ghostButtonClass}
                onClick={() => void copyText(activeProxyUrl)}
                type="button"
              >
                Copy
              </button>
            </div>

            <label className="mb-[14px] grid gap-2">
              <span className="text-[0.92rem] font-bold">
                {providerLabel(selectedProvider)} upstream base URL
              </span>
              <input
                className={inputClass}
                value={activeBaseUrl}
                onChange={(event) =>
                  setRelayConfig((current) =>
                    selectedProvider === "claude"
                      ? {
                        ...current,
                        claudeBaseUrl: event.target.value,
                      }
                      : {
                        ...current,
                        codexBaseUrl: event.target.value,
                      },
                  )
                }
              />
            </label>
          </div>
        </div>

        <div className="mt-4 flex items-start justify-between gap-[18px] max-[720px]:flex-col">
          <button
            className={ghostButtonClass}
            onClick={() => void handleSaveConfig()}
            type="button"
            disabled={isBusy}
          >
            Save upstream URL
          </button>

          <div className="mt-[18px] grid flex-1 justify-items-start gap-2">
            {busyMessage ? <span className={mutedTextClass}>{busyMessage}</span> : null}
            {successMessage ? (
              <span className={statusMessageTone("success")}>{successMessage}</span>
            ) : null}
            {errorMessage ? (
              <span className={statusMessageTone("error")}>{errorMessage}</span>
            ) : null}
          </div>
        </div>
      </section>

      <section className="grid items-start gap-[22px] [grid-template-columns:minmax(290px,340px)_minmax(0,1fr)] max-[1160px]:grid-cols-1">
        <aside
          className={cn(
            panelClass,
            "sticky top-5 self-start bg-[rgba(255,252,246,0.62)] shadow-[0_10px_26px_rgba(24,42,55,0.05)] max-[1160px]:static",
          )}
        >
          <div className={panelHeaderClass}>
            <div>
              <p className={sectionLabelClass}>Navigation</p>
              <h2 className={panelTitleClass}>{providerLabel(selectedProvider)} turns and calls</h2>
            </div>
            <div className={toolbarControlsClass}>
              <button
                className={ghostButtonClass}
                onClick={() => void refreshHistory()}
                type="button"
              >
                Refresh
              </button>
              <button
                className={ghostButtonClass}
                onClick={() => void handleClearHistory()}
                type="button"
                disabled={isBusy || calls.length === 0}
              >
                Clear
              </button>
            </div>
          </div>

          <label className="mb-[14px] grid gap-2">
            <span className="text-[0.92rem] font-bold">Session</span>
            <select
              className={inputClass}
              value={selectedSessionId}
              onChange={(event) => setSelectedSessionId(event.target.value)}
            >
              <option value={ALL_SESSIONS}>All sessions</option>
              {sessionOptions.map((session) => (
                <option key={session.id} value={session.id}>
                  {`session ${shortId(session.id)}`}
                </option>
              ))}
            </select>
          </label>

          <div className="mb-[14px] flex flex-wrap gap-2 border-b border-[rgba(18,78,102,0.08)] pb-[14px]">
            <span className={summaryChipClass}>{providerLabel(selectedProvider)}</span>
            <span className={summaryChipClass}>{turns.length} turns</span>
            <span className={summaryChipClass}>{visibleCalls.length} calls</span>
          </div>

          <div className="grid max-h-[440px] gap-4 overflow-auto pr-1">
            {turns.length === 0 ? (
              <div className="grid min-h-[220px] place-items-center gap-2.5 text-center text-[#5f6e79]">
                <strong className="m-0">No calls captured yet.</strong>
                <p className="m-0">
                  Use the {providerLabel(selectedProvider)} relay URL and start interacting with
                  your client.
                </p>
              </div>
            ) : (
              turns.map((turn) => (
                <section
                  className="grid gap-3 rounded-[20px] border border-[rgba(18,78,102,0.12)] bg-[rgba(255,255,255,0.58)] p-[14px]"
                  key={turn.id}
                >
                  <div
                    className={cn(
                      "rounded-[12px] border-l-4 bg-transparent px-0.5 pb-0.5 pl-3 pt-1 transition duration-150",
                      turn.id === selectedTurn?.id
                        ? "border-[#124e66] bg-[rgba(18,78,102,0.04)]"
                        : "border-[rgba(18,78,102,0.16)]",
                    )}
                  >
                    <div className={splitRowClass}>
                      <span className="font-extrabold">{turn.provider} · turn {turn.turnIndex}</span>
                      <span className={cn(statusPillBaseClass, "bg-[rgba(18,78,102,0.08)] text-[#124e66]")}>
                        {turn.calls.length} calls
                      </span>
                    </div>
                    <div className={cn(splitRowClass, "mt-1.5 text-[0.83rem] text-[#5f6e79]")}>
                      <span>session {shortId(turn.sessionId)}</span>
                      <span>{new Date(turn.latestAt).toLocaleString()}</span>
                    </div>
                  </div>

                  <div className="grid gap-2.5 border-l border-dashed border-[rgba(18,78,102,0.12)] pl-2.5 max-[760px]:border-l-0 max-[760px]:pl-0">
                    {turn.calls.map((call) => (
                      <button
                        className={cn(
                          "cursor-pointer rounded-[18px] border border-[rgba(18,78,102,0.12)] bg-[rgba(255,255,255,0.7)] p-[14px] text-left transition duration-150 hover:-translate-y-px hover:border-[rgba(18,78,102,0.3)]",
                          call.id === selectedCallSummary?.id &&
                          "border-[rgba(18,78,102,0.36)] bg-[linear-gradient(180deg,rgba(18,78,102,0.12),rgba(18,78,102,0.06))]",
                        )}
                        key={call.id}
                        onClick={() => setSelectedCallId(call.id)}
                        type="button"
                      >
                        <div className={splitRowClass}>
                          <strong>Call {call.callIndex}</strong>
                          <span className={statusTone(call)}>{call.response.status}</span>
                        </div>
                        <div className={cn(splitRowClass, "mt-1.5 text-[0.82rem] text-[#5f6e79]")}>
                          <span>{call.requestPath}</span>
                          <span>{new Date(call.createdAt).toLocaleTimeString()}</span>
                        </div>
                        <p className="mt-2.5 overflow-hidden leading-[1.55] text-[#5f6e79] [display:-webkit-box] [-webkit-box-orient:vertical] [-webkit-line-clamp:2]">
                          {call.response.preview || call.model}
                        </p>
                      </button>
                    ))}
                  </div>
                </section>
              ))
            )}
          </div>
        </aside>

        <section className={cn(panelClass, "min-h-[820px] max-[1160px]:min-h-0")}>
          <div className={panelHeaderClass}>
            <div>
              <p className={sectionLabelClass}>Inspector</p>
              <h2 className={panelTitleClass}>
                {selectedCallSummary
                  ? `Turn ${selectedCallSummary.turnIndex} · Call ${selectedCallSummary.callIndex}`
                  : "Select a call"}
              </h2>
            </div>
          </div>

          {selectedCallSummary ? (
            <>
              <div className="mb-4 flex flex-wrap gap-2">
                <span className={summaryChipClass}>{selectedCallSummary.provider}</span>
                <span className={summaryChipClass}>{selectedCallSummary.model}</span>
                <span className={summaryChipClass}>session {shortId(selectedCallSummary.sessionId)}</span>
                <span className={summaryChipClass}>{selectedCallSummary.requestPath}</span>
              </div>

              <div className="sticky top-0 z-[2] mb-[14px] flex flex-wrap items-center justify-between gap-3 bg-[linear-gradient(180deg,rgba(255,252,246,0.96)_0%,rgba(255,252,246,0.88)_76%,rgba(255,252,246,0)_100%)] py-[10px] pb-[14px] backdrop-blur-[4px] max-[760px]:flex-col max-[760px]:items-stretch">
                <div className={toolbarGroupClass}>
                  {(["payload", "headers", "response", "raw"] as InspectorTab[]).map(
                    (item) => (
                      <button
                        className={cn(
                          toolbarTabBaseClass,
                          tab === item ? toolbarTabActiveClass : toolbarTabInactiveClass,
                        )}
                        key={item}
                        onClick={() => setTab(item)}
                        type="button"
                      >
                        {inspectorTabLabel(item)}
                      </button>
                    ),
                  )}
                </div>

                {supportsDiff ? (
                  <div className={diffControlsClass}>

                    {tab === "payload" ? (
                      <div className="flex shrink-0 flex-col items-end gap-2 max-[760px]:items-stretch">
                        <div className="flex flex-wrap justify-end gap-2.5 max-[760px]:justify-stretch">
                          <button
                            aria-pressed={hidePayloadNoise}
                            className={cn(
                              toolbarTabBaseClass,
                              "min-w-[172px] shrink-0 whitespace-nowrap text-center",
                              hidePayloadNoise
                                ? toolbarTabActiveClass
                                : toolbarTabInactiveClass,
                            )}
                            onClick={() => setHidePayloadNoise((current) => !current)}
                            type="button"
                          >
                            {hidePayloadNoise ? "Show noise fields" : "Hide noise fields"}
                          </button>
                          <button
                            aria-pressed={truncatePayloadLines}
                            className={cn(
                              toolbarTabBaseClass,
                              "min-w-[184px] shrink-0 whitespace-nowrap text-center",
                              truncatePayloadLines
                                ? toolbarTabActiveClass
                                : toolbarTabInactiveClass,
                            )}
                            onClick={() => setTruncatePayloadLines((current) => !current)}
                            type="button"
                          >
                            {truncatePayloadLines ? "Show full lines" : "Truncate long lines"}
                          </button>
                        </div>


                      </div>
                    ) : null}

                    <div className={modeToggleClass} role="tablist" aria-label="Diff display mode">
                      <button
                        aria-selected={displayMode === "changes"}
                        className={cn(
                          modeToggleItemClass,
                          displayMode === "changes" && modeToggleItemActiveClass,
                        )}
                        onClick={() => setDisplayMode("changes")}
                        role="tab"
                        type="button"
                      >
                        Changes only
                      </button>
                      <button
                        aria-selected={displayMode === "all"}
                        className={cn(
                          modeToggleItemClass,
                          displayMode === "all" && modeToggleItemActiveClass,
                        )}
                        onClick={() => setDisplayMode("all")}
                        role="tab"
                        type="button"
                      >
                        Full text
                      </button>
                    </div>

                    <select
                      className={compactInputClass}
                      value={compareMode}
                      onChange={(event) =>
                        setCompareMode(event.target.value as CompareMode)
                      }
                    >
                      <option value="previous">Diff vs previous call</option>
                      <option value="custom">Diff vs custom call</option>
                      <option value="none">No diff</option>
                    </select>

                    {compareMode === "custom" ? (
                      <select
                        className={compactInputClass}
                        value={compareCallId}
                        onChange={(event) => setCompareCallId(event.target.value)}
                      >
                        <option value="">Choose a call</option>
                        {providerCallOptions
                          .filter((call) => call.id !== selectedCallSummary.id)
                          .map((call) => (
                            <option key={call.id} value={call.id}>
                              Turn {call.turnIndex} · Call {call.callIndex} ·{" "}
                              {new Date(call.createdAt).toLocaleTimeString()}
                            </option>
                          ))}
                      </select>
                    ) : null}
                  </div>
                ) : null}

                {supportsDiff ? (
                  <div className="flex flex-wrap justify-end gap-2.5 max-[760px]:justify-stretch">
                    <button
                      className={cn(
                        toolbarTabBaseClass,
                        "min-w-[154px] shrink-0 whitespace-nowrap text-center",
                        displayMode === "all"
                          ? toolbarTabInactiveClass
                          : "cursor-not-allowed border-transparent bg-[rgba(18,78,102,0.04)] text-[#91a0aa] opacity-70",
                      )}
                      disabled={displayMode !== "all"}
                      onClick={() =>
                        setFoldCommand({
                          action: "expand-all",
                          nonce: (foldCommand?.nonce ?? 0) + 1,
                        })
                      }
                      type="button"
                    >
                      Expand all
                    </button>
                    <button
                      className={cn(
                        toolbarTabBaseClass,
                        "min-w-[158px] shrink-0 whitespace-nowrap text-center",
                        displayMode === "all"
                          ? toolbarTabInactiveClass
                          : "cursor-not-allowed border-transparent bg-[rgba(18,78,102,0.04)] text-[#91a0aa] opacity-70",
                      )}
                      disabled={displayMode !== "all"}
                      onClick={() =>
                        setFoldCommand({
                          action: "collapse-all",
                          nonce: (foldCommand?.nonce ?? 0) + 1,
                        })
                      }
                      type="button"
                    >
                      Collapse all
                    </button>
                  </div>
                ) : null}
              </div>

              <div className="mb-4 rounded-[16px] border border-[rgba(18,78,102,0.1)] bg-[rgba(18,78,102,0.06)] px-[14px] py-3 text-[0.92rem] leading-[1.55] text-[#5f6e79]">
                {inspectorTabHint(tab)}
              </div>

              {isSelectedCallLoading ? (
                <div className="grid min-h-[240px] place-items-center gap-2.5 rounded-[20px] border border-[rgba(18,78,102,0.12)] bg-[rgba(255,255,255,0.58)] p-6 text-center text-[#5f6e79]">
                  <strong className="m-0">Loading call details...</strong>
                  <p className="m-0">The list view is loaded. Inspector content is being read on demand.</p>
                </div>
              ) : supportsDiff ? (
                <>
                  {isCompareCallLoading ? (
                    <div className="mb-3 rounded-[16px] border border-[rgba(18,78,102,0.1)] bg-[rgba(18,78,102,0.06)] px-[14px] py-3 text-[0.9rem] text-[#5f6e79]">
                      Loading compare call...
                    </div>
                  ) : null}
                  <DiffViewer
                    current={deferredCurrentPanelText}
                    displayMode={displayMode}
                    diffStrategy={tab === "payload" ? "json-top-level-fields" : "line"}
                    foldCommand={tab === "payload" ? foldCommand : null}
                    onLineClick={tab === "payload" ? setExpandedPayloadLine : null}
                    previous={
                      compareMode === "none" || isCompareCallLoading
                        ? null
                        : deferredComparePanelText
                    }
                    currentLabel="Selected call"
                    truncateLongLines={tab === "payload" && truncatePayloadLines}
                    truncationLimit={payloadLineTruncationLimit}
                    previousLabel={
                      compareMode === "previous"
                        ? "Previous call"
                        : compareMode === "custom"
                          ? "Compare call"
                          : "Base"
                    }
                  />
                </>
              ) : (
                <pre className={plainViewerClass}>{deferredCurrentPanelText}</pre>
              )}
            </>
          ) : (
            <div className="grid min-h-[220px] place-items-center gap-2.5 text-center text-[#5f6e79]">
              <strong className="m-0">No selected call.</strong>
              <p className="m-0">Choose a call inside a turn to view payload diffs.</p>
            </div>
          )}
        </section>
      </section>

      {expandedPayloadLinePreview ? (
        <div
          aria-labelledby="payload-line-inspector-title"
          aria-modal="true"
          className="fixed inset-0 z-[60] overflow-y-auto bg-[rgba(18,32,40,0.38)] px-4 py-6 backdrop-blur-[6px]"
          onClick={() => setExpandedPayloadLine(null)}
          role="dialog"
        >
          <div
            className={cn(
              surfaceClass,
              "mx-auto my-auto w-[min(1500px,calc(100vw-20px))] max-h-[94vh] overflow-y-auto p-6 max-[760px]:w-[min(100vw-16px,100%)] max-[760px]:p-4",
            )}
            onClick={(event) => event.stopPropagation()}
          >
            <div className={cn(panelHeaderClass, "mb-4")}>
              <div>
                <p className={sectionLabelClass}>Payload Line Inspector</p>
                <h2
                  className={panelTitleClass}
                  id="payload-line-inspector-title"
                >
                  {expandedPayloadLinePreview.key
                    ? `${expandedPayloadLinePreview.key} expanded`
                    : "Expanded payload line"}
                </h2>
              </div>
              <div className={toolbarControlsClass}>
                <button
                  className={ghostButtonClass}
                  onClick={() => void copyText(expandedPayloadLinePreview.expandedText)}
                  type="button"
                >
                  Copy
                </button>
                <button
                  className={ghostButtonClass}
                  onClick={() => setExpandedPayloadLine(null)}
                  type="button"
                >
                  Close
                </button>
              </div>
            </div>

            <div className="grid gap-4">
              <div className="grid gap-2">
                <p className={sectionLabelClass}>Expanded content</p>
                <pre
                  className={cn(
                    plainViewerClass,
                    "max-h-[70vh] bg-[rgba(255,255,255,0.72)] text-[0.96rem] leading-[1.72]",
                  )}
                >
                  {expandedPayloadLinePreview.expandedText}
                </pre>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </main>
  );
}
