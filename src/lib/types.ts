export type Provider = "claude" | "codex";

export type InputFormat = "openai-chat" | "native";

export type ResponseMode = "json" | "text" | "sse";

export type CaptureMode = "manual" | "relay";

export interface ProxyRequestBody {
  provider: Provider;
  inputFormat: InputFormat;
  baseUrl: string;
  apiKey: string;
  payload: unknown;
}

export interface RelayConfig {
  claudeBaseUrl: string;
  codexBaseUrl: string;
}

export interface SavedCallResponseSummary {
  status: number;
  ok: boolean;
  mode: ResponseMode;
  contentType: string;
  preview: string;
  error: string | null;
}

export interface SavedCallSummary {
  id: string;
  createdAt: string;
  mode: CaptureMode;
  provider: Provider;
  inputFormat: InputFormat | "passthrough";
  model: string;
  sessionId: string;
  clientTurnId: string;
  turnId: string;
  turnIndex: number;
  callIndex: number;
  requestPath: string;
  turnSignal: "human" | "followup" | "unknown";
  baseUrl: string;
  upstreamUrl: string;
  response: SavedCallResponseSummary;
}

export interface SavedCall extends SavedCallSummary {
  request: {
    method: string;
    originalPayload: unknown;
    upstreamPayload: unknown;
    headers: Record<string, string>;
    incomingHeaders: Record<string, string>;
  };
  response: SavedCallResponseSummary & {
    body: unknown;
  };
}

export interface HistoryStore {
  calls: SavedCall[];
}

export interface UpstreamRequest {
  url: string;
  payload: Record<string, unknown>;
  headers: Record<string, string>;
}

export interface ProxyExecutionResult {
  turn: SavedCall;
}

export type SavedTurn = SavedCall;
export type SavedTurnSummary = SavedCallSummary;
