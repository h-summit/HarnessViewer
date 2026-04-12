import { randomUUID } from "node:crypto";

import { buildUpstreamRequest, readProxyResponse, resolveModel, sanitizeHeaders } from "@/lib/providers";
import { deriveSessionId, detectTurnSignal } from "@/lib/relay";
import { saveTurn } from "@/lib/store";
import type { ProxyRequestBody, SavedTurn } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isSupportedProvider(value: unknown): value is ProxyRequestBody["provider"] {
  return value === "claude" || value === "codex";
}

function isSupportedInputFormat(
  value: unknown,
): value is ProxyRequestBody["inputFormat"] {
  return value === "native" || value === "openai-chat";
}

function badRequest(message: string, details?: unknown) {
  return Response.json(
    {
      error: message,
      details,
    },
    { status: 400 },
  );
}

export async function POST(request: Request) {
  let body: unknown;

  try {
    body = (await request.json()) as unknown;
  } catch {
    return badRequest("Request body must be valid JSON.");
  }

  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return badRequest("Request body must be a JSON object.");
  }

  const candidate = body as Record<string, unknown>;
  if (!isSupportedProvider(candidate.provider)) {
    return badRequest("Provider must be either 'claude' or 'codex'.");
  }
  if (!isSupportedInputFormat(candidate.inputFormat)) {
    return badRequest("Input format must be either 'openai-chat' or 'native'.");
  }
  if (typeof candidate.baseUrl !== "string" || !candidate.baseUrl.trim()) {
    return badRequest("Base URL is required.");
  }
  if (typeof candidate.apiKey !== "string" || !candidate.apiKey.trim()) {
    return badRequest("API key is required.");
  }
  if (candidate.payload === undefined) {
    return badRequest("Payload is required.");
  }

  const proxyRequest: ProxyRequestBody = {
    provider: candidate.provider,
    inputFormat: candidate.inputFormat,
    baseUrl: candidate.baseUrl,
    apiKey: candidate.apiKey,
    payload: candidate.payload,
  };

  let upstreamRequest: ReturnType<typeof buildUpstreamRequest>;
  try {
    upstreamRequest = buildUpstreamRequest(proxyRequest);
  } catch (error) {
    return badRequest(
      error instanceof Error ? error.message : "Failed to build upstream request.",
    );
  }

  let upstreamResponse: Response;
  try {
    upstreamResponse = await fetch(upstreamRequest.url, {
      method: "POST",
      headers: upstreamRequest.headers,
      body: JSON.stringify(upstreamRequest.payload),
      cache: "no-store",
    });
  } catch (error) {
    return Response.json(
      {
        error: "Failed to reach upstream provider.",
        details: error instanceof Error ? error.message : String(error),
      },
      { status: 502 },
    );
  }

  const parsedResponse = await readProxyResponse(
    proxyRequest.provider,
    upstreamResponse,
  );

  const requestPath =
    proxyRequest.provider === "claude" ? "/v1/messages" : "/responses";
  const sessionHeaders = new Headers();
  const sessionId = deriveSessionId(
    proxyRequest.provider,
    sessionHeaders,
    upstreamRequest.payload,
  );
  const turnSignal = detectTurnSignal(proxyRequest.provider, upstreamRequest.payload);

  const turn: SavedTurn = {
    id: randomUUID(),
    createdAt: new Date().toISOString(),
    mode: "manual",
    provider: proxyRequest.provider,
    inputFormat: proxyRequest.inputFormat,
    model:
      resolveModel(upstreamRequest.payload) ||
      resolveModel(proxyRequest.payload) ||
      "unknown",
    sessionId,
    clientTurnId: "",
    turnId: "",
    turnIndex: 0,
    callIndex: 0,
    requestPath,
    turnSignal,
    baseUrl: proxyRequest.baseUrl,
    upstreamUrl: upstreamRequest.url,
    request: {
      method: "POST",
      originalPayload: proxyRequest.payload,
      upstreamPayload: upstreamRequest.payload,
      headers: sanitizeHeaders(upstreamRequest.headers),
      incomingHeaders: {},
    },
    response: {
      status: upstreamResponse.status,
      ok: upstreamResponse.ok,
      mode: parsedResponse.mode,
      contentType: parsedResponse.contentType,
      body: parsedResponse.body,
      preview: parsedResponse.preview,
      error: upstreamResponse.ok ? null : parsedResponse.preview,
    },
  };

  const savedTurn = await saveTurn(turn);

  return Response.json(
    {
      turn: savedTurn,
      upstream: {
        status: upstreamResponse.status,
        ok: upstreamResponse.ok,
        headers: {
          "content-type": parsedResponse.contentType,
        },
        body: parsedResponse.body,
      },
    },
    {
      status: upstreamResponse.ok ? 200 : upstreamResponse.status || 500,
    },
  );
}
