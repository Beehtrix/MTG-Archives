import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { searchQuickAddNames } from "@/lib/quick-add-catalog";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };

// Public catalog names only; ownership never enters this response.
export async function GET(request: Request) {
  if (!(await getCurrentUser())) return Response.json({ error: "Sign in to search cards." }, { status: 401, headers });
  const q = (new URL(request.url).searchParams.get("q") ?? "").slice(0, 200);
  return Response.json({ query: q.trim(), names: await searchQuickAddNames(prisma, q) }, { headers });
}
