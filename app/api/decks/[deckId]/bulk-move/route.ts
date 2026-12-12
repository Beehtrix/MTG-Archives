import { browserWriteError } from "@/lib/browser-request";
import { selectedDeckStock } from "@/lib/deck-committed-printings";
import { lockWritableDeck, DeckTradeWriteError } from "@/lib/deck-write-fence";
import { DeckSection } from "@prisma/client";
import { NextRequest } from "next/server";
import { revalidatePath } from "next/cache";
import { getAccessScope, requireLogin } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getDeckManagementPolicy } from "@/lib/deck-management-policy";
import {
  returnCommittedInventoryFromDeckTx,
} from "@/lib/deck-inventory";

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
  if (policy.locked) {
    return Response.json(
      { error: "This League deck is locked." },
      { status: 409 },
    );
  }
  const body = await request.json().catch(() => ({}));
  const rowIds = Array.isArray(body.rowIds)
    ? body.rowIds.filter((id: unknown): id is string => typeof id === "string")
    : [];
  const section = Object.values(DeckSection).includes(body.section)
    ? (body.section as DeckSection)
    : null;
  if (!rowIds.length || !section) {
    return Response.json(
      { error: "Select deck entries and a destination section." },
      { status: 400 },
    );
  }
  const maybeboardCommittedMode =
    typeof body.maybeboardCommittedMode === "string"
      ? body.maybeboardCommittedMode
      : "";
  const destinationLocationId =
    typeof body.destinationLocationId === "string"
      ? body.destinationLocationId
      : "";
  let movedRows = 0;
  let mergedRows = 0;
  try {
    await prisma.$transaction(async (tx) => {
      await lockWritableDeck(tx, deckId, policy.deck!.ownerUserId);
      const deckCards = await tx.deckCard.findMany({
        where: { deckId, id: { in: rowIds } },
        orderBy: { cardName: "asc" },
      });
      const quantity: number | undefined = body.quantity;
      if (deckCards.length !== new Set(rowIds).size) throw new Error("The selected deck entries changed. Refresh the deck.");
      if (quantity !== undefined && (deckCards.length !== 1 || !Number.isSafeInteger(quantity) ||
          quantity < 1 || quantity > deckCards[0].quantity || body.expectedQuantity !== deckCards[0].quantity ||
          body.expectedSection !== deckCards[0].section || deckCards[0].section === section))
        throw new Error("The deck section or quantity changed. Refresh the deck before moving copies.");
      const ownerPlayerId = deck.ownerUser.playerId;
      if (section === DeckSection.MAYBEBOARD && ownerPlayerId) {
        const { quantities } = await selectedDeckStock(tx, deckId, ownerPlayerId, deckCards.filter(row => row.section !== section).map(row => row.id));
        if (quantities.size) {
          if (maybeboardCommittedMode === "return") {
            await returnCommittedInventoryFromDeckTx(tx, {
              actorUserId: user.id,
              ownerPlayerId,
              deckId,
              deckName: deck.name,
              destinationLocationId,
              destinationLocationSection: body.destinationLocationSection,
              mode: "returned_from_deck_for_maybeboard",
              quantities,
              maxQuantity: quantity,
            });
          } else if (maybeboardCommittedMode !== "keep") {
            throw new Error(
              "Return committed copies to inventory or explicitly keep them committed before moving selected rows to Maybeboard.",
            );
          }
        }
      }
      for (const deckCard of deckCards) {
        if (deckCard.section === section) continue;
        const duplicate = deckCard.cardId
          ? await tx.deckCard.findFirst({
              where: {
                deckId,
                cardId: deckCard.cardId,
                section,
                id: { not: deckCard.id },
              },
            })
          : null;
        const count = quantity ?? deckCard.quantity;
        const partial = count < deckCard.quantity;
        if (partial) await tx.deckCard.update({ where: { id: deckCard.id }, data: { quantity: { decrement: count } } });
        if (duplicate) {
          await tx.deckCard.update({
            where: { id: duplicate.id },
            data: { quantity: { increment: count }, notes: duplicate.notes || deckCard.notes,
              isCommander: section === DeckSection.COMMANDER },
          });
          if (!partial) await tx.deckCard.delete({ where: { id: deckCard.id } });
          mergedRows++;
        } else if (partial) {
          const { cardId, oracleId, scryfallId, cardName, notes } = deckCard;
          await tx.deckCard.create({ data: { deckId, cardId, oracleId, scryfallId, cardName, notes,
            section, quantity: count, isCommander: section === DeckSection.COMMANDER } });
          movedRows++;
        } else {
          await tx.deckCard.update({ where: { id: deckCard.id }, data: { section, isCommander: section === DeckSection.COMMANDER } });
          movedRows++;
        }
      }
    });
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Bulk move failed." },
      { status: error instanceof DeckTradeWriteError ? 409 : 400 },
    );
  }
  revalidatePath(`/decks/${deckId}`);
  revalidatePath("/decks");
  revalidatePath("/inventory");
  revalidatePath("/locations");
  return Response.json({ movedRows, mergedRows });
}
