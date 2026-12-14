import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth";
import { browserWriteError } from "@/lib/browser-request";
import { prisma } from "@/lib/prisma";
import { ManualAddUndoRefused, undoManualAdd } from "@/lib/inventory-quick-add";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };
const body = z.object({ requestId: z.string().uuid() }).strict();

export async function POST(request: Request) {
  const requestError = browserWriteError(request, true);
  if (requestError) return requestError;
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Sign in to undo." }, { status: 401, headers });
  if (!user.playerId) return Response.json({ error: "Your account is not linked to inventory." }, { status: 403, headers });
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Choose an addition to undo." }, { status: 400, headers });
  try {
    const result = await undoManualAdd(prisma, { id: user.id, playerId: user.playerId }, parsed.data.requestId);
    revalidatePath("/inventory");
    revalidatePath("/locations");
    return Response.json(result, { headers });
  } catch (error) {
    if (error instanceof ManualAddUndoRefused) return Response.json({ error: error.message }, { status: 409, headers });
    throw error;
  }
}
