"use server";

import { changeWishlistSelection, WishlistSelectionError } from "@/lib/wishlist-bulk";
import { lockWritableDeck } from "@/lib/deck-write-fence";
import { revalidatePath } from "next/cache";
import { getAccessScope, requireLogin } from "@/lib/auth";
import { addManualWish, positiveQuantity } from "@/lib/manual-wishlist";
import { canManageDeck } from "@/lib/decks";
import { compareCheapestPlayableCards } from "@/lib/deck-search";
import {
  buildDeckOptimizationPreview,
  type DeckOptimizationMode,
} from "@/lib/deck-optimization";
import { prisma } from "@/lib/prisma";

function formString(fd: FormData, name: string) {
  return String(fd.get(name) || "").trim();
}

export async function addManualWishlistItem(fd: FormData) {
  const user = await requireLogin();
  if (!await addManualWish(user.id, fd))
    throw new Error("Select a specific card printing before adding it to your wishlist.");
  revalidatePath("/wishlist");
}

export async function updateManualWishlistItem(fd: FormData) {
  const user = await requireLogin();
  const id = formString(fd, "wishlistItemId");
  const quantity = positiveQuantity(fd.get("quantity"));
  await prisma.wishlistItem.updateMany({
    where: { id, ownerUserId: user.id },
    data: {
      quantity,
      priority: formString(fd, "priority") || null,
      notes: formString(fd, "notes") || null,
      desiredFinish: formString(fd, "desiredFinish") || null,
      desiredCondition: formString(fd, "desiredCondition") || null,
      desiredLanguage: formString(fd, "desiredLanguage") || null,
    },
  });
  console.info("wishlist_item_updated", {
    ownerUserId: user.id,
    wishlistItemId: id,
    quantity,
  });
  revalidatePath("/wishlist");
}

export async function removeManualWishlistItem(_previous: string, fd: FormData) {
  const user = await requireLogin();
  const id = formString(fd, "wishlistItemId");
  try {
    await changeWishlistSelection(prisma, user.id, [{ id, revision: formString(fd, "revision") }], { action: "remove" });
  } catch (error) {
    if (error instanceof WishlistSelectionError) return error.message;
    throw error;
  }
  console.info("wishlist_item_removed", {
    ownerUserId: user.id,
    wishlistItemId: id,
  });
  revalidatePath("/wishlist");
  return "";
}

async function applyDeckCardPrintingChange(input: {
  expectedOwnerUserId: string;
  deckId: string;
  deckCardId: string;
  proposedCardId: string;
}) {
  await prisma.$transaction(async (tx) => {
    await lockWritableDeck(tx, input.deckId, input.expectedOwnerUserId);
    // Recheck after locking: a stale Wishlist request must never edit a League deck.
    if (await tx.commanderLeagueDeck.findUnique({
      where: { archiveDeckId: input.deckId }, select: { id: true },
    })) {
      throw new Error("League decks are not part of the standard Wishlist.");
    }
    const deckCard = await tx.deckCard.findFirst({
      where: { id: input.deckCardId, deckId: input.deckId },
    });
    if (!deckCard) throw new Error("Deck card not found.");
    const proposed = await tx.card.findUnique({
      where: { id: input.proposedCardId },
    });
    if (!proposed) throw new Error("Selected printing was not found.");
    const duplicate = await tx.deckCard.findFirst({
      where: {
        deckId: input.deckId,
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
    }
  });
}

async function requireOwnedWishlistItem(wishlistItemId: string) {
  const user = await requireLogin();
  const item = await prisma.wishlistItem.findFirst({
    where: { id: wishlistItemId, ownerUserId: user.id },
    include: { card: true },
  });
  if (!item) throw new Error("Wishlist item not found.");
  return { user, item };
}

async function replaceManualWishlistCard(input: {
  ownerUserId: string;
  wishlistItemId: string;
  proposedCardId: string;
}) {
  const item = await prisma.wishlistItem.findFirst({
    where: { id: input.wishlistItemId, ownerUserId: input.ownerUserId },
  });
  if (!item) throw new Error("Wishlist item not found.");
  if (item.cardId === input.proposedCardId) return;
  const duplicate = await prisma.wishlistItem.findUnique({
    where: {
      ownerUserId_cardId: {
        ownerUserId: input.ownerUserId,
        cardId: input.proposedCardId,
      },
    },
  });
  if (duplicate) {
    await prisma.wishlistItem.update({
      where: { id: duplicate.id },
      data: {
        quantity: duplicate.quantity + item.quantity,
        priority: duplicate.priority || item.priority,
        notes: duplicate.notes || item.notes,
        desiredFinish: duplicate.desiredFinish || item.desiredFinish,
        desiredCondition: duplicate.desiredCondition || item.desiredCondition,
        desiredLanguage: duplicate.desiredLanguage || item.desiredLanguage,
      },
    });
    await prisma.wishlistItem.delete({ where: { id: item.id } });
  } else {
    await prisma.wishlistItem.update({
      where: { id: item.id },
      data: { cardId: input.proposedCardId },
    });
  }
}

async function switchDeckCardFromWishlist(
  fd: FormData,
  mode: DeckOptimizationMode,
) {
  const user = await requireLogin();
  const scope = await getAccessScope(user);
  const deckId = formString(fd, "deckId");
  const deckCardId = formString(fd, "deckCardId");
  const deck = await prisma.deck.findUnique({
    where: { id: deckId },
    include: { commanderLeagueDeck: { select: { id: true } } },
  });
  if (!deck || !canManageDeck(user, deck, scope?.mode === "admin")) {
    throw new Error("You can only edit your own decks.");
  }
  if (deck.commanderLeagueDeck) {
    throw new Error("League decks are not part of the standard Wishlist.");
  }
  if (!user.playerId)
    throw new Error("Your account is not linked to an inventory owner.");
  const preview = await buildDeckOptimizationPreview({
    deckId,
    ownerPlayerId: user.playerId,
    mode,
    rowIds: [deckCardId],
  });
  const change = preview.rows.find(
    (row) =>
      row.deckCardId === deckCardId && row.willChange && row.proposed?.cardId,
  );
  if (!change?.proposed?.cardId)
    throw new Error(
      "No eligible printing change was found for this deck card.",
    );

  await applyDeckCardPrintingChange({
    expectedOwnerUserId: deck.ownerUserId,
    deckId,
    deckCardId,
    proposedCardId: change.proposed.cardId,
  });
  console.info("wishlist_deck_card_printing_switched", {
    deckId,
    deckCardId,
    mode,
    changedByUserId: user.id,
  });
  revalidatePath("/wishlist");
  revalidatePath(`/decks/${deckId}`);
}

export async function switchWishlistDeckCardToOwnedPrinting(fd: FormData) {
  await switchDeckCardFromWishlist(fd, "owned");
}

export async function switchWishlistDeckCardToCheapestPrinting(fd: FormData) {
  await switchDeckCardFromWishlist(fd, "cheapest");
}

export async function changeWishlistDeckCardPrinting(fd: FormData) {
  const user = await requireLogin();
  const scope = await getAccessScope(user);
  const deckId = formString(fd, "deckId");
  const deckCardId = formString(fd, "deckCardId");
  const cardId = formString(fd, "cardId");
  if (!cardId) throw new Error("Select a specific printing.");
  const deck = await prisma.deck.findUnique({
    where: { id: deckId },
    include: { commanderLeagueDeck: { select: { id: true } } },
  });
  if (!deck || !canManageDeck(user, deck, scope?.mode === "admin")) {
    throw new Error("You can only edit your own decks.");
  }
  if (deck.commanderLeagueDeck) {
    throw new Error("League decks are not part of the standard Wishlist.");
  }
  await applyDeckCardPrintingChange({
    expectedOwnerUserId: deck.ownerUserId,
    deckId,
    deckCardId,
    proposedCardId: cardId,
  });
  console.info("wishlist_deck_card_printing_changed", {
    deckId,
    deckCardId,
    cardId,
    changedByUserId: user.id,
  });
  revalidatePath("/wishlist");
  revalidatePath(`/decks/${deckId}`);
}

export async function changeManualWishlistPrinting(fd: FormData) {
  const wishlistItemId = formString(fd, "wishlistItemId");
  const cardId = formString(fd, "cardId");
  if (!cardId) throw new Error("Select a specific printing.");
  const { user } = await requireOwnedWishlistItem(wishlistItemId);
  await replaceManualWishlistCard({
    ownerUserId: user.id,
    wishlistItemId,
    proposedCardId: cardId,
  });
  console.info("wishlist_manual_printing_changed", {
    ownerUserId: user.id,
    wishlistItemId,
    cardId,
  });
  revalidatePath("/wishlist");
}

export async function switchManualWishlistToOwnedPrinting(fd: FormData) {
  const wishlistItemId = formString(fd, "wishlistItemId");
  const { user, item } = await requireOwnedWishlistItem(wishlistItemId);
  if (!user.playerId)
    throw new Error("Your account is not linked to an inventory owner.");
  const owned = await prisma.inventoryItem.findMany({
    where: {
      currentOwnerId: user.playerId,
      quantity: { gt: 0 },
      card: item.card.oracleId
        ? { oracleId: item.card.oracleId }
        : { name: item.card.name },
    },
    include: { card: true },
    orderBy: { quantity: "desc" },
  });
  const proposed = owned[0]?.card;
  if (!proposed) throw new Error("No owned printing found.");
  await replaceManualWishlistCard({
    ownerUserId: user.id,
    wishlistItemId,
    proposedCardId: proposed.id,
  });
  console.info("wishlist_manual_owned_printing_switched", {
    ownerUserId: user.id,
    wishlistItemId,
    cardId: proposed.id,
  });
  revalidatePath("/wishlist");
}

export async function switchManualWishlistToCheapestPrinting(fd: FormData) {
  const wishlistItemId = formString(fd, "wishlistItemId");
  const { user, item } = await requireOwnedWishlistItem(wishlistItemId);
  const candidates = await prisma.card.findMany({
    where: item.card.oracleId
      ? { oracleId: item.card.oracleId }
      : { name: item.card.name },
  });
  const proposed = candidates.sort(compareCheapestPlayableCards)[0];
  if (!proposed) throw new Error("No suitable printing found.");
  await replaceManualWishlistCard({
    ownerUserId: user.id,
    wishlistItemId,
    proposedCardId: proposed.id,
  });
  console.info("wishlist_manual_cheapest_printing_switched", {
    ownerUserId: user.id,
    wishlistItemId,
    cardId: proposed.id,
  });
  revalidatePath("/wishlist");
}
