"use client";

import { startTransition, useDeferredValue, useEffect, useState } from "react";

import { DiffViewer } from "@/components/diff-viewer";
import { formatJson, tryParseTextAsJson } from "@/lib/json";
import type { RelayConfig, SavedTurn } from "@/lib/types";

type InspectorTab = "upstream" | "incoming" | "headers" | "response";
type CompareMode = "previous" | "custom" | "none";

interface GroupedTurn {
  id: string;
  provider: SavedTurn["provider"];
  sessionId: string;
  turnIndex: number;
  model: string;
  calls: SavedTurn[];
  latestAt: string;
  preview: string;
}

const defaultRelayConfig: RelayConfig = {
  claudeBaseUrl: "https://api.anthropic.com",
  codexBaseUrl: "https://api.openai.com/v1",
};

function formatMaybeJson(value: unknown): string {
  if (typeof value === "string") {
    const parsed = tryParseTextAsJson(value);
    return parsed === null ? value : formatJson(parsed);
  }
  return formatJson(value);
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

function statusTone(call: SavedTurn) {
  return call.response.ok
    ? "status-pill status-pill--ok"
    : "status-pill status-pill--error";
}

function groupTurns(calls: SavedTurn[]) {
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
        preview: call.response.preview || "",
      });
      continue;
    }

    existing.calls.push(call);
    if (call.createdAt > existing.latestAt) {
      existing.latestAt = call.createdAt;
      existing.preview = call.response.preview || existing.preview;
    }
  }

  return [...grouped.values()]
    .map((turn) => ({
      ...turn,
      calls: [...turn.calls].sort((left, right) => left.callIndex - right.callIndex),
    }))
    .sort((left, right) => right.latestAt.localeCompare(left.latestAt));
}

async function copyText(value: string) {
  await navigator.clipboard.writeText(value);
}

export function HarnessViewerApp() {
  const [relayConfig, setRelayConfig] = useState<RelayConfig>(defaultRelayConfig);
  const [proxyOrigin, setProxyOrigin] = useState("");
  const [calls, setCalls] = useState<SavedTurn[]>([]);
  const [selectedTurnId, setSelectedTurnId] = useState("");
  const [selectedCallId, setSelectedCallId] = useState("");
  const [compareMode, setCompareMode] = useState<CompareMode>("previous");
  const [compareCallId, setCompareCallId] = useState("");
  const [tab, setTab] = useState<InspectorTab>("upstream");
  const [isBusy, setIsBusy] = useState(true);
  const [busyMessage, setBusyMessage] = useState("Loading relay state...");
  const [errorMessage, setErrorMessage] = useState("");
  const [successMessage, setSuccessMessage] = useState("");

  async function refreshHistory() {
    const response = await fetch("/api/history", { cache: "no-store" });
    const json = (await response.json()) as { calls?: SavedTurn[]; turns?: SavedTurn[] };
    const nextCalls = Array.isArray(json.calls)
      ? json.calls
      : Array.isArray(json.turns)
        ? json.turns
        : [];
    startTransition(() => {
      setCalls(nextCalls);
      setSelectedTurnId((current) => {
        if (current && nextCalls.some((call) => call.turnId === current)) {
          return current;
        }
        return nextCalls[0]?.turnId ?? "";
      });
      setSelectedCallId((current) => {
        if (current && nextCalls.some((call) => call.id === current)) {
          return current;
        }
        return "";
      });
    });
  }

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

  const turns = groupTurns(calls);
  const selectedTurn =
    turns.find((turn) => turn.id === selectedTurnId) ?? turns[0] ?? null;
  const selectedCall =
    selectedTurn?.calls.find((call) => call.id === selectedCallId) ??
    selectedTurn?.calls.at(-1) ??
    null;

  useEffect(() => {
    if (!selectedTurn) {
      return;
    }
    if (!selectedCallId || !selectedTurn.calls.some((call) => call.id === selectedCallId)) {
      setSelectedCallId(selectedTurn.calls.at(-1)?.id ?? "");
    }
  }, [selectedTurn, selectedCallId]);

  const selectedCallIndex = selectedTurn
    ? selectedTurn.calls.findIndex((call) => call.id === selectedCall?.id)
    : -1;
  const previousCall =
    selectedTurn && selectedCallIndex > 0
      ? selectedTurn.calls[selectedCallIndex - 1]
      : null;
  const customCompareCall =
    selectedTurn?.calls.find((call) => call.id === compareCallId) ?? null;
  const compareCall =
    compareMode === "previous"
      ? previousCall
      : compareMode === "custom"
        ? customCompareCall
        : null;

  const currentPanelText = selectedCall
    ? tab === "upstream"
      ? formatMaybeJson(selectedCall.request.upstreamPayload)
      : tab === "incoming"
        ? formatMaybeJson(selectedCall.request.originalPayload)
        : tab === "headers"
          ? formatJson({
              incoming: selectedCall.request.incomingHeaders,
              upstream: selectedCall.request.headers,
            })
          : formatMaybeJson(selectedCall.response.body)
    : "";

  const comparePanelText = compareCall
    ? tab === "upstream"
      ? formatMaybeJson(compareCall.request.upstreamPayload)
      : tab === "incoming"
        ? formatMaybeJson(compareCall.request.originalPayload)
        : tab === "headers"
          ? formatJson({
              incoming: compareCall.request.incomingHeaders,
              upstream: compareCall.request.headers,
            })
          : formatMaybeJson(compareCall.response.body)
    : null;

  const deferredCurrentPanelText = useDeferredValue(currentPanelText);
  const deferredComparePanelText = useDeferredValue(comparePanelText);

  const claudeProxyUrl = proxyOrigin
    ? `${proxyOrigin}/api/relay/claude`
    : "/api/relay/claude";
  const codexProxyUrl = proxyOrigin
    ? `${proxyOrigin}/api/relay/codex`
    : "/api/relay/codex";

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
        setSelectedTurnId("");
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
    <main className="app-shell">
      <section className="hero">
        <div>
          <p className="eyebrow">Harness Viewer</p>
          <h1 className="hero-title">Transparent relay for Claude Code and Codex.</h1>
          <p className="hero-copy">
            Point your local client at the relay URL, keep the same API key or token,
            and inspect every captured LLM call grouped by session turn.
          </p>
        </div>
        <div className="hero-card">
          <span className="hero-card__label">Live capture</span>
          <strong>{calls.length} calls recorded</strong>
          <p>
            The relay stores incoming payloads, final upstream payloads, redacted
            headers, and response previews in real time.
          </p>
        </div>
      </section>

      <section className="workspace-grid workspace-grid--relay">
        <div className="stack-column">
          <section className="panel">
            <div className="panel-header">
              <div>
                <p className="section-label">Setup</p>
                <h2 className="panel-title">Relay configuration</h2>
              </div>
              <button
                className="button button--ghost"
                onClick={() => void handleSaveConfig()}
                type="button"
                disabled={isBusy}
              >
                Save upstream URLs
              </button>
            </div>

            <div className="instruction-list">
              <div className="instruction-step">
                <span>1</span>
                <p>Start Harness Viewer and copy the relay URL for Claude or Codex.</p>
              </div>
              <div className="instruction-step">
                <span>2</span>
                <p>Set your local client base URL to the relay URL. Keep the same key.</p>
              </div>
              <div className="instruction-step">
                <span>3</span>
                <p>Interact with Claude Code or Codex. Calls will appear below automatically.</p>
              </div>
            </div>

            <div className="proxy-grid">
              <div className="proxy-card">
                <p className="section-label">Claude relay URL</p>
                <div className="proxy-row">
                  <code>{claudeProxyUrl}</code>
                  <button
                    className="button button--ghost"
                    onClick={() => void copyText(claudeProxyUrl)}
                    type="button"
                  >
                    Copy
                  </button>
                </div>
                <label className="field">
                  <span>Claude upstream base URL</span>
                  <input
                    className="input"
                    value={relayConfig.claudeBaseUrl}
                    onChange={(event) =>
                      setRelayConfig((current) => ({
                        ...current,
                        claudeBaseUrl: event.target.value,
                      }))
                    }
                  />
                </label>
              </div>

              <div className="proxy-card">
                <p className="section-label">Codex relay URL</p>
                <div className="proxy-row">
                  <code>{codexProxyUrl}</code>
                  <button
                    className="button button--ghost"
                    onClick={() => void copyText(codexProxyUrl)}
                    type="button"
                  >
                    Copy
                  </button>
                </div>
                <label className="field">
                  <span>Codex upstream base URL</span>
                  <input
                    className="input"
                    value={relayConfig.codexBaseUrl}
                    onChange={(event) =>
                      setRelayConfig((current) => ({
                        ...current,
                        codexBaseUrl: event.target.value,
                      }))
                    }
                  />
                </label>
              </div>
            </div>

            <div className="status-area status-area--inline">
              {busyMessage ? <span className="muted">{busyMessage}</span> : null}
              {successMessage ? (
                <span className="status status--success">{successMessage}</span>
              ) : null}
              {errorMessage ? (
                <span className="status status--error">{errorMessage}</span>
              ) : null}
            </div>
          </section>

          <section className="panel panel--history">
            <div className="panel-header">
              <div>
                <p className="section-label">Turns</p>
                <h2 className="panel-title">Captured interaction turns</h2>
              </div>
              <div className="toolbar-group toolbar-group--controls">
                <button
                  className="button button--ghost"
                  onClick={() => void refreshHistory()}
                  type="button"
                >
                  Refresh
                </button>
                <button
                  className="button button--ghost"
                  onClick={() => void handleClearHistory()}
                  type="button"
                  disabled={isBusy || calls.length === 0}
                >
                  Clear history
                </button>
              </div>
            </div>

            <div className="history-list">
              {turns.length === 0 ? (
                <div className="empty-state">
                  <strong>No calls captured yet.</strong>
                  <p>Use one of the relay URLs and start interacting with your client.</p>
                </div>
              ) : (
                turns.map((turn) => (
                  <button
                    className={`history-item ${
                      turn.id === selectedTurn?.id ? "history-item--active" : ""
                    }`}
                    key={turn.id}
                    onClick={() => {
                      setSelectedTurnId(turn.id);
                      setSelectedCallId(turn.calls.at(-1)?.id ?? "");
                    }}
                    type="button"
                  >
                    <div className="history-item__top">
                      <span className="history-model">
                        {turn.provider} · turn {turn.turnIndex}
                      </span>
                      <span className="status-pill status-pill--neutral">
                        {turn.calls.length} calls
                      </span>
                    </div>
                    <div className="history-item__meta">
                      <span>session {shortId(turn.sessionId)}</span>
                      <span>{new Date(turn.latestAt).toLocaleString()}</span>
                    </div>
                    <p className="history-preview">{turn.preview || turn.model}</p>
                  </button>
                ))
              )}
            </div>
          </section>
        </div>

        <div className="stack-column">
          <section className="panel panel--history">
            <div className="panel-header">
              <div>
                <p className="section-label">Calls</p>
                <h2 className="panel-title">
                  {selectedTurn
                    ? `${selectedTurn.provider} turn ${selectedTurn.turnIndex}`
                    : "Select a turn"}
                </h2>
              </div>
            </div>

            {selectedTurn ? (
              <div className="call-list">
                {selectedTurn.calls.map((call) => (
                  <button
                    className={`call-item ${
                      call.id === selectedCall?.id ? "call-item--active" : ""
                    }`}
                    key={call.id}
                    onClick={() => setSelectedCallId(call.id)}
                    type="button"
                  >
                    <div className="call-item__top">
                      <strong>Call {call.callIndex}</strong>
                      <span className={statusTone(call)}>{call.response.status}</span>
                    </div>
                    <div className="call-item__meta">
                      <span>{call.requestPath}</span>
                      <span>{new Date(call.createdAt).toLocaleTimeString()}</span>
                    </div>
                    <p className="call-item__preview">{call.response.preview || call.model}</p>
                  </button>
                ))}
              </div>
            ) : (
              <div className="empty-state">
                <strong>No selected turn.</strong>
                <p>Choose a captured turn to inspect its internal calls.</p>
              </div>
            )}
          </section>

          <section className="panel panel--inspector">
            <div className="panel-header">
              <div>
                <p className="section-label">Inspector</p>
                <h2 className="panel-title">
                  {selectedCall
                    ? `Call ${selectedCall.callIndex} payload`
                    : "Select a call"}
                </h2>
              </div>
            </div>

            {selectedCall ? (
              <>
                <div className="turn-summary">
                  <span className="summary-chip">{selectedCall.provider}</span>
                  <span className="summary-chip">{selectedCall.model}</span>
                  <span className="summary-chip">session {shortId(selectedCall.sessionId)}</span>
                  <span className="summary-chip">{selectedCall.requestPath}</span>
                </div>

                <div className="toolbar">
                  <div className="toolbar-group">
                    {(["upstream", "incoming", "headers", "response"] as InspectorTab[]).map(
                      (item) => (
                        <button
                          className={`toolbar-tab ${tab === item ? "toolbar-tab--active" : ""}`}
                          key={item}
                          onClick={() => setTab(item)}
                          type="button"
                        >
                          {item}
                        </button>
                      ),
                    )}
                  </div>

                  <div className="toolbar-group toolbar-group--controls">
                    <select
                      className="input input--compact"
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
                        className="input input--compact"
                        value={compareCallId}
                        onChange={(event) => setCompareCallId(event.target.value)}
                      >
                        <option value="">Choose a call</option>
                        {selectedTurn?.calls
                          .filter((call) => call.id !== selectedCall.id)
                          .map((call) => (
                            <option key={call.id} value={call.id}>
                              Call {call.callIndex} · {new Date(call.createdAt).toLocaleTimeString()}
                            </option>
                          ))}
                      </select>
                    ) : null}
                  </div>
                </div>

                <DiffViewer
                  current={deferredCurrentPanelText}
                  previous={compareMode === "none" ? null : deferredComparePanelText}
                  currentLabel="Selected call"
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
              <div className="empty-state">
                <strong>No selected call.</strong>
                <p>Choose a call inside a turn to view payload diffs.</p>
              </div>
            )}
          </section>
        </div>
      </section>
    </main>
  );
}
