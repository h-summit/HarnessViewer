import type { Provider, SavedCall } from "@/lib/types";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function parseJsonHeader<T>(value: string | null): T | null {
  if (!value) {
    return null;
  }
  try {
    return JSON.parse(value) as T;
  } catch {
    return null;
  }
}

function joinPath(basePath: string, requestPath: string) {
  const normalizedBase = basePath === "/" ? "" : basePath.replace(/\/$/, "");
  const normalizedRequest = requestPath.startsWith("/") ? requestPath : `/${requestPath}`;

  if (!normalizedBase) {
    return normalizedRequest || "/";
  }

  if (
    normalizedRequest === normalizedBase ||
    normalizedRequest.startsWith(`${normalizedBase}/`)
  ) {
    return normalizedRequest;
  }

  return `${normalizedBase}${normalizedRequest}`;
}

function mapProviderPath(
  provider: Provider,
  upstreamBaseUrl: string,
  requestPath: string,
) {
  if (provider !== "codex") {
    return requestPath;
  }

  const upstream = new URL(upstreamBaseUrl);
  const basePath = upstream.pathname.replace(/\/$/, "");
  if (!basePath.includes("/backend-api/codex")) {
    return requestPath;
  }

  if (requestPath === "/v1/responses" || requestPath.startsWith("/v1/responses/")) {
    return requestPath.replace(/^\/v1/, "");
  }

  if (requestPath === "/v1/models" || requestPath.startsWith("/v1/models/")) {
    return requestPath.replace(/^\/v1/, "");
  }

  return requestPath;
}

export function buildRelayUpstreamUrl(
  provider: Provider,
  upstreamBaseUrl: string,
  pathSegments: string[],
  search: string,
) {
  const base = new URL(upstreamBaseUrl);
  const requestPath = `/${pathSegments.join("/")}`.replace(/\/+/g, "/");
  const providerPath = mapProviderPath(provider, upstreamBaseUrl, requestPath);
  base.pathname = joinPath(base.pathname || "/", providerPath);
  base.search = search;
  return base.toString();
}

export function copyForwardHeaders(headers: Headers) {
  const next = new Headers();

  headers.forEach((value, key) => {
    const lowered = key.toLowerCase();
    if (
      lowered === "host" ||
      lowered === "content-length" ||
      lowered === "connection" ||
      lowered === "transfer-encoding"
    ) {
      return;
    }
    next.set(key, value);
  });

  return next;
}

export function sanitizeHeaderMap(headers: Headers) {
  const out: Record<string, string> = {};

  headers.forEach((value, key) => {
    const lowered = key.toLowerCase();
    if (
      lowered === "authorization" ||
      lowered === "x-api-key" ||
      lowered.includes("token") ||
      lowered.includes("secret")
    ) {
      out[key] = "[redacted]";
      return;
    }
    out[key] = value;
  });

  return out;
}

function claudeHasHumanInput(payload: unknown) {
  if (!isRecord(payload) || !Array.isArray(payload.messages)) {
    return false;
  }

  for (let index = payload.messages.length - 1; index >= 0; index -= 1) {
    const message = payload.messages[index];
    if (!isRecord(message) || getString(message.role) !== "user") {
      continue;
    }

    const content = message.content;
    if (typeof content === "string") {
      return content.trim().length > 0;
    }

    if (!Array.isArray(content)) {
      return false;
    }

    let hasHuman = false;
    let hasOnlyToolResult = true;

    for (const part of content) {
      if (!isRecord(part)) {
        continue;
      }
      const type = getString(part.type);
      if (type !== "tool_result") {
        hasOnlyToolResult = false;
      }
      if (type === "text" || type === "image") {
        hasHuman = true;
      }
    }

    if (hasHuman) {
      return true;
    }
    return !hasOnlyToolResult;
  }

  return false;
}

function codexHasHumanInput(payload: unknown) {
  if (!isRecord(payload) || !Array.isArray(payload.input)) {
    return false;
  }

  for (let index = payload.input.length - 1; index >= 0; index -= 1) {
    const item = payload.input[index];
    if (!isRecord(item)) {
      continue;
    }

    const itemType = getString(item.type);
    if (itemType === "function_call_output") {
      return false;
    }

    if (itemType !== "message" || getString(item.role) !== "user") {
      continue;
    }

    const content = Array.isArray(item.content) ? item.content : [];
    for (const part of content) {
      if (!isRecord(part)) {
        continue;
      }
      const partType = getString(part.type);
      if (partType === "input_text" || partType === "input_image") {
        return true;
      }
    }
  }

  return false;
}

export function detectTurnSignal(provider: Provider, payload: unknown) {
  if (provider === "claude") {
    return claudeHasHumanInput(payload) ? "human" : "followup";
  }
  return codexHasHumanInput(payload) ? "human" : "followup";
}

function deriveClaudeSessionId(headers: Headers, payload: unknown) {
  return (
    headers.get("x-claude-code-session-id")?.trim() ||
    (isRecord(payload) && isRecord(payload.metadata)
      ? getString(payload.metadata.user_id)
      : "") ||
    headers.get("x-client-request-id")?.trim() ||
    ""
  );
}

function deriveCodexSessionId(headers: Headers, payload: unknown) {
  return (
    headers.get("conversation_id")?.trim() ||
    headers.get("session_id")?.trim() ||
    headers.get("x-client-request-id")?.trim() ||
    (isRecord(payload) ? getString(payload.prompt_cache_key) : "") ||
    (isRecord(payload) ? getString(payload.previous_response_id) : "") ||
    ""
  );
}

export function deriveSessionId(provider: Provider, headers: Headers, payload: unknown) {
  const derived =
    provider === "claude"
      ? deriveClaudeSessionId(headers, payload)
      : deriveCodexSessionId(headers, payload);
  return derived || `anonymous-${provider}`;
}

export function deriveClientTurnId(
  provider: Provider,
  headers: Headers,
  payload: unknown,
) {
  if (provider === "codex") {
    const turnMetadata = parseJsonHeader<{ turn_id?: string }>(
      headers.get("x-codex-turn-metadata"),
    );
    const headerTurnId = getString(turnMetadata?.turn_id);
    if (headerTurnId) {
      return headerTurnId;
    }

    if (isRecord(payload)) {
      const payloadTurnId =
        getString(payload.previous_response_id) ||
        getString(payload.prompt_cache_key);
      if (payloadTurnId) {
        return payloadTurnId;
      }
    }
  }

  if (provider === "claude") {
    const headerTurnId =
      headers.get("x-claude-code-turn-id")?.trim() ||
      headers.get("x-request-id")?.trim() ||
      "";
    if (headerTurnId) {
      return headerTurnId;
    }
  }

  return "";
}

export function shouldCaptureRelay(method: string, pathSegments: string[]) {
  const methodKey = method.toUpperCase();
  if (methodKey !== "POST") {
    return false;
  }

  const path = `/${pathSegments.join("/")}`;
  if (path.endsWith("/count_tokens")) {
    return false;
  }
  if (path.endsWith("/models")) {
    return false;
  }
  return true;
}

export function createRelayDraft(params: {
  provider: Provider;
  sessionId: string;
  clientTurnId: string;
  turnSignal: SavedCall["turnSignal"];
  model: string;
  baseUrl: string;
  upstreamUrl: string;
  requestPath: string;
  method: string;
  originalPayload: unknown;
  upstreamPayload: unknown;
  incomingHeaders: Headers;
  upstreamHeaders: Headers;
}): SavedCall {
  return {
    id: crypto.randomUUID(),
    createdAt: new Date().toISOString(),
    mode: "relay",
    provider: params.provider,
    inputFormat: "passthrough",
    model: params.model || "unknown",
    sessionId: params.sessionId,
    clientTurnId: params.clientTurnId,
    turnId: "",
    turnIndex: 0,
    callIndex: 0,
    requestPath: params.requestPath,
    turnSignal: params.turnSignal,
    baseUrl: params.baseUrl,
    upstreamUrl: params.upstreamUrl,
    request: {
      method: params.method,
      originalPayload: params.originalPayload,
      upstreamPayload: params.upstreamPayload,
      headers: sanitizeHeaderMap(params.upstreamHeaders),
      incomingHeaders: sanitizeHeaderMap(params.incomingHeaders),
    },
    response: {
      status: 0,
      ok: false,
      mode: "text",
      contentType: "",
      body: "",
      preview: "",
      error: null,
    },
  };
}
