import { browserWriteError } from "@/lib/browser-request";
import { selectedDeckStock } from "@/lib/deck-committed-printings";
import { lockWritableDeck, DeckTradeWriteError } from "@/lib/deck-write-fence";
import { NextRequest } from "next/server";
import { revalidatePath } from "next/cache";
import { getAccessScope, requireLogin } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getDeckManagementPolicy } from "@/lib/deck-management-policy";
import { returnCommittedInventoryFromDeckTx } from "@/lib/deck-inventory";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ deckId: string }> },
) {
  const requestError = browserWriteError(request, true);
  if (requestError) return requestError;
  const user = await requireLogin();
  const scope = await getAccessScope(user);
  const { deckId } = await params;
  const policy = await getDeckManagementPolicy(
    deckId,
    user,
    scope?.mode === "admin",
  );
  const { deck } = policy;
  if (!deck || !policy.canManage) {
    return Response.json({ error: "Not authorized." }, { status: 403 });
  }
  if (policy.isLeagueDeck) {
    return Response.json(
      { error: "League decks do not support physical inventory commitment." },
      { status: 400 },
    );
  }
  const ownerPlayerId = deck.ownerUser.playerId;
  if (!ownerPlayerId) {
    return Response.json(
      { error: "Deck owner does not have an inventory owner profile." },
      { status: 400 },
    );
  }
  const body = await request.json().catch(() => ({}));
  const destinationLocationId =
    typeof body.destinationLocationId === "string"
      ? body.destinationLocationId
      : "";
  const rowIds = Array.isArray(body.rowIds)
    ? body.rowIds.filter((id: unknown): id is string => typeof id === "string")
    : [];
  if (body.rowIds !== undefined && (!rowIds.length || rowIds.length !== body.rowIds.length))
    return Response.json({ error: "Select valid deck entries to return." }, { status: 400 });
  const quantity = Number(body.quantity);
  if (body.quantity != null && (!Number.isSafeInteger(quantity) || quantity < 1))
    return Response.json({ error: "Choose a positive whole quantity." }, { status: 400 });
  const cardIds = typeof body.cardId === "string" && body.cardId ? [body.cardId] : undefined;
  let skippedRows = 0;
  try {
    const result = await prisma.$transaction(async (tx) => {
      await lockWritableDeck(tx, deckId, deck.ownerUserId);
      const selected = rowIds.length ? await selectedDeckStock(tx, deckId, ownerPlayerId, rowIds) : undefined;
      if (selected && !selected.quantities.size) throw new Error("Selected rows have no committed copies to return.");
      skippedRows = selected?.skippedRows ?? 0;
      return returnCommittedInventoryFromDeckTx(tx, {
        actorUserId: user.id,
        ownerPlayerId,
        deckId,
        deckName: deck.name,
        destinationLocationId,
        destinationLocationSection: body.destinationLocationSection,
        mode: rowIds.length ? "bulk_returned_from_deck" : "returned_from_deck",
        quantities: selected?.quantities,
        cardIds,
        maxQuantity:
          Number.isFinite(quantity) && quantity > 0 ? quantity : undefined,
      });
    });
    revalidatePath(`/decks/${deckId}`);
    revalidatePath("/inventory");
    revalidatePath("/locations");
    return Response.json({ ...result, skippedRows });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Return failed." },
      { status: error instanceof DeckTradeWriteError ? 409 : 400 },
    );
  }
}
