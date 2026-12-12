import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { bulkReservations } from "./bulk-cleanup-service";
import type { ExpectedStorageStack } from "./inventory-storage-move";

type Tx = Prisma.TransactionClient;
type Move = { row: ExpectedStorageStack; quantity: number };

export class StorageUndoError extends Error {}

export async function rememberStorageMove(
  tx: Tx,
  actorId: string,
  destination: { id: string; name: string; ownerPlayerId: string },
  plan: Move[],
  splitIds: Map<string, string>,
) {
  const id = randomUUID();
  const count = plan.reduce((sum, move) => sum + move.quantity, 0);
  // Keep one receipt per actor. Replacing it and recording every line are part of the move.
  await tx.$executeRaw`DELETE FROM "StorageMoveUndo" WHERE "actorUserId"=${actorId}`;
  await tx.$executeRaw`INSERT INTO "StorageMoveUndo"
    (id,"actorUserId","ownerPlayerId",destination,"movedCards","expiresAt")
    VALUES (${id},${actorId},${destination.ownerPlayerId},${destination.name},${count},clock_timestamp() + interval '5 minutes')`;

  for (let offset = 0; offset < plan.length; offset += 500) {
    const moves = plan.slice(offset, offset + 500);
    const reserved = await bulkReservations(
      tx,
      moves.map(({ row }) => row.id),
    );
    const lines = moves.map(({ row }) => ({
      source: row.id,
      split: splitIds.get(row.id) ?? null,
      origin: row.locationId,
      section: row.locationSection,
      quantity: row.quantity,
      reserved: reserved.get(row.id) ?? 0,
    }));
    await tx.$executeRaw`INSERT INTO "StorageMoveUndoLine"
      ("receiptId","sourceId","splitId","originalLocation","originalSection","originalQuantity",
       reserved,"sourceStamp","splitStamp","originStamp","destinationStamp")
      SELECT ${id}, x.source, x.split, x.origin, x.section, x.quantity, x.reserved,
             md5(to_jsonb(s)::text), md5(to_jsonb(p)::text), md5(to_jsonb(o)::text), md5(to_jsonb(d)::text)
      FROM jsonb_to_recordset(${JSON.stringify(lines)}::jsonb)
        AS x(source text, split text, origin text, section text, quantity int, reserved int)
      JOIN "InventoryItem" s ON s.id=x.source
      JOIN "InventoryLocation" d ON d.id=${destination.id}
      LEFT JOIN "InventoryItem" p ON p.id=x.split
      LEFT JOIN "InventoryLocation" o ON o.id=x.origin`;
  }
}

export type MoveNotice = {
  id: string;
  movedCards: number;
  destination: string;
  expiresAt: Date;
};

export async function latestStorageMove(
  tx: Tx,
  actorId: string,
  ownerId: string | null,
) {
  const [receipt] = await tx.$queryRaw<
    MoveNotice[]
  >`SELECT id,"movedCards",destination,"expiresAt"
    FROM "StorageMoveUndo" WHERE "actorUserId"=${actorId} AND "expiresAt">clock_timestamp()
    AND (${ownerId}::text IS NULL OR "ownerPlayerId"=${ownerId})`;
  return receipt;
}

const conflict =
  "Inventory, storage or reservations changed after the move. The move could not be undone.";

async function restore(
  tx: Tx,
  actorId: string,
  ownerId: string | null,
  id: string,
) {
  const [receipt] = await tx.$queryRaw<
    { ownerPlayerId: string }[]
  >`SELECT "ownerPlayerId" FROM "StorageMoveUndo"
    WHERE id=${id} AND "actorUserId"=${actorId} AND "expiresAt">clock_timestamp()
    AND (${ownerId}::text IS NULL OR "ownerPlayerId"=${ownerId}) FOR UPDATE`;
  if (!receipt)
    throw new StorageUndoError("This move is no longer available to undo.");
  await tx.$queryRaw`SELECT count(*) FROM (
    SELECT i.id FROM "InventoryItem" i JOIN (
      SELECT "sourceId" AS id FROM "StorageMoveUndoLine" WHERE "receiptId"=${id}
      UNION ALL SELECT "splitId" FROM "StorageMoveUndoLine" WHERE "receiptId"=${id}
    ) affected ON affected.id=i.id ORDER BY i.id FOR UPDATE OF i
  ) locked`;
  const lines = await tx.$queryRaw<
    { sourceId: string; splitId: string | null; reserved: number }[]
  >`
    SELECT "sourceId","splitId",reserved FROM "StorageMoveUndoLine" WHERE "receiptId"=${id}`;
  const reserved = await bulkReservations(
    tx,
    lines.map((line) => line.sourceId),
  );
  if (
    !lines.length ||
    lines.some((line) => (reserved.get(line.sourceId) ?? 0) !== line.reserved)
  )
    throw new StorageUndoError(conflict);

  // Fingerprint every affected lot, and both storage locations, before changing any row.
  // A split lot started with no dependent records. Retain it at zero only if still unused.
  const [invalid] = await tx.$queryRaw<{ invalid: boolean }[]>`SELECT EXISTS (
    SELECT 1 FROM "StorageMoveUndoLine" l
    LEFT JOIN "InventoryItem" s ON s.id=l."sourceId"
    LEFT JOIN "InventoryItem" p ON p.id=l."splitId"
    LEFT JOIN "InventoryLocation" o ON o.id=l."originalLocation"
    LEFT JOIN "InventoryLocation" d ON d.id=COALESCE(p."locationId",s."locationId")
    WHERE l."receiptId"=${id} AND (
      l."sourceStamp" IS DISTINCT FROM md5(to_jsonb(s)::text)
      OR l."splitStamp" IS DISTINCT FROM md5(to_jsonb(p)::text)
      OR l."originStamp" IS DISTINCT FROM md5(to_jsonb(o)::text)
      OR l."destinationStamp" IS DISTINCT FROM md5(to_jsonb(d)::text)
      OR s."currentOwnerId" IS DISTINCT FROM ${receipt.ownerPlayerId}
      OR (l."originalLocation" IS NOT NULL AND
          (o.id IS NULL OR NOT o.active OR o.kind<>'NORMAL' OR o."systemManaged" OR o."ownerPlayerId"<>s."currentOwnerId"))
      OR (l."splitId" IS NOT NULL AND (
        EXISTS (SELECT 1 FROM "TradeLine" WHERE "inventoryItemId"=p.id)
        OR EXISTS (SELECT 1 FROM "Trade" WHERE "offeredInventoryItemId"=p.id OR "requestedInventoryItemId"=p.id)
        OR EXISTS (SELECT 1 FROM "TradeWishlistItem" WHERE "targetInventoryItemId"=p.id)
        OR EXISTS (SELECT 1 FROM "ImportBatchItem" WHERE "inventoryItemId"=p.id)
        OR EXISTS (SELECT 1 FROM "LeagueOpeningCopy" WHERE "inventoryItemId"=p.id)
        OR EXISTS (SELECT 1 FROM "AcquisitionCommitMember" WHERE "inventoryItemId"=p.id)
      ))
    )) AS invalid`;
  if (invalid.invalid) throw new StorageUndoError(conflict);

  // Keep split IDs for history. Return their copies to the original lot, including its original section.
  const changed = await tx.$executeRaw`WITH targets AS MATERIALIZED (
    SELECT "sourceId" AS id, "originalQuantity" AS quantity, "originalLocation" AS loc, "originalSection" AS section
      FROM "StorageMoveUndoLine" WHERE "receiptId"=${id}
    UNION ALL
    SELECT p.id, 0, p."locationId", p."locationSection" FROM "StorageMoveUndoLine" l
      JOIN "InventoryItem" p ON p.id=l."splitId" WHERE l."receiptId"=${id}
  ), previous AS MATERIALIZED (
    SELECT t.*, to_jsonb(i) AS snapshot FROM targets t JOIN "InventoryItem" i ON i.id=t.id
  ), restored AS (
    UPDATE "InventoryItem" i SET quantity=t.quantity,"locationId"=t.loc,"locationSection"=t.section,
      "updatedAt"=clock_timestamp() FROM previous t WHERE i.id=t.id
    RETURNING i.id, t.snapshot, to_jsonb(i) AS after
  )
  INSERT INTO "InventoryAuditLog" (id,"inventoryItemId","changedByUserId","changeType","beforeJson","afterJson",reason)
    SELECT gen_random_uuid()::text,id,${actorId},'storage_move_undone',snapshot,after,'Undo physical storage move.' FROM restored`;
  if (
    changed !==
    lines.length + lines.filter((line) => line.splitId !== null).length
  )
    throw new StorageUndoError(conflict);
  await tx.$executeRaw`DELETE FROM "StorageMoveUndo" WHERE id=${id}`;
}

export async function undoStorageMove(
  prisma: PrismaClient,
  actorId: string,
  ownerId: string | null,
  id: string,
) {
  try {
    await prisma.$transaction((tx) => restore(tx, actorId, ownerId, id), {
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      timeout: 30_000,
      maxWait: 10_000,
    });
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      (error.code === "P2034" ||
        error.meta?.code === "40001" ||
        error.meta?.code === "40P01")
    )
      throw new StorageUndoError(conflict);
    throw error;
  }
}
