import { browserWriteError } from "@/lib/browser-request";
import { lockWritableDeck, DeckTradeWriteError } from "@/lib/deck-write-fence";
import { NextRequest } from "next/server";
import { getAccessScope, requireLogin } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getDeckManagementPolicy } from "@/lib/deck-management-policy";
import { revalidatePath } from "next/cache";
import { requireLeaguePrinting } from "@/lib/commander-league-inventory";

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
  const changes = Array.isArray(body.changes)
    ? body.changes.filter(
        (change: any) =>
          change?.include !== false &&
          typeof change?.deckCardId === "string" &&
          typeof change?.proposedCardId === "string" &&
          change.deckCardId !== "" &&
          change.proposedCardId !== "",
      )
    : [];
  if (changes.length === 0)
    return Response.json({ updatedRows: 0, mergedRows: 0 });
  if (policy.deck.commanderLeagueDeck) {
    try {
      await Promise.all(
        changes.map((change: { proposedCardId: string }) =>
          requireLeaguePrinting(
            policy.deck!.commanderLeagueDeck!.leagueId,
            change.proposedCardId,
          ),
        ),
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
    for (const change of changes) {
      const deckCard = await tx.deckCard.findFirst({
        where: { id: change.deckCardId, deckId },
        include: { card: true },
      });
      if (!deckCard || deckCard.cardId === change.proposedCardId) continue;
      const proposed = await tx.card.findUnique({
        where: { id: change.proposedCardId },
      });
      if (!proposed) continue;
      const existing = await tx.deckCard.findFirst({
        where: {
          deckId,
          cardId: proposed.id,
          section: deckCard.section,
          id: { not: deckCard.id },
        },
      });
      if (existing) {
        await tx.deckCard.update({
          where: { id: existing.id },
          data: {
            quantity: existing.quantity + deckCard.quantity,
            notes: existing.notes || deckCard.notes,
            isCommander: existing.isCommander || deckCard.isCommander,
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
