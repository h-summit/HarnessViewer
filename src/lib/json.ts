import type { Provider, ResponseMode } from "@/lib/types";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const OMIT_VALUE = Symbol("omit-json-value");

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

function omitJsonKeysInner(
  value: unknown,
  hiddenKeys: ReadonlySet<string>,
): unknown | typeof OMIT_VALUE {
  if (Array.isArray(value)) {
    const next = value
      .map((entry) => omitJsonKeysInner(entry, hiddenKeys))
      .filter((entry) => entry !== OMIT_VALUE);

    return next;
  }

  if (isRecord(value)) {
    const next = Object.entries(value).reduce<Record<string, unknown>>((result, [key, entry]) => {
      if (hiddenKeys.has(key)) {
        return result;
      }

      const normalized = omitJsonKeysInner(entry, hiddenKeys);
      if (normalized !== OMIT_VALUE) {
        result[key] = normalized;
      }
      return result;
    }, {});

    return Object.keys(next).length > 0 ? next : OMIT_VALUE;
  }

  return value;
}

export function omitJsonKeys(value: unknown, hiddenKeys: ReadonlySet<string>): unknown {
  const normalized = omitJsonKeysInner(value, hiddenKeys);
  return normalized === OMIT_VALUE ? undefined : normalized;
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

interface ParsedSseMessage {
  event: string | null;
  data: unknown;
}

function parseSseMessages(rawText: string): ParsedSseMessage[] {
  const messages: ParsedSseMessage[] = [];
  const blocks = rawText.split(/\n\n+/);

  for (const block of blocks) {
    if (!block.trim()) {
      continue;
    }

    let eventName: string | null = null;
    const dataLines: string[] = [];

    for (const line of block.split("\n")) {
      if (line.startsWith("event:")) {
        eventName = line.slice(6).trim();
        continue;
      }

      if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trim());
      }
    }

    if (dataLines.length === 0) {
      continue;
    }

    const payloadText = dataLines.join("\n");
    if (payloadText === "[DONE]") {
      messages.push({
        event: eventName,
        data: "[DONE]",
      });
      continue;
    }

    const parsed = tryParseTextAsJson(payloadText);
    messages.push({
      event:
        eventName ??
        (isRecord(parsed) && typeof parsed.type === "string" ? parsed.type : null),
      data: parsed ?? payloadText,
    });
  }

  return messages;
}

export function parseSseEvents(rawText: string): unknown[] {
  return parseSseMessages(rawText).map((message) => message.data);
}

function getStringField(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === "string" ? value : null;
}

function getNumberField(record: Record<string, unknown>, key: string): number | null {
  const value = record[key];
  return typeof value === "number" ? value : null;
}

function setSparseArrayEntry<T>(items: (T | undefined)[], index: number, value: T) {
  while (items.length <= index) {
    items.push(undefined);
  }
  items[index] = value;
}

function denseArray<T>(items: (T | undefined)[]): T[] {
  return items.filter((item): item is T => item !== undefined);
}

function cloneRecord(value: Record<string, unknown>): Record<string, unknown> {
  return cloneJson(value);
}

function assignRecordFields(
  target: Record<string, unknown>,
  source: Record<string, unknown>,
) {
  for (const [key, value] of Object.entries(source)) {
    target[key] = cloneJson(value);
  }
}

function ensureRecordArrayEntry(items: unknown[], index: number): Record<string, unknown> {
  while (items.length <= index) {
    items.push(undefined);
  }

  if (!isRecord(items[index])) {
    items[index] = {};
  }

  return items[index] as Record<string, unknown>;
}

function ensureCodexOutputItem(
  outputItems: unknown[],
  itemIndexById: Map<string, number>,
  event: Record<string, unknown>,
): Record<string, unknown> | null {
  const outputIndex = getNumberField(event, "output_index");
  const itemId = getStringField(event, "item_id");

  if (itemId && outputIndex !== null) {
    itemIndexById.set(itemId, outputIndex);
  }

  const resolvedIndex =
    outputIndex ?? (itemId ? itemIndexById.get(itemId) ?? null : null);
  if (resolvedIndex === null) {
    return null;
  }

  const item = ensureRecordArrayEntry(outputItems, resolvedIndex);
  if (itemId) {
    item.id = itemId;
    itemIndexById.set(itemId, resolvedIndex);
  }

  return item;
}

function ensureCodexContentPart(
  item: Record<string, unknown>,
  contentIndex: number,
): Record<string, unknown> {
  if (!Array.isArray(item.content)) {
    item.content = [];
  }

  return ensureRecordArrayEntry(item.content as unknown[], contentIndex);
}

function reconstructCodexSseResponse(rawText: string): unknown {
  const messages = parseSseMessages(rawText);
  let responseBase: Record<string, unknown> | null = null;
  const outputItems: unknown[] = [];
  const itemIndexById = new Map<string, number>();

  for (const message of messages) {
    if (!isRecord(message.data)) {
      continue;
    }

    const event = message.data;
    const eventType = getStringField(event, "type") ?? message.event ?? "";

    if (
      (eventType === "response.created" ||
        eventType === "response.in_progress" ||
        eventType === "response.completed" ||
        eventType === "response.queued") &&
      isRecord(event.response)
    ) {
      responseBase = cloneRecord(event.response);
      continue;
    }

    if (
      (eventType === "response.output_item.added" ||
        eventType === "response.output_item.done") &&
      isRecord(event.item)
    ) {
      const outputIndex = getNumberField(event, "output_index");
      if (outputIndex !== null) {
        const nextItem = cloneRecord(event.item);
        setSparseArrayEntry(outputItems, outputIndex, nextItem);

        const itemId = getStringField(nextItem, "id");
        if (itemId) {
          itemIndexById.set(itemId, outputIndex);
        }
      }
      continue;
    }

    if (
      (eventType === "response.content_part.added" ||
        eventType === "response.content_part.done") &&
      isRecord(event.part)
    ) {
        const item = ensureCodexOutputItem(outputItems, itemIndexById, event);
      const contentIndex = getNumberField(event, "content_index");
      if (item && contentIndex !== null) {
        if (!Array.isArray(item.content)) {
          item.content = [];
        }
        setSparseArrayEntry(item.content as (unknown | undefined)[], contentIndex, cloneJson(event.part));
      }
      continue;
    }

    if (eventType === "response.output_text.delta") {
      const item = ensureCodexOutputItem(outputItems, itemIndexById, event);
      const contentIndex = getNumberField(event, "content_index");
      const delta = getStringField(event, "delta");

      if (item && contentIndex !== null && delta !== null) {
        const part = ensureCodexContentPart(item, contentIndex);
        if (typeof part.type !== "string") {
          part.type = "output_text";
        }
        part.text = `${typeof part.text === "string" ? part.text : ""}${delta}`;
      }
      continue;
    }

    if (eventType === "response.output_text.done") {
      const item = ensureCodexOutputItem(outputItems, itemIndexById, event);
      const contentIndex = getNumberField(event, "content_index");
      const text = getStringField(event, "text");

      if (item && contentIndex !== null && text !== null) {
        const part = ensureCodexContentPart(item, contentIndex);
        if (typeof part.type !== "string") {
          part.type = "output_text";
        }
        part.text = text;
      }
      continue;
    }

    if (eventType === "response.output_text.annotation.added") {
      const item = ensureCodexOutputItem(outputItems, itemIndexById, event);
      const contentIndex = getNumberField(event, "content_index");
      const annotationIndex = getNumberField(event, "annotation_index");

      if (
        item &&
        contentIndex !== null &&
        annotationIndex !== null &&
        event.annotation !== undefined
      ) {
        const part = ensureCodexContentPart(item, contentIndex);
        if (!Array.isArray(part.annotations)) {
          part.annotations = [];
        }
        setSparseArrayEntry(
          part.annotations as (unknown | undefined)[],
          annotationIndex,
          cloneJson(event.annotation),
        );
      }
      continue;
    }

    if (
      eventType === "response.function_call_arguments.delta" ||
      eventType === "response.mcp_call_arguments.delta"
    ) {
      const item = ensureCodexOutputItem(outputItems, itemIndexById, event);
      const delta = getStringField(event, "delta");

      if (item && delta !== null) {
        item.arguments = `${typeof item.arguments === "string" ? item.arguments : ""}${delta}`;
      }
      continue;
    }

    if (
      eventType === "response.function_call_arguments.done" ||
      eventType === "response.mcp_call_arguments.done"
    ) {
      const item = ensureCodexOutputItem(outputItems, itemIndexById, event);
      const argumentsText = getStringField(event, "arguments");

      if (item && argumentsText !== null) {
        item.arguments = argumentsText;
      }
      continue;
    }

    if (eventType === "response.custom_tool_call_input.delta") {
      const item = ensureCodexOutputItem(outputItems, itemIndexById, event);
      const delta = getStringField(event, "delta");

      if (item && delta !== null) {
        item.input = `${typeof item.input === "string" ? item.input : ""}${delta}`;
      }
      continue;
    }

    if (eventType === "response.custom_tool_call_input.done") {
      const item = ensureCodexOutputItem(outputItems, itemIndexById, event);
      const input = getStringField(event, "input");

      if (item && input !== null) {
        item.input = input;
      }
      continue;
    }

    if (eventType === "response.code_interpreter_call_code.delta") {
      const item = ensureCodexOutputItem(outputItems, itemIndexById, event);
      const delta = getStringField(event, "delta");

      if (item && delta !== null) {
        item.code = `${typeof item.code === "string" ? item.code : ""}${delta}`;
      }
      continue;
    }

    if (eventType === "response.code_interpreter_call_code.done") {
      const item = ensureCodexOutputItem(outputItems, itemIndexById, event);
      const code = getStringField(event, "code");

      if (item && code !== null) {
        item.code = code;
      }
    }
  }

  const mergedOutput: (unknown | undefined)[] = Array.isArray(responseBase?.output)
    ? [...responseBase.output]
    : [];

  outputItems.forEach((item, index) => {
    if (item !== undefined) {
      setSparseArrayEntry(mergedOutput, index, item);
    }
  });

  const output = denseArray(mergedOutput);
  if (responseBase) {
    const response = cloneRecord(responseBase);
    response.output = output;
    return response;
  }

  if (output.length > 0) {
    return { output };
  }

  return null;
}

function reconstructClaudeSseMessage(rawText: string): unknown {
  const messages = parseSseMessages(rawText);
  let finalMessage: Record<string, unknown> | null = null;
  const toolInputBuffers = new Map<number, string>();

  for (const message of messages) {
    if (!isRecord(message.data)) {
      continue;
    }

    const event = message.data;
    const eventType = getStringField(event, "type") ?? message.event ?? "";

    if (eventType === "error") {
      return cloneRecord(event);
    }

    if (eventType === "message_start" && isRecord(event.message)) {
      finalMessage = cloneRecord(event.message);
      continue;
    }

    if (!finalMessage) {
      continue;
    }

    if (!Array.isArray(finalMessage.content)) {
      finalMessage.content = [];
    }

    if (eventType === "content_block_start" && isRecord(event.content_block)) {
      const index = getNumberField(event, "index");
      if (index !== null) {
        setSparseArrayEntry(
          finalMessage.content as (unknown | undefined)[],
          index,
          cloneJson(event.content_block),
        );
      }
      continue;
    }

    if (eventType === "content_block_delta") {
      const index = getNumberField(event, "index");
      if (index === null || !isRecord(event.delta)) {
        continue;
      }

      const block = ensureRecordArrayEntry(finalMessage.content as unknown[], index);
      const deltaType = getStringField(event.delta, "type") ?? "";

      if (deltaType === "text_delta") {
        const text = getStringField(event.delta, "text");
        if (text !== null) {
          block.text = `${typeof block.text === "string" ? block.text : ""}${text}`;
        }
        continue;
      }

      if (deltaType === "input_json_delta") {
        const partialJson = getStringField(event.delta, "partial_json");
        if (partialJson !== null) {
          const nextJson = `${toolInputBuffers.get(index) ?? ""}${partialJson}`;
          toolInputBuffers.set(index, nextJson);
          block.input = tryParseTextAsJson(nextJson) ?? nextJson;
        }
        continue;
      }

      if (deltaType === "thinking_delta") {
        const thinking = getStringField(event.delta, "thinking");
        if (thinking !== null) {
          block.thinking = `${typeof block.thinking === "string" ? block.thinking : ""}${thinking}`;
        }
        continue;
      }

      if (deltaType === "signature_delta") {
        const signature = getStringField(event.delta, "signature");
        if (signature !== null) {
          block.signature = signature;
        }
      }
      continue;
    }

    if (eventType === "content_block_stop") {
      const index = getNumberField(event, "index");
      if (index === null) {
        continue;
      }

      const bufferedJson = toolInputBuffers.get(index);
      if (bufferedJson !== undefined) {
        const block = ensureRecordArrayEntry(finalMessage.content as unknown[], index);
        block.input = tryParseTextAsJson(bufferedJson) ?? bufferedJson;
      }
      continue;
    }

    if (eventType === "message_delta") {
      if (isRecord(event.delta)) {
        assignRecordFields(finalMessage, event.delta);
      }

      if (isRecord(event.usage)) {
        finalMessage.usage = cloneRecord(event.usage);
      }
    }
  }

  if (!finalMessage) {
    return null;
  }

  if (Array.isArray(finalMessage.content)) {
    finalMessage.content = denseArray(finalMessage.content as (unknown | undefined)[]);
  }

  return finalMessage;
}

function reconstructSseResponse(provider: Provider, rawText: string): unknown {
  return provider === "claude"
    ? reconstructClaudeSseMessage(rawText)
    : reconstructCodexSseResponse(rawText);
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

function extractSseFinalText(provider: Provider, rawText: string): string {
  const events = parseSseEvents(rawText);
  const chunks: string[] = [];
  let completedText = "";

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
          completedText = text;
        }
      }
    }
  }

  return completedText || chunks.join("");
}

export function extractDisplayResponseBody(
  provider: Provider,
  mode: ResponseMode,
  body: unknown,
): unknown {
  if (mode === "sse" && typeof body === "string") {
    const response = reconstructSseResponse(provider, body);
    return response ?? body;
  }

  return body;
}

export function summarizeResponseBody(
  provider: Provider,
  mode: "json" | "text" | "sse",
  body: unknown,
): string {
  if (mode === "sse" && typeof body === "string") {
    const text = extractSseFinalText(provider, body);
    return text ? text.slice(0, 3000) : body.slice(0, 3000);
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
