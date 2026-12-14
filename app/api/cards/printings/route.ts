import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { listQuickAddPrintings } from "@/lib/quick-add-catalog";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  if (!(await getCurrentUser())) return Response.json({ error: "Sign in to view printings." }, { status: 401, headers });
  const name = (new URL(request.url).searchParams.get("name") ?? "").trim();
  if (!name || name.length > 300) return Response.json({ error: "Choose a card name." }, { status: 400, headers });
  return Response.json({ name, printings: await listQuickAddPrintings(prisma, name) }, { headers });
}
