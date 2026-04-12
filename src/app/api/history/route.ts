import { clearTurns, listTurns } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const calls = await listTurns();
  return Response.json({ calls });
}

export async function DELETE() {
  await clearTurns();
  return Response.json({ ok: true });
}
