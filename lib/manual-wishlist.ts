import { prisma } from "./prisma";
import { findOrImportCard } from "./card-import";

function formString(fd: FormData, name: string) {
  return String(fd.get(name) || "").trim();
}

export function positiveQuantity(value: FormDataEntryValue | null) {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? Math.min(parsed, 999) : 1;
}

export async function addManualWish(ownerUserId: string, fd: FormData) {
  const cardId = formString(fd, "cardId");
  const scryfallId = formString(fd, "scryfallId");
  const cardName = formString(fd, "cardName");
  let card = cardId
    ? await prisma.card.findUnique({ where: { id: cardId } })
    : null;
  if (!card && scryfallId) {
    const match = await findOrImportCard({
      scryfallId,
      name: cardName || scryfallId,
    });
    card = match.card;
  }
  if (!card) return false;
  const quantity = positiveQuantity(fd.get("quantity"));
  const priority = formString(fd, "priority") || null;
  const notes = formString(fd, "notes") || null;
  const desiredFinish = formString(fd, "desiredFinish") || null;
  const desiredCondition = formString(fd, "desiredCondition") || null;
  const desiredLanguage = formString(fd, "desiredLanguage") || null;
  await prisma.wishlistItem.upsert({
    where: { ownerUserId_cardId: { ownerUserId, cardId: card.id } },
    create: {
      ownerUserId,
      cardId: card.id,
      quantity,
      priority,
      notes,
      desiredFinish,
      desiredCondition,
      desiredLanguage,
    },
    update: {
      quantity: { increment: quantity },
      priority,
      notes,
      desiredFinish,
      desiredCondition,
      desiredLanguage,
    },
  });
  console.info("wishlist_item_added", {
    ownerUserId,
    cardId: card.id,
    quantity,
  });
  return true;
}
