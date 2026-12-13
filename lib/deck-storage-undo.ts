import { Prisma } from "@prisma/client";
import { captureInventoryLinks, restoreInventoryLinks, type DetachedLinks } from "./inventory-delete-links";
import { checkDetachedTrades } from "./inventory-delete-undo";
import { bulkReservations } from "./inventory-reservations";
import { restoreRemovedLocation, type RemovedLocation } from "./unused-location-undo";

type Tx = Prisma.TransactionClient;
type Lot = { id: string; currentOwnerId: string; quantity: number; locationId: string; updatedAt: string };
type Stock = { before: Lot; stamp: string | null };
type MergedSource = { id: string; links: DetachedLinks };
type DeckLocation = RemovedLocation["location"] & { deckId: string | null };
export type DeckStorageReceipt = RemovedLocation & {
  ownerPlayerId: string | null;
  destinationId: string | null;
  stock: Stock[];
  merges: MergedSource[];
};

export class DeckStorageConflict extends Error {}
const changed = "The returned inventory or its storage changed after the deck was deleted.";

export async function prepareDeckStorage(tx: Tx, deckId: string, ownerPlayerId: string | null, destinationId: string) {
  const rows = await tx.$queryRaw<{ location: DeckLocation }[]>`
    SELECT to_jsonb(l) AS location FROM "InventoryLocation" l
    WHERE l."deckId" = ${deckId} OR l.id = ${destinationId} ORDER BY l.id FOR UPDATE`;
  const location = rows.find(row => row.location.deckId === deckId)?.location;
  if (!location) return null;
  if (ownerPlayerId && location.ownerPlayerId !== ownerPlayerId) throw new DeckStorageConflict(changed);
  const locationId = location.id;
  await tx.$queryRaw`SELECT count(*) FROM (
    SELECT i.id FROM "InventoryItem" i WHERE i.quantity > 0 AND (i."locationId"=${locationId} OR
      (i."locationId"=${destinationId} AND i."currentOwnerId"=${ownerPlayerId} AND i."cardId" IN
        (SELECT "cardId" FROM "InventoryItem" WHERE "locationId"=${locationId} AND quantity > 0)))
    ORDER BY i.id FOR UPDATE) affected`;
  const originals = new Map<string, Lot>();
  const merges: MergedSource[] = [];
  async function beforeReturn(sourceId: string, quantity: number, targetId?: string) {
    const ids = targetId ? [sourceId, targetId] : [sourceId];
    const lots = await tx.$queryRaw<{ lot: Lot }[]>`SELECT to_jsonb(i) AS lot FROM "InventoryItem" i
      WHERE id = ANY(${ids}::text[]) ORDER BY id FOR UPDATE`;
    const source = lots.find(row => row.lot.id === sourceId)?.lot;
    if (!source || source.quantity !== quantity || source.locationId !== locationId ||
        lots.length !== ids.length || lots.some(row => row.lot.currentOwnerId !== ownerPlayerId)) {
      throw new DeckStorageConflict(changed);
    }
    for (const { lot } of lots) if (!originals.has(lot.id)) originals.set(lot.id, lot);
    if (targetId) merges.push({ id: sourceId, links: await captureInventoryLinks(tx, sourceId) });
  }
  async function finish(token: string, references: Omit<RemovedLocation, "location">) {
    const stamps = await tx.$queryRaw<{ id: string; stamp: string }[]>`
      SELECT id, md5(to_jsonb(i)::text) AS stamp FROM "InventoryItem" i WHERE id = ANY(${[...originals.keys()]}::text[])`;
    const current = new Map(stamps.map(row => [row.id, row.stamp]));
    const stock = [...originals.values()].map(before => ({ before, stamp: current.get(before.id) ?? null }));
    const receipt = { location, ...references, ownerPlayerId, destinationId: stock.length ? destinationId : null, stock, merges };
    const written = await tx.$executeRaw`UPDATE "DeckListUndo"
      SET deck = jsonb_set(deck, '{storage}', ${JSON.stringify(receipt)}::jsonb)
      WHERE token = ${token} AND deck->>'id' = ${deckId}`;
    if (written !== 1) throw new DeckStorageConflict(changed);
  }
  return { id: location.id, beforeReturn, finish };
}

export async function restoreDeckStorage(tx: Tx, actorId: string, ownerId: string, receipt: DeckStorageReceipt) {
  const owner = await tx.$queryRaw<{ playerId: string | null }[]>`SELECT "playerId" FROM "User" WHERE id=${ownerId} FOR SHARE`;
  if (!owner.length || owner[0].playerId !== receipt.ownerPlayerId) throw new DeckStorageConflict(changed);
  if (receipt.destinationId) {
    const location = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "InventoryLocation"
      WHERE id=${receipt.destinationId} AND "ownerPlayerId"=${receipt.ownerPlayerId} AND active
        AND kind='NORMAL' AND NOT "systemManaged" FOR UPDATE`;
    if (!location.length) throw new DeckStorageConflict(changed);
  }
  const ids = receipt.stock.map(row => row.before.id);
  const current = await tx.$queryRaw<{ lot: Lot; stamp: string }[]>`
    SELECT to_jsonb(i) AS lot, md5(to_jsonb(i)::text) AS stamp FROM "InventoryItem" i WHERE id=ANY(${ids}::text[]) ORDER BY id FOR UPDATE`;
  const returned = new Map(current.map(row => [row.lot.id, row]));
  const reserved = await bulkReservations(tx, ids);
  for (const { before, stamp } of receipt.stock) {
    const availableForTrades = before.locationId === receipt.location.id ? 0 : before.quantity;
    if ((returned.get(before.id)?.stamp ?? null) !== stamp || (reserved.get(before.id) ?? 0) > availableForTrades) {
      throw new DeckStorageConflict(changed);
    }
  }
  await restoreRemovedLocation(tx, receipt);
  for (const { before, stamp } of receipt.stock) {
    const row = JSON.stringify(before);
    if (stamp === null) {
      await tx.$executeRaw`INSERT INTO "InventoryItem" SELECT * FROM jsonb_populate_record(NULL::"InventoryItem", ${row}::jsonb)`;
    } else {
      await tx.$executeRaw`UPDATE "InventoryItem" i SET quantity=b.quantity, "locationId"=b."locationId",
          "locationSection"=b."locationSection", "locationSectionKey"=b."locationSectionKey", "updatedAt"=b."updatedAt"
        FROM jsonb_populate_record(NULL::"InventoryItem", ${row}::jsonb) b WHERE i.id=b.id`;
    }
  }
  // Each merge detached its source at a different point. Reverse that order
  // when two source lots occupied separate columns of the same historical trade.
  for (const { id, links } of [...receipt.merges].reverse()) {
    await checkDetachedTrades(tx, links);
    await restoreInventoryLinks(tx, id, links);
  }
  if (receipt.stock.length) await tx.inventoryAuditLog.createMany({ data: receipt.stock.map(({ before }) => ({
    inventoryItemId: before.id, changedByUserId: actorId, changeType: "deck_delete_undone",
    reason: "Restored physical inventory after deck deletion.",
    beforeJson: returned.get(before.id)?.lot ?? { id: before.id, deleted: true }, afterJson: before,
  })) });
}
