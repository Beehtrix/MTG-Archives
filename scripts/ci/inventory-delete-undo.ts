import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { deleteInventoryStack } from "../../lib/inventory-delete";
import { bulkDeleteInventoryItems } from "../../lib/inventory-locations";
import { latestDeletedLot, prepareDeletedLotsUndo, restoreDeletedLot } from "../../lib/inventory-delete-undo";

assert.ok(["/inventory_delete_fixture", "/inventory_delete_undo_fixture"].includes(new URL(process.env.DATABASE_URL!).pathname));
const db = new PrismaClient(), owner = randomUUID(), other = randomUUID(), cardId = randomUUID();
const loc = randomUUID(), itemId = randomUUID(), tradeId = randomUUID(), batchId = randomUUID();
const lot = () => db.inventoryItem.findUnique({ where: { id: itemId } });
const remove = (actor = owner) => db.$transaction(tx => deleteInventoryStack(tx, { id: actor, playerId: actor }, actor === other, itemId, "test reason", { offerUndo: true }));
const undo = (token: string, actor = owner, allowed: string | null = owner) => db.$transaction(tx => restoreDeletedLot(tx, actor, allowed, token));
const latest = async () => (await latestDeletedLot(db, owner, owner)).token;

async function run() {
  for (const id of [owner, other]) {
    await db.player.create({ data: { id, name: id, displayName: id } });
    await db.user.create({ data: { id, displayName: id, username: id, playerId: id, passwordHash: "fixture", role: id === other ? "ADMIN" : "PLAYER" } });
  }
  await db.card.create({ data: { id: cardId, name: "Undo fixture", scryfallId: randomUUID(), typeLine: "Land", setCode: "tst", collectorNumber: "1", rarity: "common" } });
  await db.inventoryLocation.create({ data: { id: loc, name: "Test box", normalizedName: "test box", ownerPlayerId: owner } });
  const before = await db.inventoryItem.create({ data: { id: itemId, currentOwnerId: owner, originalOpenerId: other, cardId, condition: "NM", language: "FR",
    quantity: 3, sourceType: "MANUAL", locationId: loc, locationSection: "Upper", notes: "Exact physical lot", foil: true, foilStatus: "FOIL" } });
  const audit = await db.inventoryAuditLog.create({ data: { inventoryItemId: itemId, changedByUserId: owner, beforeJson: {}, afterJson: {}, changeType: "fixture" } });
  const wish = await db.tradeWishlistItem.create({ data: { ownerUserId: other, targetOwnerPlayerId: owner, targetInventoryItemId: itemId, cardId, quantity: 2 } });
  await db.importBatch.create({ data: { id: batchId, importType: "fixture", filename: "fixture.csv", status: "COMPLETE", selectedPlayerId: owner, selectedOriginalOpenerId: other } });
  const imported = await db.importBatchItem.create({ data: { importBatchId: batchId, rowNumber: 1, rawRowJson: {}, parsedRowJson: {}, status: "IMPORTED", inventoryItemId: itemId } });
  const originalTrade = await db.trade.create({ data: { id: tradeId, proposerPlayerId: owner, receiverPlayerId: other, offeredInventoryItemId: itemId, status: "CANCELLED" } });
  const line = await db.tradeLine.create({ data: { tradeId, side: "PROPOSER", inventoryItemId: itemId, quantity: 1, snapshotJson: { itemId } } });

  await remove();
  const token = await latest();
  assert.equal(await lot(), null);
  assert.equal((await db.tradeWishlistItem.findUniqueOrThrow({ where: { id: wish.id } })).targetInventoryItemId, null);
  await assert.rejects(undo(token, other, null), /no longer available/);
  assert.equal(await latestDeletedLot(db, owner, other), undefined);
  await db.trade.update({ where: { id: tradeId }, data: { status: "PROPOSED" } });
  await assert.rejects(undo(token), /active/);
  assert.equal(await lot(), null);
  const trade = await db.trade.findUniqueOrThrow({ where: { id: tradeId } });
  assert.equal(trade.offeredInventoryItemId, null);
  // Roll back a changed historical link, including earlier audit and import updates.
  await db.trade.update({ where: { id: tradeId }, data: { status: "CANCELLED" } });
  await assert.rejects(undo(token), /linked to this lot changed/);
  assert.equal(await lot(), null);
  assert.equal((await db.inventoryAuditLog.findUniqueOrThrow({ where: { id: audit.id } })).inventoryItemId, null);
  await db.trade.update({ where: { id: tradeId }, data: { updatedAt: originalTrade.updatedAt } });

  const replay = await Promise.allSettled([undo(token), undo(token)]);
  assert.equal(replay.filter(result => result.status === "fulfilled").length, 1, JSON.stringify(replay));
  assert.deepEqual(await lot(), before);
  assert.deepEqual(await db.importBatchItem.findUnique({ where: { id: imported.id } }), imported);
  assert.deepEqual(await db.inventoryAuditLog.findUnique({ where: { id: audit.id } }), audit);
  assert.deepEqual(await db.tradeLine.findUnique({ where: { id: line.id } }), line);
  assert.deepEqual(await db.tradeWishlistItem.findUnique({ where: { id: wish.id } }), wish);
  assert.equal((await db.trade.findUniqueOrThrow({ where: { id: tradeId } })).offeredInventoryItemId, itemId);
  assert.equal(await db.inventoryAuditLog.count({ where: { inventoryItemId: itemId, changeType: "inventory_delete_undone" } }), 1);
  const selectedStack = { actorUserId: owner, allowedOwnerId: owner, itemIds: [itemId],
    scope: "selected" as const, reason: "Delete selected card", prepareRemovalUndo: prepareDeletedLotsUndo };
  await assert.rejects(bulkDeleteInventoryItems(db, { ...selectedStack, allowedOwnerId: other }));
  assert.deepEqual(await lot(), before);
  const shortcut = await bulkDeleteInventoryItems(db, { ...selectedStack, sourceLocationId: loc });
  assert.equal(shortcut.undoAvailable, true);
  assert.equal(await lot(), null);
  await undo(await latest());
  assert.deepEqual(await lot(), before);
  assert.deepEqual(await db.tradeLine.findUnique({ where: { id: line.id } }), line);
  assert.equal(await db.inventoryAuditLog.count({ where: {
    changeType: "bulk_inventory_delete_selected", inventoryItemId: itemId,
  } }), 1);
  const secondLot = await db.inventoryItem.create({ data: {
    id: randomUUID(), currentOwnerId: owner, cardId, condition: "LP", locationId: loc, locationSection: "Lower", quantity: 4,
  } });
  await db.inventoryLocation.update({ where: { id: loc }, data: { storageLayout: { capacity: 8, sections: [] } } });
  const sharedTrade = await db.trade.update({ where: { id: tradeId }, data: { requestedInventoryItemId: secondLot.id } });
  for (const scope of ["selected", "matching", "location"] as const) {
    await bulkDeleteInventoryItems(db, { actorUserId: owner, allowedOwnerId: owner, scope,
      sourceLocationId: scope === "location" ? loc : undefined,
      itemIds: scope === "selected" ? [itemId, secondLot.id] : undefined,
      where: scope === "selected" ? undefined : { locationId: loc },
      prepareRemovalUndo: prepareDeletedLotsUndo });
    const receipt = await latestDeletedLot(db, owner, owner);
    assert.equal(receipt.stackCount, 2);
    assert.equal(receipt.quantity, 7);
    assert.equal(await db.inventoryItem.count({ where: { locationId: loc } }), 0);
    const detached = await db.trade.findUniqueOrThrow({ where: { id: tradeId } });
    assert.equal(detached.offeredInventoryItemId, null);
    assert.equal(detached.requestedInventoryItemId, null);
    // Each individual lot fits in six available spaces, but the seven copies together do not.
    await assert.rejects(db.$transaction(async tx => {
      await tx.acquisitionSession.create({ data: { createdByUserId: owner, ownerPlayerId: owner, locationId: loc,
        section: "Other", scannerReserved: 2, requestKey: randomUUID(), requestPayload: "fixture", placement: {}, policy: {} } });
      await restoreDeletedLot(tx, owner, owner, receipt.token);
    }), /original storage is full/);
    assert.equal(await db.inventoryItem.count({ where: { locationId: loc } }), 0);
    await undo(receipt.token);
    assert.deepEqual(await lot(), before);
    assert.deepEqual(await db.inventoryItem.findUniqueOrThrow({ where: { id: secondLot.id } }), secondLot);
    assert.deepEqual(await db.trade.findUniqueOrThrow({ where: { id: tradeId } }), sharedTrade);
    await assert.rejects(undo(receipt.token), /no longer available/);
  }
  const peerLot = await db.inventoryItem.create({ data: { currentOwnerId: other, cardId, condition: "NM", quantity: 1 } });
  await bulkDeleteInventoryItems(db, { actorUserId: other, itemIds: [itemId, peerLot.id], prepareRemovalUndo: prepareDeletedLotsUndo });
  const adminReceipt = await latestDeletedLot(db, other, null);
  assert.equal(await latestDeletedLot(db, other, other), undefined);
  await assert.rejects(undo(adminReceipt.token, other, other), /no longer available/);
  await undo(adminReceipt.token, other, null);
  assert.deepEqual(await db.inventoryItem.findUniqueOrThrow({ where: { id: peerLot.id } }), peerLot);
  console.log("PASS bulk selected, matching and location deletion restore exact lots, both distinct trade slots, current authority and replay guards");
  await remove(other);
  const elevated = (await latestDeletedLot(db, other, null)).token;
  await assert.rejects(undo(elevated, other, other), /no longer available/);
  await undo(elevated, other, null);
  await remove();
  const expiring = await latest();
  await db.inventoryLocation.update({ where: { id: loc }, data: { active: false } });
  await assert.rejects(undo(expiring), /storage or deck changed/);
  await db.$executeRaw`UPDATE "InventoryDeleteUndo" SET "expiresAt"=clock_timestamp() WHERE "actorId"=${owner}`;
  await assert.rejects(undo(expiring), /no longer available/);
  assert.equal(await lot(), null);
  console.log("Inventory deletion undo passed lot and reference conservation, conflicts, owner/admin access, audit, expiry and concurrent replay.");
}

async function main() {
  try { await run(); } finally {
    try {
      await db.trade.deleteMany({ where: { id: tradeId } });
      await db.tradeWishlistItem.deleteMany({ where: { ownerUserId: other, cardId } });
      await db.importBatchItem.deleteMany({ where: { importBatchId: batchId } });
      await db.importBatch.deleteMany({ where: { id: batchId } });
      await db.inventoryAuditLog.deleteMany({ where: { changedByUserId: { in: [owner, other] } } });
      await db.inventoryItem.deleteMany({ where: { cardId } });
      await db.inventoryLocation.deleteMany({ where: { id: loc } });
      await db.card.deleteMany({ where: { id: cardId } });
      await db.user.deleteMany({ where: { id: { in: [owner, other] } } });
      await db.player.deleteMany({ where: { id: { in: [owner, other] } } });
    } finally { await db.$disconnect(); }
  }
}
main().catch(error => { console.error(error); process.exitCode=1; });
