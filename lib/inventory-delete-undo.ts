import { randomUUID } from "node:crypto";
import { Prisma, type InventoryItem, type PrismaClient } from "@prisma/client";
import { readScannerCapacity } from "./scanner-capacity";
import { activeDeckTradeStatuses, lockWritableDeck } from "./deck-write-fence";
import { InventoryDeleteUndoError, captureInventoryLinks, restoreInventoryLinks, type DetachedLinks } from "./inventory-delete-links";

type Tx = Prisma.TransactionClient;
type StoredLot = Omit<InventoryItem, "createdAt" | "updatedAt"> & { createdAt: string; updatedAt: string };
type Destination = { stamp: string; deckId: string | null; deckOwner: string | null; deckStamp: string | null };
type LotGroup<T> = { lots: T[]; quantity: number; multipleOwners: boolean };
type DestinationMap = Record<string, Destination | null>;
type Receipt = { lot: StoredLot; destination: Destination | null; links: DetachedLinks }
  | { lot: LotGroup<StoredLot>; destination: DestinationMap; links: DetachedLinks };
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
  const links = await captureInventoryLinks(tx, [lot.id]);
  // Deleting can update storage counters. Compare future undo attempts with
  // the destination after deletion, while preserving the links from before it.
  return async () => saveReceipt(tx, actorId, lot.currentOwnerId, cardName, lot, links, await destinationState(tx, lot.locationId));
}

export async function prepareDeletedLotsUndo(tx: Tx, actorId: string, lotIds: string[]) {
  const rows = await tx.inventoryItem.findMany({
    where: { id: { in: lotIds } }, orderBy: { id: "asc" }, include: { card: { select: { name: true } } },
  });
  if (!rows.length || rows.length !== lotIds.length) throw new InventoryDeleteUndoError("The deletion selection changed.");
  if (rows.length === 1) {
    const { card, ...lot } = rows[0];
    return prepareDeletedLotUndo(tx, actorId, lot, card.name);
  }
  const lots = rows.map(({ card: _card, ...lot }) => lot);
  const owner = lots[0].currentOwnerId;
  const group = { lots, quantity: lots.reduce((sum, lot) => sum + lot.quantity, 0),
    multipleOwners: lots.some(lot => lot.currentOwnerId !== owner) };
  const links = await captureInventoryLinks(tx, lotIds);
  return async () => {
    const destinations: DestinationMap = Object.create(null);
    for (const id of new Set(lots.map(lot => lot.locationId))) {
      if (id) destinations[id] = await destinationState(tx, id);
    }
    await saveReceipt(tx, actorId, owner, "", group, links, destinations);
  };
}

async function saveReceipt(tx: Tx, actorId: string, ownerId: string, cardName: string,
  lot: InventoryItem | LotGroup<InventoryItem>, links: DetachedLinks, destination: Destination | DestinationMap | null) {
  await tx.$executeRaw`INSERT INTO "InventoryDeleteUndo" ("actorId",token,"ownerId","cardName",lot,links,destination,"expiresAt")
    VALUES (${actorId},${randomUUID()},${ownerId},${cardName},${JSON.stringify(lot)}::jsonb,
      ${JSON.stringify(links)}::jsonb,${destination ? JSON.stringify(destination) : null}::jsonb,clock_timestamp()+interval '5 minutes')
    ON CONFLICT ("actorId") DO UPDATE SET token=EXCLUDED.token, "ownerId"=EXCLUDED."ownerId", "cardName"=EXCLUDED."cardName",
      lot=EXCLUDED.lot, links=EXCLUDED.links, destination=EXCLUDED.destination, "expiresAt"=EXCLUDED."expiresAt"`;
}

export async function latestDeletedLot(db: Pick<PrismaClient, "$queryRaw">, actorId: string, ownerId: string | null) {
  const [row] = await db.$queryRaw<{ token: string; cardName: string; quantity: number; stackCount: number | null; remainingMs: number }[]>`
    SELECT token, "cardName", (lot->>'quantity')::float8 AS quantity, jsonb_array_length(lot->'lots') AS "stackCount",
      (1000*extract(epoch FROM ("expiresAt"-clock_timestamp())))::int AS "remainingMs"
    FROM "InventoryDeleteUndo" WHERE "actorId"=${actorId} AND (${ownerId}::text IS NULL OR ("ownerId"=${ownerId} AND COALESCE((lot->>'multipleOwners')::boolean,false)=false))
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
    Prisma.sql`SELECT status FROM "Trade" WHERE id = ANY(${tradeIds}::text[]) ORDER BY id FOR UPDATE`);
  if (trades.some(trade => activeDeckTradeStatuses.includes(trade.status))) {
    throw new InventoryDeleteUndoError("A linked trade is now active.");
  }
}

async function checkDestination(tx: Tx, lot: Pick<StoredLot, "locationId" | "locationSection" | "currentOwnerId" | "quantity">, expected: Destination | null, locationQuantity: number) {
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
    const capacity = await readScannerCapacity(tx, { locationId: location.id, ownerPlayerId: lot.currentOwnerId, section: lot.locationSection });
    if ((capacity.totalCapacity !== null && capacity.totalQuantity + capacity.pendingTotal + locationQuantity > capacity.totalCapacity)
      || (capacity.remaining !== null && capacity.remaining < lot.quantity)) throw new InventoryDeleteUndoError("The original storage is full.");
  } else if (!expected.deckId) throw new InventoryDeleteUndoError(unavailable);
}

export async function restoreDeletedLot(tx: Tx, actorId: string, ownerId: string | null, token: string) {
  const [receipt] = await tx.$queryRaw<Receipt[]>`SELECT lot,links,destination FROM "InventoryDeleteUndo"
    WHERE "actorId"=${actorId} AND token=${token} AND "expiresAt">clock_timestamp()
      AND (${ownerId}::text IS NULL OR ("ownerId"=${ownerId} AND COALESCE((lot->>'multipleOwners')::boolean,false)=false)) FOR UPDATE`;
  if (!receipt) throw new InventoryDeleteUndoError("This deletion is no longer available to undo.");
  const grouped = "lots" in receipt.lot;
  const lots = "lots" in receipt.lot ? receipt.lot.lots : [receipt.lot];
  await checkDetachedTrades(tx, receipt.links);
  const byLocation = new Map<string, StoredLot[]>();
  for (const lot of lots) {
    if (!lot.locationId) continue;
    const group = byLocation.get(lot.locationId) ?? [];
    group.push(lot);
    byLocation.set(lot.locationId, group);
  }
  for (const locationId of [...byLocation.keys()].sort()) {
    const group = byLocation.get(locationId)!;
    const total = group.reduce((sum, row) => sum + row.quantity, 0);
    const sections = new Map<string, StoredLot>();
    for (const row of group) {
      const key = JSON.stringify([row.currentOwnerId, row.locationSectionKey]);
      const earlier = sections.get(key);
      if (earlier) earlier.quantity += row.quantity;
      else sections.set(key, { ...row });
    }
    const expected = grouped ? (receipt.destination as DestinationMap)[locationId] : receipt.destination as Destination | null;
    for (const section of sections.values()) await checkDestination(tx, section, expected, total);
  }
  await tx.inventoryItem.createMany({ data: lots });
  await restoreInventoryLinks(tx, grouped ? null : lots[0].id, receipt.links);
  await tx.inventoryAuditLog.createMany({ data: lots.map(lot => ({
    inventoryItemId: lot.id, changedByUserId: actorId, changeType: "inventory_delete_undone",
    reason: "Undo inventory deletion.", beforeJson: { id: lot.id, deleted: true }, afterJson: lot,
  })) });
  await tx.$executeRaw`DELETE FROM "InventoryDeleteUndo" WHERE "actorId"=${actorId} AND token=${token}`;
}
