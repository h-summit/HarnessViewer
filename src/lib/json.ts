import type { Provider } from "@/lib/types";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function deepSortJson(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((entry) => deepSortJson(entry));
  }
  if (isRecord(value)) {
    return Object.keys(value)
      .sort((left, right) => left.localeCompare(right))
      .reduce<Record<string, unknown>>((result, key) => {
        result[key] = deepSortJson(value[key]);
        return result;
      }, {});
  }
  return value;
}

export function formatJson(value: unknown): string {
  if (value === undefined) {
    return "";
  }
  return JSON.stringify(deepSortJson(value), null, 2);
}

export function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

export function tryParseJson(text: string): unknown {
  return JSON.parse(text) as unknown;
}

export function tryParseTextAsJson(text: string): unknown | null {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

export function createPreview(value: unknown): string {
  if (typeof value === "string") {
    return value.slice(0, 3000);
  }
  return formatJson(value).slice(0, 3000);
}

export function parseSseEvents(rawText: string): unknown[] {
  const events: unknown[] = [];
  const blocks = rawText.split(/\n\n+/);

  for (const block of blocks) {
    if (!block.trim()) {
      continue;
    }

    const dataLines = block
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim());

    if (dataLines.length === 0) {
      continue;
    }

    const payloadText = dataLines.join("\n");
    if (payloadText === "[DONE]") {
      events.push("[DONE]");
      continue;
    }

    const parsed = tryParseTextAsJson(payloadText);
    events.push(parsed ?? payloadText);
  }

  return events;
}

function extractClaudeText(json: Record<string, unknown>): string {
  const content = json.content;
  if (!Array.isArray(content)) {
    return "";
  }

  return content
    .map((part) => {
      if (isRecord(part) && typeof part.text === "string") {
        return part.text;
      }
      return "";
    })
    .filter(Boolean)
    .join("\n\n");
}

function extractCodexText(json: Record<string, unknown>): string {
  const output = json.output;
  if (!Array.isArray(output)) {
    return "";
  }

  const textParts: string[] = [];

  for (const item of output) {
    if (!isRecord(item)) {
      continue;
    }
    const content = item.content;
    if (!Array.isArray(content)) {
      continue;
    }
    for (const part of content) {
      if (!isRecord(part)) {
        continue;
      }
      if (typeof part.text === "string") {
        textParts.push(part.text);
      }
    }
  }

  return textParts.join("\n\n");
}

function summarizeSse(provider: Provider, rawText: string): string {
  const events = parseSseEvents(rawText);
  const chunks: string[] = [];

  for (const event of events) {
    if (!isRecord(event)) {
      continue;
    }

    if (provider === "claude") {
      const delta = event.delta;
      if (isRecord(delta) && typeof delta.text === "string") {
        chunks.push(delta.text);
      }
      continue;
    }

    const eventType = typeof event.type === "string" ? event.type : "";
    if (eventType === "response.output_text.delta") {
      if (typeof event.delta === "string") {
        chunks.push(event.delta);
      }
      continue;
    }

    if (eventType === "response.completed") {
      const response = event.response;
      if (isRecord(response)) {
        const text = extractCodexText(response);
        if (text) {
          chunks.push(text);
        }
      }
    }
  }

  const text = chunks.join("");
  return text ? text.slice(0, 3000) : rawText.slice(0, 3000);
}

export function summarizeResponseBody(
  provider: Provider,
  mode: "json" | "text" | "sse",
  body: unknown,
): string {
  if (mode === "sse" && typeof body === "string") {
    return summarizeSse(provider, body);
  }

  if (typeof body === "string") {
    return body.slice(0, 3000);
  }

  if (isRecord(body)) {
    if (provider === "claude") {
      const text = extractClaudeText(body);
      if (text) {
        return text.slice(0, 3000);
      }
    }

    if (provider === "codex") {
      const text = extractCodexText(body);
      if (text) {
        return text.slice(0, 3000);
      }
    }
  }

  return createPreview(body);
}
