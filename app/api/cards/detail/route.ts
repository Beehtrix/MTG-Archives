import { z } from "zod";
import { getCurrentUser } from "@/lib/auth";
import { readCardDetail } from "@/lib/card-detail";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };
const id = z.string().trim().min(1).max(128).optional();
const target = z.object({
  name: z.string().trim().min(1).max(512), cardId: id, scryfallId: id, oracleId: id,
  finish: z.enum(["NONFOIL", "FOIL", "ETCHED"]).optional(),
}).strict();

export async function GET(request: Request) {
  const viewer = await getCurrentUser();
  if (!viewer) return Response.json({ error: "Sign in to view collection details." }, { status: 401, headers });
  const input = target.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!input.success) return Response.json({ error: "Invalid card selection." }, { status: 400, headers });
  return Response.json(await readCardDetail(prisma, viewer, input.data), { headers });
}
