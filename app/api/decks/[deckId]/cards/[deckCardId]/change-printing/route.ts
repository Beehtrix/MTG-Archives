import { browserWriteError } from "@/lib/browser-request";
import { lockWritableDeck, DeckTradeWriteError } from "@/lib/deck-write-fence";
import { NextRequest } from "next/server";
import { revalidatePath } from "next/cache";
import { getAccessScope, requireLogin } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getDeckManagementPolicy } from "@/lib/deck-management-policy";
import { requireLeaguePrinting } from "@/lib/commander-league-inventory";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ deckId: string; deckCardId: string }> },
) {
  const requestError = browserWriteError(request, true);
  if (requestError) return requestError;
  const user = await requireLogin();
  const scope = await getAccessScope(user);
  const { deckId, deckCardId } = await params;
  const policy = await getDeckManagementPolicy(
    deckId,
    user,
    scope?.mode === "admin",
  );
  if (!policy.deck || !policy.canManage) {
    return Response.json({ error: "Not authorized." }, { status: 403 });
  }
  if (policy.locked) {
    return Response.json(
      { error: "This League deck is locked." },
      { status: 409 },
    );
  }
  const body = await request.json().catch(() => ({}));
  const cardId = typeof body.cardId === "string" ? body.cardId : "";
  if (!cardId) {
    return Response.json(
      { error: "Select a specific printing before changing this row." },
      { status: 400 },
    );
  }
  if (policy.deck.commanderLeagueDeck) {
    try {
      await requireLeaguePrinting(
        policy.deck.commanderLeagueDeck.leagueId,
        cardId,
      );
    } catch (error) {
      return Response.json(
        {
          error:
            error instanceof Error ? error.message : "Printing unavailable.",
        },
        { status: 400 },
      );
    }
  }
  let updatedRows = 0;
  let mergedRows = 0;
  try {
    await prisma.$transaction(async (tx) => {
      await lockWritableDeck(tx, deckId, policy.deck!.ownerUserId);
    const deckCard = await tx.deckCard.findFirst({
      where: { id: deckCardId, deckId },
    });
    if (!deckCard) throw new Error("Deck card not found.");
    if (deckCard.cardId === cardId) return;
    const proposed = await tx.card.findUnique({ where: { id: cardId } });
    if (!proposed) throw new Error("Selected printing was not found.");
    const duplicate = await tx.deckCard.findFirst({
      where: {
        deckId,
        cardId: proposed.id,
        section: deckCard.section,
        id: { not: deckCard.id },
      },
    });
    if (duplicate) {
      await tx.deckCard.update({
        where: { id: duplicate.id },
        data: {
          quantity: duplicate.quantity + deckCard.quantity,
          notes: duplicate.notes || deckCard.notes,
          isCommander: duplicate.isCommander || deckCard.isCommander,
        },
      });
      await tx.deckCard.delete({ where: { id: deckCard.id } });
      mergedRows += 1;
    } else {
      await tx.deckCard.update({
        where: { id: deckCard.id },
        data: {
          cardId: proposed.id,
          scryfallId: proposed.scryfallId,
          oracleId: proposed.oracleId,
          cardName: proposed.name,
        },
      });
      updatedRows += 1;
    }
  });
  } catch (error) {
    if (error instanceof DeckTradeWriteError) return Response.json({ error: error.message }, { status: 409 });
    throw error;
  }
  revalidatePath(`/decks/${deckId}`);
  revalidatePath("/decks");
  return Response.json({ updatedRows, mergedRows });
}
