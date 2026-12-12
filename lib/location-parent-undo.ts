import { randomUUID } from "node:crypto";
import { Prisma, type InventoryLocation, type PrismaClient } from "@prisma/client";
import { assertValidLocationParent, LocationParentValidationError } from "./inventory-locations";

type Tx = Prisma.TransactionClient;
type Access = { user: { id: string }; playerId: string | null; admin: boolean };
type Receipt = { locationId: string; previousParentId: string | null; savedParentId: string | null; savedRevision: Date };
export class LocationParentUndoError extends Error {}

// All edits of the hierarchy for one owner take this gate before checking ancestry.
// The row lock also keeps the recorded before/after pair consistent with stock updates.
export async function lockLocationForEdit(tx: Tx, id: string, access: Access) {
  const initial = await tx.inventoryLocation.findUnique({ where: { id }, select: { ownerPlayerId: true } });
  if (!initial || (!access.admin && initial.ownerPlayerId !== access.playerId)) {
    throw new LocationParentUndoError("This location is unavailable to edit.");
  }
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${initial.ownerPlayerId}, 1167))`;
  await tx.$queryRaw`SELECT id FROM "InventoryLocation" WHERE id=${id} FOR UPDATE`;
  const current = await tx.inventoryLocation.findUnique({ where: { id } });
  if (!current || current.ownerPlayerId !== initial.ownerPlayerId) throw new LocationParentUndoError("Location ownership changed.");
  return current;
}

export async function rememberLocationParent(tx: Tx, actorId: string, before: InventoryLocation, after: InventoryLocation) {
  if (before.parentLocationId === after.parentLocationId) return;
  await tx.$executeRaw`INSERT INTO "LocationParentUndo"
    ("actorId", token, "ownerId", "locationId", "previousParentId", "savedParentId", "savedRevision", "expiresAt")
    VALUES (${actorId}, ${randomUUID()}, ${after.ownerPlayerId}, ${after.id}, ${before.parentLocationId},
      ${after.parentLocationId}, ${after.updatedAt}, clock_timestamp() + interval '5 minutes')
    ON CONFLICT ("actorId") DO UPDATE SET token=EXCLUDED.token, "ownerId"=EXCLUDED."ownerId",
      "locationId"=EXCLUDED."locationId", "previousParentId"=EXCLUDED."previousParentId",
      "savedParentId"=EXCLUDED."savedParentId", "savedRevision"=EXCLUDED."savedRevision", "expiresAt"=EXCLUDED."expiresAt"`;
}

export async function latestLocationParentMove(db: Pick<PrismaClient, "$queryRaw">, access: Access) {
  const [receipt] = await db.$queryRaw<{ token: string; name: string; remainingMs: number }[]>`
    SELECT u.token, l.name, (1000 * extract(epoch FROM (u."expiresAt"-clock_timestamp())))::int AS "remainingMs"
    FROM "LocationParentUndo" u JOIN "InventoryLocation" l ON l.id=u."locationId" AND l."ownerPlayerId"=u."ownerId"
    WHERE u."actorId"=${access.user.id} AND (${access.admin} OR u."ownerId"=${access.playerId})
      AND u."expiresAt">clock_timestamp()`;
  return receipt;
}

export async function undoLocationParent(tx: Tx, access: Access, token: string) {
  const unavailable = "This location move is no longer available to undo.";
  const [candidate] = await tx.$queryRaw<{ locationId: string }[]>`SELECT "locationId" FROM "LocationParentUndo"
    WHERE "actorId"=${access.user.id} AND token=${token} AND (${access.admin} OR "ownerId"=${access.playerId})`;
  if (!candidate) throw new LocationParentUndoError(unavailable);
  const current = await lockLocationForEdit(tx, candidate.locationId, access);
  const [receipt] = await tx.$queryRaw<Receipt[]>`SELECT * FROM "LocationParentUndo"
    WHERE "actorId"=${access.user.id} AND token=${token} AND "ownerId"=${current.ownerPlayerId}
      AND "locationId"=${current.id} AND "expiresAt">clock_timestamp() FOR UPDATE`;
  if (!receipt) throw new LocationParentUndoError(unavailable);
  if (current.systemManaged || current.kind !== "NORMAL" || current.parentLocationId !== receipt.savedParentId ||
      current.updatedAt.getTime() !== receipt.savedRevision.getTime()) {
    throw new LocationParentUndoError("The location changed after it was moved.");
  }
  // A parent can be removed, deactivated or moved beneath the child during the undo window.
  try {
    await assertValidLocationParent(tx, { ownerPlayerId: current.ownerPlayerId, locationId: current.id, parentLocationId: receipt.previousParentId });
  } catch (error) {
    if (!(error instanceof LocationParentValidationError)) throw error;
    throw new LocationParentUndoError("The original parent can no longer contain this location.");
  }
  const duplicate = await tx.inventoryLocation.findFirst({ where: { ownerPlayerId: current.ownerPlayerId,
    parentLocationId: receipt.previousParentId, normalizedName: current.normalizedName, id: { not: current.id } }, select: { id: true } });
  if (duplicate) throw new LocationParentUndoError("A location with this name already exists under the original parent.");
  const restored = await tx.inventoryLocation.update({ where: { id: current.id }, data: { parentLocationId: receipt.previousParentId } });
  await tx.inventoryAuditLog.create({ data: { changedByUserId: access.user.id, changeType: "location_parent_move_undone",
    beforeJson: current as unknown as Prisma.InputJsonObject, afterJson: restored as unknown as Prisma.InputJsonObject, reason: "Undo location parent change." } });
  await tx.$executeRaw`DELETE FROM "LocationParentUndo" WHERE "actorId"=${access.user.id} AND token=${token}`;
}
