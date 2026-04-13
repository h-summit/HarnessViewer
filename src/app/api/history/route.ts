import { clearTurns, listTurnSummaries } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const calls = await listTurnSummaries();
  return Response.json({ calls });
}

export async function DELETE() {
  await clearTurns();
  return Response.json({ ok: true });
}
