import { parseProxyResponseText, resolveModel } from "@/lib/providers";
import { getRelayConfig } from "@/lib/relay-config";
import {
  buildRelayUpstreamUrl,
  copyForwardHeaders,
  createRelayDraft,
  deriveClientTurnId,
  deriveSessionId,
  detectTurnSignal,
  shouldCaptureRelay,
} from "@/lib/relay";
import { saveTurn } from "@/lib/store";
import type { Provider } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{
    provider: string;
    path?: string[];
  }>;
}

function isProvider(value: string): value is Provider {
  return value === "claude" || value === "codex";
}

function parseRequestPayload(contentType: string, bodyText: string): unknown {
  if (!bodyText) {
    return null;
  }
  if (contentType.includes("application/json")) {
    try {
      return JSON.parse(bodyText) as unknown;
    } catch {
      return bodyText;
    }
  }
  return bodyText;
}

function encodeBodyForUpstream(method: string, bodyText: string) {
  const methodKey = method.toUpperCase();
  if (methodKey === "GET" || methodKey === "HEAD") {
    return undefined;
  }
  if (!bodyText) {
    return undefined;
  }
  return bodyText;
}

function responseInitFromUpstream(response: Response): ResponseInit {
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.delete("transfer-encoding");
  headers.delete("content-encoding");
  return {
    status: response.status,
    statusText: response.statusText,
    headers,
  };
}

function concatChunks(chunks: Uint8Array[]) {
  const totalLength = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const combined = new Uint8Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

function formatFetchError(error: unknown) {
  if (!(error instanceof Error)) {
    return String(error);
  }

  const cause = error.cause;
  if (!cause || typeof cause !== "object") {
    return error.message;
  }

  const details = cause as {
    code?: string;
    address?: string;
    port?: number;
    errors?: Array<{
      code?: string;
      address?: string;
      port?: number;
      message?: string;
    }>;
  };

  if (Array.isArray(details.errors) && details.errors.length > 0) {
    const summary = details.errors
      .map((entry) => {
        const code = entry.code ?? "UNKNOWN";
        const address = entry.address ?? "unknown";
        const port = entry.port ? `:${entry.port}` : "";
        return `${code} ${address}${port}`;
      })
      .join("; ");
    return `${error.message} (${summary})`;
  }

  if (details.code) {
    const address = details.address ? ` ${details.address}` : "";
    const port = details.port ? `:${details.port}` : "";
    return `${error.message} (${details.code}${address}${port})`;
  }

  return error.message;
}

async function saveRelayErrorCall(params: {
  provider: Provider;
  baseUrl: string;
  upstreamUrl: string;
  requestPath: string;
  method: string;
  originalPayload: unknown;
  requestHeaders: Headers;
  upstreamHeaders: Headers;
  errorMessage: string;
}) {
  const draft = createRelayDraft({
    provider: params.provider,
    sessionId: deriveSessionId(
      params.provider,
      params.requestHeaders,
      params.originalPayload,
    ),
    clientTurnId: deriveClientTurnId(
      params.provider,
      params.requestHeaders,
      params.originalPayload,
    ),
    turnSignal: detectTurnSignal(params.provider, params.originalPayload),
    model: resolveModel(params.originalPayload),
    baseUrl: params.baseUrl,
    upstreamUrl: params.upstreamUrl,
    requestPath: params.requestPath,
    method: params.method,
    originalPayload: params.originalPayload,
    upstreamPayload: params.originalPayload,
    incomingHeaders: params.requestHeaders,
    upstreamHeaders: params.upstreamHeaders,
  });

  await saveTurn({
    ...draft,
    response: {
      status: 502,
      ok: false,
      mode: "text",
      contentType: "text/plain",
      body: params.errorMessage,
      preview: params.errorMessage,
      error: params.errorMessage,
    },
  });
}

async function relayRequest(request: Request, context: RouteContext) {
  const { provider: rawProvider, path = [] } = await context.params;
  if (!isProvider(rawProvider)) {
    return Response.json({ error: "Unsupported provider." }, { status: 404 });
  }

  if (path.length === 0) {
    return Response.json({
      provider: rawProvider,
      message: "Use this URL as the client base URL and let the client append its API path.",
    });
  }

  const relayConfig = await getRelayConfig();
  const upstreamBaseUrl =
    rawProvider === "claude"
      ? relayConfig.claudeBaseUrl
      : relayConfig.codexBaseUrl;
  const upstreamUrl = buildRelayUpstreamUrl(
    rawProvider,
    upstreamBaseUrl,
    path,
    new URL(request.url).search,
  );

  const method = request.method.toUpperCase();
  const contentType = request.headers.get("content-type") ?? "";
  const shouldCapture = shouldCaptureRelay(method, path);
  const bodyBytes = new Uint8Array(await request.arrayBuffer());
  const bodyText = new TextDecoder().decode(bodyBytes);
  const originalPayload = parseRequestPayload(contentType, bodyText);

  const upstreamHeaders = copyForwardHeaders(request.headers);

  let upstreamResponse: Response;
  try {
    upstreamResponse = await fetch(upstreamUrl, {
      method,
      headers: upstreamHeaders,
      body: encodeBodyForUpstream(method, bodyText),
      cache: "no-store",
    });
  } catch (error) {
    if (shouldCapture) {
      await saveRelayErrorCall({
        provider: rawProvider,
        baseUrl: upstreamBaseUrl,
        upstreamUrl,
        requestPath: `/${path.join("/")}`,
        method,
        originalPayload,
        requestHeaders: request.headers,
        upstreamHeaders,
        errorMessage: formatFetchError(error),
      });
    }

    return Response.json(
      {
        error: "Failed to reach upstream provider.",
        details: formatFetchError(error),
      },
      { status: 502 },
    );
  }

  if (!shouldCapture || !upstreamResponse.body) {
    return new Response(upstreamResponse.body, responseInitFromUpstream(upstreamResponse));
  }

  const draft = createRelayDraft({
    provider: rawProvider,
    sessionId: deriveSessionId(rawProvider, request.headers, originalPayload),
    clientTurnId: deriveClientTurnId(rawProvider, request.headers, originalPayload),
    turnSignal: detectTurnSignal(rawProvider, originalPayload),
    model: resolveModel(originalPayload),
    baseUrl: upstreamBaseUrl,
    upstreamUrl,
    requestPath: `/${path.join("/")}`,
    method,
    originalPayload,
    upstreamPayload: originalPayload,
    incomingHeaders: request.headers,
    upstreamHeaders,
  });

  const reader = upstreamResponse.body.getReader();
  const capturedChunks: Uint8Array[] = [];

  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) {
        const contentTypeHeader = upstreamResponse.headers.get("content-type") ?? "";
        const bodyTextValue = new TextDecoder().decode(concatChunks(capturedChunks));
        const parsed = parseProxyResponseText(
          rawProvider,
          contentTypeHeader,
          bodyTextValue,
        );
        await saveTurn({
          ...draft,
          response: {
            status: upstreamResponse.status,
            ok: upstreamResponse.ok,
            mode: parsed.mode,
            contentType: parsed.contentType,
            body: parsed.body,
            preview: parsed.preview,
            error: upstreamResponse.ok ? null : parsed.preview,
          },
        });
        controller.close();
        return;
      }

      if (value) {
        capturedChunks.push(value.slice());
        controller.enqueue(value);
      }
    },
    async cancel(reason) {
      await reader.cancel(reason);
    },
  });

  return new Response(stream, responseInitFromUpstream(upstreamResponse));
}

export async function GET(request: Request, context: RouteContext) {
  return relayRequest(request, context);
}

export async function POST(request: Request, context: RouteContext) {
  return relayRequest(request, context);
}

export async function PUT(request: Request, context: RouteContext) {
  return relayRequest(request, context);
}

export async function PATCH(request: Request, context: RouteContext) {
  return relayRequest(request, context);
}

export async function DELETE(request: Request, context: RouteContext) {
  return relayRequest(request, context);
}

export async function OPTIONS() {
  return new Response(null, {
    status: 204,
    headers: {
      Allow: "GET, POST, PUT, PATCH, DELETE, OPTIONS",
    },
  });
}
