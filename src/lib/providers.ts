import { cloneJson, summarizeResponseBody, tryParseTextAsJson } from "@/lib/json";
import type {
  Provider,
  ProxyRequestBody,
  ResponseMode,
  UpstreamRequest,
} from "@/lib/types";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function getBoolean(value: unknown, fallback = false): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function getNumber(value: unknown): number | undefined {
  return typeof value === "number" ? value : undefined;
}

function normalizeBaseUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim();
  if (!trimmed) {
    return "";
  }
  return trimmed.endsWith("/") ? trimmed.slice(0, -1) : trimmed;
}

function buildEndpointUrl(baseUrl: string, endpointPath: string): string {
  const normalizedBaseUrl = normalizeBaseUrl(baseUrl);
  if (!normalizedBaseUrl) {
    throw new Error("Base URL is required.");
  }

  const base = new URL(normalizedBaseUrl);
  const normalizedPath = endpointPath.startsWith("/")
    ? endpointPath
    : `/${endpointPath}`;

  if (base.pathname === normalizedPath || base.pathname.endsWith(normalizedPath)) {
    return base.toString();
  }

  base.pathname = `${base.pathname.replace(/\/$/, "")}${normalizedPath}`;
  return base.toString();
}

function parseDataUrlImage(url: string) {
  const matched = url.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (!matched) {
    return null;
  }
  return {
    mediaType: matched[1],
    data: matched[2],
  };
}

function toClaudeContentPart(part: unknown): Record<string, unknown> | null {
  if (!isRecord(part)) {
    return null;
  }

  const type = getString(part.type);
  if (type === "text") {
    return {
      type: "text",
      text: getString(part.text),
    };
  }

  if (type === "image_url") {
    const imageUrl = isRecord(part.image_url) ? getString(part.image_url.url) : "";
    if (!imageUrl) {
      return null;
    }

    const parsedDataUrl = parseDataUrlImage(imageUrl);
    if (!parsedDataUrl) {
      return {
        type: "text",
        text: `Image URL: ${imageUrl}`,
      };
    }

    return {
      type: "image",
      source: {
        type: "base64",
        media_type: parsedDataUrl.mediaType,
        data: parsedDataUrl.data,
      },
    };
  }

  return null;
}

function toClaudeToolResultContent(content: unknown): unknown {
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content;
  }
  if (isRecord(content)) {
    return JSON.stringify(content);
  }
  return "";
}

function convertOpenAIChatToClaude(payload: unknown): Record<string, unknown> {
  if (!isRecord(payload)) {
    throw new Error("OpenAI Chat payload must be a JSON object.");
  }

  const model = getString(payload.model);
  const stream = getBoolean(payload.stream, false);
  const out: Record<string, unknown> = {
    model,
    max_tokens:
      getNumber(payload.max_tokens) ??
      getNumber(payload.max_completion_tokens) ??
      4096,
    stream,
    messages: [],
  };

  const reasoningEffort = getString(payload.reasoning_effort).toLowerCase();
  if (reasoningEffort) {
    if (reasoningEffort === "none") {
      out.thinking = { type: "disabled" };
    } else if (reasoningEffort === "auto") {
      out.thinking = { type: "adaptive" };
    } else {
      out.thinking = { type: "adaptive" };
      out.output_config = { effort: reasoningEffort };
    }
  }

  if (getNumber(payload.temperature) !== undefined) {
    out.temperature = payload.temperature;
  } else if (getNumber(payload.top_p) !== undefined) {
    out.top_p = payload.top_p;
  }

  if (typeof payload.stop === "string") {
    out.stop_sequences = [payload.stop];
  } else if (Array.isArray(payload.stop)) {
    out.stop_sequences = payload.stop.filter(
      (entry): entry is string => typeof entry === "string",
    );
  }

  if (Array.isArray(payload.tools) && payload.tools.length > 0) {
    out.tools = payload.tools
      .filter((tool): tool is Record<string, unknown> => isRecord(tool))
      .map((tool) => {
        const fn = isRecord(tool.function) ? tool.function : {};
        return {
          name: getString(fn.name),
          description: getString(fn.description),
          input_schema: isRecord(fn.parameters) ? fn.parameters : {},
        };
      });
  }

  if (isRecord(payload.tool_choice)) {
    const type = getString(payload.tool_choice.type);
    if (type === "function") {
      out.tool_choice = {
        type: "tool",
        name: isRecord(payload.tool_choice.function)
          ? getString(payload.tool_choice.function.name)
          : "",
      };
    }
  } else if (typeof payload.tool_choice === "string") {
    const value = payload.tool_choice;
    if (value === "required") {
      out.tool_choice = { type: "any" };
    } else if (value === "auto") {
      out.tool_choice = { type: "auto" };
    }
  }

  const systemParts: Record<string, unknown>[] = [];
  const messages = Array.isArray(payload.messages) ? payload.messages : [];
  const claudeMessages: Record<string, unknown>[] = [];

  for (const message of messages) {
    if (!isRecord(message)) {
      continue;
    }

    const role = getString(message.role);
    const content = message.content;

    if (role === "system") {
      if (typeof content === "string" && content) {
        systemParts.push({ type: "text", text: content });
      } else if (Array.isArray(content)) {
        for (const part of content) {
          const claudePart = toClaudeContentPart(part);
          if (claudePart) {
            systemParts.push(claudePart);
          }
        }
      }
      continue;
    }

    if (role === "tool") {
      claudeMessages.push({
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: getString(message.tool_call_id),
            content: toClaudeToolResultContent(content),
          },
        ],
      });
      continue;
    }

    if (role !== "user" && role !== "assistant") {
      continue;
    }

    const claudeMessage: Record<string, unknown> = {
      role,
      content: [],
    };
    const claudeContent = claudeMessage.content as Record<string, unknown>[];

    if (typeof content === "string" && content) {
      claudeContent.push({ type: "text", text: content });
    } else if (Array.isArray(content)) {
      for (const part of content) {
        const claudePart = toClaudeContentPart(part);
        if (claudePart) {
          claudeContent.push(claudePart);
        }
      }
    }

    if (role === "assistant" && Array.isArray(message.tool_calls)) {
      for (const toolCall of message.tool_calls) {
        if (!isRecord(toolCall)) {
          continue;
        }
        const fn = isRecord(toolCall.function) ? toolCall.function : {};
        const argsText = getString(fn.arguments);
        let parsedArgs: unknown = {};
        if (argsText) {
          parsedArgs = tryParseTextAsJson(argsText) ?? {};
        }
        claudeContent.push({
          type: "tool_use",
          id: getString(toolCall.id),
          name: getString(fn.name),
          input: isRecord(parsedArgs) ? parsedArgs : {},
        });
      }
    }

    claudeMessages.push(claudeMessage);
  }

  if (systemParts.length > 0) {
    out.system = systemParts;
  }

  out.messages = claudeMessages;
  return out;
}

function toCodexMessageContent(
  role: string,
  content: unknown,
): Record<string, unknown>[] {
  const items: Record<string, unknown>[] = [];
  const textType = role === "assistant" ? "output_text" : "input_text";

  if (typeof content === "string" && content) {
    items.push({ type: textType, text: content });
    return items;
  }

  if (!Array.isArray(content)) {
    return items;
  }

  for (const part of content) {
    if (!isRecord(part)) {
      continue;
    }

    const type = getString(part.type);
    if (type === "text") {
      items.push({
        type: textType,
        text: getString(part.text),
      });
      continue;
    }

    if (type === "image_url" && role === "user") {
      const imageUrl = isRecord(part.image_url) ? getString(part.image_url.url) : "";
      if (!imageUrl) {
        continue;
      }
      items.push({
        type: "input_image",
        image_url: imageUrl,
      });
    }
  }

  return items;
}

function convertOpenAIChatToCodex(payload: unknown): Record<string, unknown> {
  if (!isRecord(payload)) {
    throw new Error("OpenAI Chat payload must be a JSON object.");
  }

  const model = getString(payload.model);
  const stream = getBoolean(payload.stream, false);
  const out: Record<string, unknown> = {
    model,
    stream,
    instructions: "",
    input: [],
  };

  const reasoningEffort = getString(payload.reasoning_effort).toLowerCase();
  out.reasoning = {
    effort: reasoningEffort || "medium",
    summary: "auto",
  };
  out.parallel_tool_calls = true;
  out.include = ["reasoning.encrypted_content"];

  if (Array.isArray(payload.tools) && payload.tools.length > 0) {
    out.tools = payload.tools
      .filter((tool): tool is Record<string, unknown> => isRecord(tool))
      .map((tool) => {
        const fn = isRecord(tool.function) ? tool.function : {};
        return {
          type: "function",
          name: getString(fn.name),
          description: getString(fn.description),
          parameters: isRecord(fn.parameters) ? fn.parameters : {},
        };
      });
  }

  if (isRecord(payload.tool_choice)) {
    const type = getString(payload.tool_choice.type);
    if (type === "function") {
      out.tool_choice = {
        type: "function",
        name: isRecord(payload.tool_choice.function)
          ? getString(payload.tool_choice.function.name)
          : "",
      };
    }
  } else if (typeof payload.tool_choice === "string") {
    out.tool_choice = payload.tool_choice;
  }

  const input = out.input as Record<string, unknown>[];
  const messages = Array.isArray(payload.messages) ? payload.messages : [];

  for (const message of messages) {
    if (!isRecord(message)) {
      continue;
    }

    const role = getString(message.role);
    if (!role) {
      continue;
    }

    if (role === "tool") {
      input.push({
        type: "function_call_output",
        call_id: getString(message.tool_call_id),
        output:
          typeof message.content === "string"
            ? message.content
            : JSON.stringify(message.content),
      });
      continue;
    }

    const normalizedRole = role === "system" ? "developer" : role;
    const content = toCodexMessageContent(normalizedRole, message.content);
    if (content.length > 0) {
      input.push({
        type: "message",
        role: normalizedRole,
        content,
      });
    }

    if (normalizedRole === "assistant" && Array.isArray(message.tool_calls)) {
      for (const toolCall of message.tool_calls) {
        if (!isRecord(toolCall)) {
          continue;
        }

        const fn = isRecord(toolCall.function) ? toolCall.function : {};
        const argsText = getString(fn.arguments);
        input.push({
          type: "function_call",
          call_id: getString(toolCall.id),
          name: getString(fn.name),
          arguments: argsText || "{}",
        });
      }
    }
  }

  return out;
}

function buildClaudeHeaders(baseUrl: string, apiKey: string, stream: boolean) {
  const url = new URL(baseUrl);
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: stream ? "text/event-stream" : "application/json",
  };

  if (url.hostname === "api.anthropic.com" && !apiKey.startsWith("sk-ant-oat")) {
    headers["x-api-key"] = apiKey;
    headers["Anthropic-Version"] = "2023-06-01";
  } else {
    headers.Authorization = `Bearer ${apiKey}`;
    headers["Anthropic-Version"] = "2023-06-01";
  }

  return headers;
}

function buildCodexHeaders(apiKey: string, stream: boolean) {
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${apiKey}`,
    Accept: stream ? "text/event-stream" : "application/json",
    "User-Agent":
      "harness-viewer/0.1 codex-inspector (payload-capture; nextjs)",
  };
}

export function buildUpstreamRequest(input: ProxyRequestBody): UpstreamRequest {
  if (!isRecord(input.payload)) {
    throw new Error("Payload must be a JSON object.");
  }

  const payload = cloneJson(input.payload);

  if (!input.baseUrl.trim()) {
    throw new Error("Base URL is required.");
  }

  if (!input.apiKey.trim()) {
    throw new Error("API key is required.");
  }

  if (input.provider === "claude") {
    const upstreamPayload =
      input.inputFormat === "native"
        ? (cloneJson(payload) as Record<string, unknown>)
        : convertOpenAIChatToClaude(payload);

    const stream = getBoolean(upstreamPayload.stream, false);
    return {
      url: buildEndpointUrl(input.baseUrl, "/v1/messages"),
      payload: upstreamPayload,
      headers: buildClaudeHeaders(input.baseUrl, input.apiKey, stream),
    };
  }

  const upstreamPayload =
    input.inputFormat === "native"
      ? (cloneJson(payload) as Record<string, unknown>)
      : convertOpenAIChatToCodex(payload);

  const stream = getBoolean(upstreamPayload.stream, false);
  return {
    url: buildEndpointUrl(input.baseUrl, "/responses"),
    payload: upstreamPayload,
    headers: buildCodexHeaders(input.apiKey, stream),
  };
}

function redactHeaderValue(key: string, value: string): string {
  const lowered = key.toLowerCase();
  if (
    lowered === "authorization" ||
    lowered === "x-api-key" ||
    lowered.includes("token") ||
    lowered.includes("secret")
  ) {
    return "[redacted]";
  }
  return value;
}

export function sanitizeHeaders(headers: Record<string, string>) {
  return Object.entries(headers).reduce<Record<string, string>>(
    (result, [key, value]) => {
      result[key] = redactHeaderValue(key, value);
      return result;
    },
    {},
  );
}

export async function readProxyResponse(
  provider: Provider,
  response: Response,
): Promise<{
  mode: ResponseMode;
  contentType: string;
  body: unknown;
  preview: string;
}> {
  const contentType = response.headers.get("content-type") ?? "";
  const text = await response.text();
  return parseProxyResponseText(provider, contentType, text);
}

export function resolveModel(payload: unknown): string {
  if (!isRecord(payload)) {
    return "";
  }
  return getString(payload.model);
}

export function parseProxyResponseText(
  provider: Provider,
  contentType: string,
  text: string,
): {
  mode: ResponseMode;
  contentType: string;
  body: unknown;
  preview: string;
} {
  let mode: ResponseMode = "text";
  let body: unknown = text;

  if (contentType.includes("text/event-stream")) {
    mode = "sse";
  } else {
    const parsed = tryParseTextAsJson(text);
    if (parsed !== null) {
      mode = "json";
      body = parsed;
    }
  }

  return {
    mode,
    contentType,
    body,
    preview: summarizeResponseBody(provider, mode, body),
  };
}
