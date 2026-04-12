import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import type { HistoryStore, SavedCall } from "@/lib/types";

const STORE_DIR = path.join(process.cwd(), ".data");
const STORE_FILE = path.join(STORE_DIR, "payload-history.json");

let writeQueue = Promise.resolve();

async function ensureStoreFile() {
  await mkdir(STORE_DIR, { recursive: true });
  try {
    await readFile(STORE_FILE, "utf8");
  } catch {
    const initial: HistoryStore = { calls: [] };
    await writeFile(STORE_FILE, JSON.stringify(initial, null, 2), "utf8");
  }
}

async function readStore(): Promise<HistoryStore> {
  await ensureStoreFile();
  const raw = await readFile(STORE_FILE, "utf8");
  const parsed = JSON.parse(raw) as Partial<HistoryStore> & {
    turns?: SavedCall[];
  };
  const legacyCalls = Array.isArray(parsed.turns) ? parsed.turns : [];
  const calls = Array.isArray(parsed.calls) ? parsed.calls : legacyCalls;
  return {
    calls,
  };
}

async function writeStore(store: HistoryStore) {
  await ensureStoreFile();
  await writeFile(STORE_FILE, JSON.stringify(store, null, 2), "utf8");
}

function normalizeCall(call: SavedCall): SavedCall {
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
    request: {
      ...call.request,
      incomingHeaders:
        call.request && typeof call.request.incomingHeaders === "object" && call.request.incomingHeaders
          ? call.request.incomingHeaders
          : {},
    },
  };
}

function sortDesc(calls: SavedCall[]) {
  return [...calls]
    .map((call) => normalizeCall(call))
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
}

function sortAsc(calls: SavedCall[]) {
  return [...calls]
    .map((call) => normalizeCall(call))
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
}

function assignTurnMetadata(calls: SavedCall[], draft: SavedCall): SavedCall {
  const sessionCalls = sortAsc(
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

export async function listTurns(): Promise<SavedCall[]> {
  const store = await readStore();
  return sortDesc(store.calls);
}

export async function getTurn(id: string): Promise<SavedCall | null> {
  const store = await readStore();
  const call = store.calls.find((entry) => entry.id === id) ?? null;
  return call ? normalizeCall(call) : null;
}

export async function saveTurn(turn: SavedCall): Promise<SavedCall> {
  let savedTurn = normalizeCall(turn);
  writeQueue = writeQueue.then(async () => {
    const store = await readStore();
    const normalizedTurn = normalizeCall(turn);
    const assigned = assignTurnMetadata(store.calls, normalizedTurn);
    savedTurn = assigned;
    store.calls.unshift(assigned);
    await writeStore(store);
  });
  await writeQueue;
  return savedTurn;
}

export async function deleteTurn(id: string): Promise<boolean> {
  let removed = false;
  writeQueue = writeQueue.then(async () => {
    const store = await readStore();
    const nextTurns = store.calls.filter((turn) => turn.id !== id);
    removed = nextTurns.length !== store.calls.length;
    if (removed) {
      await writeStore({ calls: nextTurns });
    }
  });
  await writeQueue;
  return removed;
}

export async function clearTurns(): Promise<void> {
  writeQueue = writeQueue.then(async () => {
    await writeStore({ calls: [] });
  });
  await writeQueue;
}
