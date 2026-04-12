import { getRelayConfig, saveRelayConfig } from "@/lib/relay-config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function badRequest(message: string) {
  return Response.json({ error: message }, { status: 400 });
}

export async function GET() {
  const config = await getRelayConfig();
  return Response.json({ config });
}

export async function PUT(request: Request) {
  let body: unknown;
  try {
    body = (await request.json()) as unknown;
  } catch {
    return badRequest("Config body must be valid JSON.");
  }

  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return badRequest("Config body must be a JSON object.");
  }

  const candidate = body as Record<string, unknown>;
  if (typeof candidate.claudeBaseUrl !== "string") {
    return badRequest("claudeBaseUrl must be a string.");
  }
  if (typeof candidate.codexBaseUrl !== "string") {
    return badRequest("codexBaseUrl must be a string.");
  }

  const config = await saveRelayConfig({
    claudeBaseUrl: candidate.claudeBaseUrl,
    codexBaseUrl: candidate.codexBaseUrl,
  });

  return Response.json({ config });
}
