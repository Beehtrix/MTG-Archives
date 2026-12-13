import { randomUUID } from "node:crypto";
import { Prisma, type InventoryItem, type PrismaClient } from "@prisma/client";
import { lockAndReadInventoryCapacity } from "./inventory-capacity";
import { activeDeckTradeStatuses, lockWritableDeck } from "./deck-write-fence";
import { InventoryDeleteUndoError, captureInventoryLinks, restoreInventoryLinks, type DetachedLinks } from "./inventory-delete-links";

type Tx = Prisma.TransactionClient;
type StoredLot = Omit<InventoryItem, "createdAt" | "updatedAt"> & { createdAt: string; updatedAt: string };
type Destination = { stamp: string; deckId: string | null; deckOwner: string | null; deckStamp: string | null };
type Receipt = { lot: StoredLot; links: DetachedLinks; destination: Destination | null };
export { InventoryDeleteUndoError };


// Fingerprint the original storage after deletion, including its revision. A deck's
// membership and list also determine which physical copies it can safely take back.
async function destinationState(tx: Tx, locationId: string | null) {
  if (!locationId) return null;
  const [state] = await tx.$queryRaw<Destination[]>`
    SELECT md5(to_jsonb(l)::text) AS stamp, l."deckId", d."ownerUserId" AS "deckOwner",
      CASE WHEN d.id IS NOT NULL THEN md5(to_jsonb(d)::text ||
        COALESCE((SELECT jsonb_agg(to_jsonb(c) ORDER BY c.id)::text FROM "DeckCard" c WHERE c."deckId"=d.id),'[]'))
      END AS "deckStamp"
    FROM "InventoryLocation" l LEFT JOIN "Deck" d ON d.id=l."deckId" WHERE l.id=${locationId}`;
  return state ?? null;
}

export async function prepareDeletedLotUndo(tx: Tx, actorId: string, lot: InventoryItem, cardName: string) {
  const links = await captureInventoryLinks(tx, lot.id);
  // Deleting can update storage counters. Compare future undo attempts with
  // the destination after deletion, while preserving the links from before it.
  return () => rememberDeletedLot(tx, actorId, lot, cardName, links);
}

async function rememberDeletedLot(tx: Tx, actorId: string, lot: InventoryItem, cardName: string, links: DetachedLinks) {
  const destination = await destinationState(tx, lot.locationId);
  await tx.$executeRaw`INSERT INTO "InventoryDeleteUndo" ("actorId",token,"ownerId","cardName",lot,links,destination,"expiresAt")
    VALUES (${actorId},${randomUUID()},${lot.currentOwnerId},${cardName},${JSON.stringify(lot)}::jsonb,
      ${JSON.stringify(links)}::jsonb,${destination ? JSON.stringify(destination) : null}::jsonb,clock_timestamp()+interval '5 minutes')
    ON CONFLICT ("actorId") DO UPDATE SET token=EXCLUDED.token, "ownerId"=EXCLUDED."ownerId", "cardName"=EXCLUDED."cardName",
      lot=EXCLUDED.lot, links=EXCLUDED.links, destination=EXCLUDED.destination, "expiresAt"=EXCLUDED."expiresAt"`;
}

export async function latestDeletedLot(db: Pick<PrismaClient, "$queryRaw">, actorId: string, ownerId: string | null) {
  const [row] = await db.$queryRaw<{ token: string; cardName: string; quantity: number; remainingMs: number }[]>`
    SELECT token, "cardName", (lot->>'quantity')::int AS quantity,
      (1000*extract(epoch FROM ("expiresAt"-clock_timestamp())))::int AS "remainingMs"
    FROM "InventoryDeleteUndo" WHERE "actorId"=${actorId} AND (${ownerId}::text IS NULL OR "ownerId"=${ownerId})
      AND "expiresAt">clock_timestamp()`;
  return row;
}

export async function checkDetachedTrades(tx: Tx, links: DetachedLinks) {
  const tradeIds = links.Trade.map(row => row.id);
  if (links.TradeLine.length) {
    const lines = await tx.tradeLine.findMany({ where: { id: { in: links.TradeLine.map(row => row.id) } }, select: { tradeId: true } });
    tradeIds.push(...lines.map(line => line.tradeId));
  }
  if (!tradeIds.length) return;
  const trades = await tx.$queryRaw<{ status: (typeof activeDeckTradeStatuses)[number] }[]>(
    Prisma.sql`SELECT status FROM "Trade" WHERE id IN (${Prisma.join(tradeIds)}) ORDER BY id FOR UPDATE`);
  if (trades.some(trade => activeDeckTradeStatuses.includes(trade.status))) {
    throw new InventoryDeleteUndoError("A linked trade is now active.");
  }
}

async function checkDestination(tx: Tx, lot: StoredLot, expected: Destination | null) {
  if (!lot.locationId) return;
  const unavailable = "The original storage or deck changed after deletion.";
  if (!expected) throw new InventoryDeleteUndoError(unavailable);
  if (expected.deckId && expected.deckOwner) {
    await lockWritableDeck(tx, expected.deckId, expected.deckOwner);
    const locked = await tx.commanderLeagueDeck.findFirst({ where: { archiveDeckId: expected.deckId, submissions: { some: {} } }, select: { id: true } });
    if (locked) throw new InventoryDeleteUndoError("This League deck is locked.");
  }
  await tx.$queryRaw`SELECT id FROM "InventoryLocation" WHERE id=${lot.locationId} FOR UPDATE`;
  const current = await destinationState(tx, lot.locationId);
  const location = await tx.inventoryLocation.findUnique({ where: { id: lot.locationId } });
  if (!location?.active || location.ownerPlayerId !== lot.currentOwnerId || current?.stamp !== expected.stamp || current?.deckStamp !== expected.deckStamp) {
    throw new InventoryDeleteUndoError(unavailable);
  }
  if (location.kind === "NORMAL" && !location.systemManaged) {
    const capacity = await lockAndReadInventoryCapacity(tx, { locationId: location.id, ownerPlayerId: lot.currentOwnerId, section: lot.locationSection });
    if (capacity.remaining !== null && capacity.remaining < lot.quantity) throw new InventoryDeleteUndoError("The original storage is full.");
  } else if (!expected.deckId) throw new InventoryDeleteUndoError(unavailable);
}

export async function restoreDeletedLot(tx: Tx, actorId: string, ownerId: string | null, token: string) {
  const [receipt] = await tx.$queryRaw<Receipt[]>`SELECT lot,links,destination FROM "InventoryDeleteUndo"
    WHERE "actorId"=${actorId} AND token=${token} AND "expiresAt">clock_timestamp()
      AND (${ownerId}::text IS NULL OR "ownerId"=${ownerId}) FOR UPDATE`;
  if (!receipt) throw new InventoryDeleteUndoError("This deletion is no longer available to undo.");
  const { lot, links, destination } = receipt;
  await checkDetachedTrades(tx, links);
  await checkDestination(tx, lot, destination);
  await tx.inventoryItem.create({ data: lot });
  await restoreInventoryLinks(tx, lot.id, links);
  await tx.inventoryAuditLog.create({ data: { inventoryItemId: lot.id, changedByUserId: actorId, changeType: "inventory_delete_undone",
    reason: "Undo inventory deletion.", beforeJson: { id: lot.id, deleted: true }, afterJson: lot } });
  await tx.$executeRaw`DELETE FROM "InventoryDeleteUndo" WHERE "actorId"=${actorId} AND token=${token}`;
}
