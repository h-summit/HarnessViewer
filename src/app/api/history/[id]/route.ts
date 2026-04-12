import { deleteTurn, getTurn } from "@/lib/store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{
    id: string;
  }>;
}

export async function GET(_request: Request, context: RouteContext) {
  const { id } = await context.params;
  const turn = await getTurn(id);
  if (!turn) {
    return Response.json({ error: "Turn not found." }, { status: 404 });
  }
  return Response.json({ turn });
}

export async function DELETE(_request: Request, context: RouteContext) {
  const { id } = await context.params;
  const removed = await deleteTurn(id);
  if (!removed) {
    return Response.json({ error: "Turn not found." }, { status: 404 });
  }
  return Response.json({ ok: true });
}
