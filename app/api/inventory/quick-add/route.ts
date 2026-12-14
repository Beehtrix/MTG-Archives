import { revalidatePath } from "next/cache";
import { FoilStatus } from "@prisma/client";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth";
import { browserWriteError } from "@/lib/browser-request";
import { prisma } from "@/lib/prisma";
import { recordManualAdd } from "@/lib/inventory-quick-add";

export const dynamic = "force-dynamic";
const headers = { "Cache-Control": "private, no-store" };
const body = z.object({
  requestId: z.string().uuid(),
  cardId: z.string().min(1).max(150),
  locationId: z.string().min(1).max(150),
  locationSection: z.string().max(200).optional(),
  quantity: z.number().int().min(1).max(999),
  foilStatus: z.nativeEnum(FoilStatus),
  condition: z.string().trim().min(1).max(20),
  language: z.string().trim().min(1).max(10),
}).strict();

export async function POST(request: Request) {
  const requestError = browserWriteError(request, true);
  if (requestError) return requestError;
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Sign in to add cards." }, { status: 401, headers });
  if (!user.playerId) return Response.json({ error: "Your account is not linked to inventory." }, { status: 403, headers });
  const parsed = body.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Choose a printing, quantity and location." }, { status: 400, headers });
  try {
    const result = await recordManualAdd(prisma, { id: user.id, playerId: user.playerId }, {
      ...parsed.data, reason: "Quick add by hand.",
    });
    revalidatePath("/inventory");
    revalidatePath("/locations");
    return Response.json(result, { headers });
  } catch (error) {
    // addInventoryCardToLocation reports a missing printing or location in plain words.
    const message = error instanceof Error && /printing|location/i.test(error.message)
      ? error.message : "The card could not be added. Try again.";
    return Response.json({ error: message }, { status: 409, headers });
  }
}
