import { createHash } from "node:crypto";
import {
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

import type {
  SavedCall,
  SavedCallResponseSummary,
  SavedCallSummary,
} from "@/lib/types";

const STORE_DIR = path.join(process.cwd(), ".data");
const LEGACY_STORE_FILE = path.join(STORE_DIR, "payload-history.json");
const HISTORY_ROOT = path.join(STORE_DIR, "history");
const SESSION_ROOT = path.join(HISTORY_ROOT, "sessions");
const CALL_INDEX_ROOT = path.join(HISTORY_ROOT, "by-id");

interface CallIndexRecord extends SavedCallSummary {
  storagePath: string;
}

let writeQueue: Promise<void> = Promise.resolve();

function buildTempFilePath(filePath: string) {
  return `${filePath}.${process.pid}.${Date.now()}.${Math.random()
    .toString(16)
    .slice(2)}.tmp`;
}

async function writeFileAtomic(filePath: string, content: string) {
  const tempFilePath = buildTempFilePath(filePath);
  await writeFile(tempFilePath, content, "utf8");
  await rename(tempFilePath, filePath);
}

async function ensureHistoryDirectories() {
  await mkdir(SESSION_ROOT, { recursive: true });
  await mkdir(CALL_INDEX_ROOT, { recursive: true });
}

function createFilesystemSegment(value: string, fallback: string) {
  const trimmed = value.trim();
  if (!trimmed) {
    return fallback;
  }

  const encoded = encodeURIComponent(trimmed).replace(/%/g, "_");
  if (encoded.length <= 120) {
    return encoded;
  }

  const hash = createHash("sha1").update(trimmed).digest("hex").slice(0, 12);
  return `${encoded.slice(0, 80)}--${hash}`;
}

function buildSessionDirectoryName(call: SavedCallSummary) {
  return createFilesystemSegment(
    call.sessionId,
    `${call.provider}-anonymous-session`,
  );
}

function buildTurnDirectoryName(call: SavedCallSummary) {
  return `turn-${String(call.turnIndex).padStart(6, "0")}--${createFilesystemSegment(
    call.turnId,
    "unknown-turn",
  )}`;
}

function buildCallFileName(call: SavedCallSummary) {
  return `call-${String(call.callIndex).padStart(6, "0")}--${createFilesystemSegment(
    call.id,
    "call",
  )}.json`;
}

function buildCallStorageRelativePath(call: SavedCallSummary) {
  return path.join(
    "sessions",
    call.provider,
    buildSessionDirectoryName(call),
    buildTurnDirectoryName(call),
    buildCallFileName(call),
  );
}

function buildCallStoragePath(call: SavedCallSummary) {
  return path.join(HISTORY_ROOT, buildCallStorageRelativePath(call));
}

function buildCallStoragePathFromRecord(record: CallIndexRecord) {
  return path.join(HISTORY_ROOT, record.storagePath);
}

function buildCallIndexPath(id: string) {
  return path.join(
    CALL_INDEX_ROOT,
    `${createFilesystemSegment(id, "call-id")}.json`,
  );
}

async function readJsonFile<T>(filePath: string): Promise<T> {
  const raw = await readFile(filePath, "utf8");
  return JSON.parse(raw) as T;
}

async function tryReadJsonFile<T>(filePath: string): Promise<T | null> {
  try {
    return await readJsonFile<T>(filePath);
  } catch (error) {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "ENOENT"
    ) {
      return null;
    }
    throw error;
  }
}

function normalizeResponseSummary(
  response: Partial<SavedCallResponseSummary> | null | undefined,
): SavedCallResponseSummary {
  return {
    status: typeof response?.status === "number" ? response.status : 0,
    ok: typeof response?.ok === "boolean" ? response.ok : false,
    mode:
      response?.mode === "json" || response?.mode === "sse" || response?.mode === "text"
        ? response.mode
        : "text",
    contentType:
      typeof response?.contentType === "string" ? response.contentType : "",
    preview: typeof response?.preview === "string" ? response.preview : "",
    error: typeof response?.error === "string" ? response.error : null,
  };
}

function normalizeCallSummary(call: SavedCallSummary): SavedCallSummary {
  const sessionId =
    typeof call.sessionId === "string" && call.sessionId.trim()
      ? call.sessionId
      : `legacy-${call.provider}-${call.id}`;
  const clientTurnId =
    typeof call.clientTurnId === "string" ? call.clientTurnId.trim() : "";
  const turnIndex =
    typeof call.turnIndex === "number" && Number.isFinite(call.turnIndex)
      ? call.turnIndex
      : 1;
  const callIndex =
    typeof call.callIndex === "number" && Number.isFinite(call.callIndex)
      ? call.callIndex
      : 1;

  return {
    ...call,
    mode: call.mode === "relay" ? "relay" : "manual",
    inputFormat:
      call.inputFormat === "native" ||
      call.inputFormat === "openai-chat" ||
      call.inputFormat === "passthrough"
        ? call.inputFormat
        : "native",
    sessionId,
    clientTurnId,
    turnId:
      typeof call.turnId === "string" && call.turnId.trim()
        ? call.turnId
        : `${call.provider}:${sessionId}:${turnIndex}`,
    turnIndex,
    callIndex,
    requestPath:
      typeof call.requestPath === "string" && call.requestPath.trim()
        ? call.requestPath
        : "/",
    turnSignal:
      call.turnSignal === "human" ||
      call.turnSignal === "followup" ||
      call.turnSignal === "unknown"
        ? call.turnSignal
        : "unknown",
    response: normalizeResponseSummary(call.response),
  };
}

function normalizeCall(call: SavedCall): SavedCall {
  const normalizedSummary = normalizeCallSummary(call);

  return {
    ...normalizedSummary,
    request: {
      ...call.request,
      incomingHeaders:
        call.request &&
        typeof call.request.incomingHeaders === "object" &&
        call.request.incomingHeaders
          ? call.request.incomingHeaders
          : {},
    },
    response: {
      ...normalizedSummary.response,
      body: call.response?.body ?? "",
    },
  };
}

function toCallSummary(call: SavedCall): SavedCallSummary {
  return normalizeCallSummary({
    id: call.id,
    createdAt: call.createdAt,
    mode: call.mode,
    provider: call.provider,
    inputFormat: call.inputFormat,
    model: call.model,
    sessionId: call.sessionId,
    clientTurnId: call.clientTurnId,
    turnId: call.turnId,
    turnIndex: call.turnIndex,
    callIndex: call.callIndex,
    requestPath: call.requestPath,
    turnSignal: call.turnSignal,
    baseUrl: call.baseUrl,
    upstreamUrl: call.upstreamUrl,
    response: call.response,
  });
}

function sortSummariesDesc(calls: SavedCallSummary[]) {
  return [...calls]
    .map((call) => normalizeCallSummary(call))
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
}

function sortSummariesAsc(calls: SavedCallSummary[]) {
  return [...calls]
    .map((call) => normalizeCallSummary(call))
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
}

function assignTurnMetadata(
  calls: SavedCallSummary[],
  draft: SavedCall,
): SavedCall {
  const sessionCalls = sortSummariesAsc(
    calls.filter(
      (call) => call.provider === draft.provider && call.sessionId === draft.sessionId,
    ),
  );
  const sameClientTurnCalls =
    draft.clientTurnId.length > 0
      ? sessionCalls.filter((call) => call.clientTurnId === draft.clientTurnId)
      : [];
  const latestInClientTurn = sameClientTurnCalls.at(-1) ?? null;

  if (latestInClientTurn) {
    return {
      ...draft,
      turnIndex: latestInClientTurn.turnIndex,
      callIndex: latestInClientTurn.callIndex + 1,
      turnId: latestInClientTurn.turnId,
    };
  }

  const latestInSession = sessionCalls.at(-1) ?? null;

  let turnIndex = 1;
  let callIndex = 1;

  if (latestInSession) {
    if (draft.turnSignal === "human") {
      turnIndex = latestInSession.turnIndex + 1;
      callIndex = 1;
    } else {
      turnIndex = latestInSession.turnIndex;
      callIndex = latestInSession.callIndex + 1;
    }
  }

  if (!latestInSession && draft.turnSignal !== "human") {
    turnIndex = 1;
    callIndex = 1;
  }

  return {
    ...draft,
    turnIndex,
    callIndex,
    turnId: `${draft.provider}:${draft.sessionId}:${turnIndex}`,
  };
}

async function readCallIndexRecord(id: string): Promise<CallIndexRecord | null> {
  const record = await tryReadJsonFile<CallIndexRecord>(buildCallIndexPath(id));
  if (!record) {
    return null;
  }

  return {
    ...normalizeCallSummary(record),
    storagePath:
      typeof record.storagePath === "string" ? record.storagePath : "",
  };
}

async function listCallIndexRecords(): Promise<CallIndexRecord[]> {
  await ensureHistoryDirectories();
  const entries = await readdir(CALL_INDEX_ROOT, { withFileTypes: true });
  const records = await Promise.all(
    entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
      .map(async (entry) => {
        try {
          const record = await readJsonFile<CallIndexRecord>(
            path.join(CALL_INDEX_ROOT, entry.name),
          );
          return {
            ...normalizeCallSummary(record),
            storagePath:
              typeof record.storagePath === "string" ? record.storagePath : "",
          };
        } catch {
          return null;
        }
      }),
  );

  return records.filter((record): record is CallIndexRecord => record !== null);
}

function toSummaryFromIndexRecord(record: CallIndexRecord): SavedCallSummary {
  return normalizeCallSummary({
    id: record.id,
    createdAt: record.createdAt,
    mode: record.mode,
    provider: record.provider,
    inputFormat: record.inputFormat,
    model: record.model,
    sessionId: record.sessionId,
    clientTurnId: record.clientTurnId,
    turnId: record.turnId,
    turnIndex: record.turnIndex,
    callIndex: record.callIndex,
    requestPath: record.requestPath,
    turnSignal: record.turnSignal,
    baseUrl: record.baseUrl,
    upstreamUrl: record.upstreamUrl,
    response: record.response,
  });
}

async function removeEmptyDirectories(startDir: string, stopBeforeDir: string) {
  let currentDir = startDir;

  while (currentDir.startsWith(stopBeforeDir) && currentDir !== stopBeforeDir) {
    const entries = await readdir(currentDir);
    if (entries.length > 0) {
      return;
    }

    await rm(currentDir, { recursive: false, force: true });
    currentDir = path.dirname(currentDir);
  }
}

export async function listTurnSummaries(): Promise<SavedCallSummary[]> {
  const records = await listCallIndexRecords();
  return sortSummariesDesc(records.map((record) => toSummaryFromIndexRecord(record)));
}

export async function getTurn(id: string): Promise<SavedCall | null> {
  const record = await readCallIndexRecord(id);
  if (!record || !record.storagePath) {
    return null;
  }

  const call = await tryReadJsonFile<SavedCall>(buildCallStoragePathFromRecord(record));
  return call ? normalizeCall(call) : null;
}

export async function saveTurn(turn: SavedCall): Promise<SavedCall> {
  let savedTurn = normalizeCall(turn);

  writeQueue = writeQueue
    .catch(() => undefined)
    .then(async () => {
      await ensureHistoryDirectories();
      const normalizedTurn = normalizeCall(turn);
      const sessionCalls = await listTurnSummaries();
      const assigned = assignTurnMetadata(sessionCalls, normalizedTurn);
      const callPath = buildCallStoragePath(assigned);
      const indexRecord: CallIndexRecord = {
        ...toCallSummary(assigned),
        storagePath: buildCallStorageRelativePath(assigned),
      };

      savedTurn = assigned;

      await mkdir(path.dirname(callPath), { recursive: true });
      await writeFileAtomic(callPath, JSON.stringify(assigned, null, 2));
      await writeFileAtomic(
        buildCallIndexPath(assigned.id),
        JSON.stringify(indexRecord, null, 2),
      );
    });

  await writeQueue;
  return savedTurn;
}

export async function deleteTurn(id: string): Promise<boolean> {
  let removed = false;

  writeQueue = writeQueue
    .catch(() => undefined)
    .then(async () => {
      const record = await readCallIndexRecord(id);
      if (!record || !record.storagePath) {
        return;
      }

      const callPath = buildCallStoragePathFromRecord(record);
      const indexPath = buildCallIndexPath(id);

      removed = true;

      await Promise.all([
        unlink(indexPath).catch(() => undefined),
        unlink(callPath).catch(() => undefined),
      ]);
      await removeEmptyDirectories(path.dirname(callPath), SESSION_ROOT).catch(
        () => undefined,
      );
    });

  await writeQueue;
  return removed;
}

export async function clearTurns(): Promise<void> {
  writeQueue = writeQueue
    .catch(() => undefined)
    .then(async () => {
      await Promise.all([
        rm(HISTORY_ROOT, { recursive: true, force: true }),
        rm(LEGACY_STORE_FILE, { force: true }),
      ]);
      await ensureHistoryDirectories();
    });

  await writeQueue;
}
