import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import type { WishlistChange, WishlistTarget } from "./wishlist-selection";

export class WishlistSelectionError extends Error {}
export class WishlistUndoError extends WishlistSelectionError {
  constructor(readonly conflict: boolean) {
    super(conflict ? "A removed printing was added again. Its current wish has been preserved."
      : "This removal is no longer available to undo.");
  }
}

export async function changeWishlistSelection(
  db: PrismaClient,
  owner: string,
  targets: WishlistTarget[],
  change: WishlistChange,
) {
  if (
    !targets.length ||
    targets.some(
      (t) => !t.id || !t.revision || !Number.isFinite(Date.parse(t.revision)),
    ) ||
    new Set(targets.map((t) => t.id)).size !== targets.length
  ) {
    throw new WishlistSelectionError("Select current manual wishes first.");
  }
  if (
    change.action === "quantity" &&
    (!Number.isInteger(change.quantity) ||
      change.quantity < 1 ||
      change.quantity > 999)
  ) {
    throw new WishlistSelectionError("Choose a quantity from 1 to 999.");
  }
  if (change.action === "priority" && typeof change.priority !== "string") {
    throw new WishlistSelectionError("Enter a priority.");
  }
  const ids = JSON.stringify(targets);
  return db.$transaction(async (tx) => {
    // Lock in a stable order. A stale or foreign row invalidates the whole selection.
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT w.id FROM "WishlistItem" w
      JOIN jsonb_to_recordset(${ids}::jsonb) AS s(id text, revision timestamp) ON s.id = w.id
      WHERE w."ownerUserId" = ${owner} AND w."updatedAt" = s.revision
      ORDER BY w.id FOR UPDATE OF w`;
    if (locked.length !== targets.length) {
      throw new WishlistSelectionError(
        "The selection changed. Refresh and select the wishes again.",
      );
    }
    const selected = Prisma.sql`"ownerUserId" = ${owner} AND id IN
      (SELECT id FROM jsonb_to_recordset(${ids}::jsonb) AS s(id text))`;
    if (change.action === "remove") {
      const token = randomUUID();
      await tx.$executeRaw`
        WITH removed AS (DELETE FROM "WishlistItem" WHERE ${selected} RETURNING *)
        INSERT INTO "WishlistRemoval" ("ownerUserId", token, items)
        SELECT ${owner}, ${token}, jsonb_agg(to_jsonb(removed)) FROM removed
        ON CONFLICT ("ownerUserId") DO UPDATE SET token = EXCLUDED.token, items = EXCLUDED.items,
          "expiresAt" = EXCLUDED."expiresAt"`;
      return;
    }
    if (change.action !== "priority" && change.action !== "quantity") {
      throw new WishlistSelectionError("Choose a supported wishlist action.");
    }
    const field =
      change.action === "priority"
        ? Prisma.sql`priority = ${change.priority.trim() || null}`
        : Prisma.sql`quantity = ${change.quantity}`;
    await tx.$executeRaw`UPDATE "WishlistItem" SET ${field},
      "updatedAt" = greatest("updatedAt" + interval '1 millisecond', clock_timestamp() AT TIME ZONE 'UTC')
      WHERE ${selected}`;
  });
}

export async function undoWishlistRemoval(
  db: PrismaClient,
  owner: string,
  token: string,
) {
  return db.$transaction(async (tx) => {
    const [receipt] = await tx.$queryRaw<{ count: number }[]>`
      SELECT jsonb_array_length(items) AS count FROM "WishlistRemoval"
      WHERE "ownerUserId" = ${owner} AND token = ${token} AND "expiresAt" > clock_timestamp() FOR UPDATE`;
    if (!receipt)
      throw new WishlistUndoError(false);
    const restored = await tx.$executeRaw`
      INSERT INTO "WishlistItem"
      SELECT w.* FROM "WishlistRemoval" r, LATERAL jsonb_array_elements(r.items) AS original(item),
        LATERAL jsonb_populate_record(NULL::"WishlistItem",
          item || jsonb_build_object('updatedAt', greatest((item->>'updatedAt')::timestamp + interval '1 millisecond',
            clock_timestamp() AT TIME ZONE 'UTC'))) w
      WHERE r."ownerUserId" = ${owner} AND r.token = ${token} AND w."ownerUserId" = ${owner}
      ON CONFLICT DO NOTHING`;
    if (restored !== receipt.count) {
      throw new WishlistUndoError(true);
    }
    await tx.$executeRaw`DELETE FROM "WishlistRemoval" WHERE "ownerUserId" = ${owner} AND token = ${token}`;
  });
}
