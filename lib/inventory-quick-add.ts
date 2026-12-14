import { createHash } from "node:crypto";
import { FoilStatus, InventoryLocationKind, Prisma, PrismaClient } from "@prisma/client";
import { inventoryAuditAction, recordInventoryAudit } from "./inventory-audit";
import { addInventoryCardToLocation } from "./inventory-manual";
import { bulkReservations } from "./inventory-reservations";

type Db = Pick<PrismaClient, "$transaction">;
export type ManualAddActor = { id: string; playerId: string };
export type ManualAddRequest = {
  requestId: string;
  cardId: string;
  locationId: string;
  locationSection?: string | null;
  quantity: number;
  foilStatus?: FoilStatus | string | null;
  condition?: string | null;
  language?: string | null;
  notes?: string | null;
  reason?: string;
};

export class ManualAddUndoRefused extends Error {}

function receiptHash(userId: string, requestId: string) {
  return createHash("sha256").update(userId + ":" + requestId).digest("hex");
}

/** Each browser request id maps to one audit row, so a retried add is saved once. */
export function manualAddReceiptId(userId: string, requestId: string) {
  return "manual-" + receiptHash(userId, requestId);
}

export function manualAddUndoId(userId: string, requestId: string) {
  return "manual-undo-" + receiptHash(userId, requestId);
}

async function lockReceipt(tx: Prisma.TransactionClient, receiptId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${receiptId}, 0))`;
}

export async function recordManualAdd(db: Db, actor: ManualAddActor, input: ManualAddRequest) {
  const receiptId = manualAddReceiptId(actor.id, input.requestId);
  return db.$transaction(async (tx) => {
    await lockReceipt(tx, receiptId);
    const previous = await tx.inventoryAuditLog.findUnique({
      where: { id: receiptId }, select: { inventoryItemId: true, afterJson: true },
    });
    if (previous) {
      const after = (previous.afterJson ?? {}) as Record<string, unknown>;
      return {
        itemId: previous.inventoryItemId, replay: true,
        afterQuantity: typeof after.afterQuantity === "number" ? after.afterQuantity : null,
      };
    }
    const added = await addInventoryCardToLocation(tx, {
      auditId: receiptId,
      ownerPlayerId: actor.playerId,
      cardId: input.cardId,
      locationId: input.locationId,
      locationSection: input.locationSection,
      quantity: input.quantity,
      foilStatus: input.foilStatus || FoilStatus.NONFOIL,
      condition: input.condition || "NM",
      language: input.language || "EN",
      notes: input.notes || null,
      actingUserId: actor.id,
      reason: input.reason ?? "Manual single-card inventory add.",
    });
    return { itemId: added.inventory.id, replay: false, afterQuantity: added.inventory.quantity };
  });
}

/**
 * Take back exactly the copies one manual add put in. The add may have merged
 * into an older stack, so only the audited quantity is removed, and only while
 * those copies are still unreserved in the same owner, location and section.
 */
export async function undoManualAdd(db: Db, actor: ManualAddActor, requestId: string) {
  const receiptId = manualAddReceiptId(actor.id, requestId);
  const undoId = manualAddUndoId(actor.id, requestId);
  return db.$transaction(async (tx) => {
    await lockReceipt(tx, receiptId);
    if (await tx.inventoryAuditLog.findUnique({ where: { id: undoId }, select: { id: true } }))
      return { replay: true, remaining: null as number | null };
    const receipt = await tx.inventoryAuditLog.findUnique({ where: { id: receiptId } });
    if (!receipt || receipt.changedByUserId !== actor.id || receipt.changeType !== inventoryAuditAction.inventoryAdded)
      throw new ManualAddUndoRefused("This addition was not found, so there is nothing to undo.");
    const facts = (receipt.afterJson ?? {}) as Record<string, unknown>;
    const quantity = Number(facts.quantityAdded);
    if (!receipt.inventoryItemId || !Number.isSafeInteger(quantity) || quantity < 1)
      throw new ManualAddUndoRefused("These copies are no longer in Inventory, so the addition cannot be undone here.");
    await tx.$queryRaw`SELECT id FROM "InventoryItem" WHERE id = ${receipt.inventoryItemId} FOR UPDATE`;
    const item = await tx.inventoryItem.findUnique({
      where: { id: receipt.inventoryItemId }, include: { location: true },
    });
    if (!item || item.currentOwnerId !== actor.playerId)
      throw new ManualAddUndoRefused("These copies are no longer in your Inventory, so the addition cannot be undone here.");
    if (item.locationId !== facts.locationId || (item.locationSection ?? null) !== (facts.locationSection ?? null) ||
      item.location?.kind === InventoryLocationKind.DECK)
      throw new ManualAddUndoRefused("These copies were moved after they were added. Change them from Inventory instead.");
    const reserved = (await bulkReservations(tx, [item.id])).get(item.id) ?? 0;
    if (item.quantity - reserved < quantity)
      throw new ManualAddUndoRefused(reserved
        ? "Some of these copies are reserved in an active trade, so the addition cannot be undone."
        : "This stack now holds fewer copies than were added. Change it from Inventory instead.");
    const remaining = item.quantity - quantity;
    const { location: _location, ...before } = item;
    await recordInventoryAudit({
      tx, auditId: undoId, action: inventoryAuditAction.quantityAdjusted, actingUserId: actor.id,
      inventoryItemId: item.id,
      before: JSON.parse(JSON.stringify(before)),
      after: remaining ? JSON.parse(JSON.stringify({ ...before, quantity: remaining })) : { ...JSON.parse(JSON.stringify(before)), deleted: true },
      metadata: { undoOfAuditId: receiptId, quantityRemoved: quantity, beforeQuantity: item.quantity, afterQuantity: remaining },
      reason: `Undid a manual add of ${quantity}.`,
    });
    if (remaining) await tx.inventoryItem.update({ where: { id: item.id }, data: { quantity: remaining } });
    else await tx.inventoryItem.delete({ where: { id: item.id } });
    return { replay: false, remaining };
  });
}
