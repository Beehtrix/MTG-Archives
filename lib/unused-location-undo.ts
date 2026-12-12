import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { deleteUnusedLocation } from "./inventory-locations";

type Tx = Prisma.TransactionClient;
type Access = { actorId: string; playerId: string | null; admin: boolean };
export class LocationDeletionError extends Error {}
const unavailable = "This location deletion is no longer available to undo.";
const changed = "A record linked to this location changed after deletion. Nothing was restored.";

// These are the nullable location foreign keys. The League join below cascades.
const references = [
  { table: "InventoryItem", fields: ["locationId"] },
  { table: "Trade", fields: ["proposerDestinationLocationId", "receiverDestinationLocationId"] },
  { table: "AcquisitionSession", fields: ["locationId"] },
] as const;
type Reference = typeof references[number];
type Link = { id: string; fields: string[]; stamp?: string };
type League = { leagueId: string; addedAt: string; stamp: string };
type SavedLocation = { id: string; ownerPlayerId: string; parentLocationId: string | null; normalizedName: string; name: string };
export type RemovedLocation = { location: SavedLocation; links: Record<string, Link[]>; leagues: League[] };

const identifier = (name: string) => Prisma.raw('"' + name + '"');

async function linkedRows(tx: Tx, locationId: string, ref: Reference) {
  const matches = ref.fields.map(field => Prisma.sql`r.${identifier(field)} = ${locationId}`);
  const fields = ref.fields.map((field, i) => Prisma.sql`CASE WHEN ${matches[i]} THEN ${field}::text END`);
  return tx.$queryRaw<Link[]>`SELECT r.id, array_remove(ARRAY[${Prisma.join(fields)}], NULL) AS fields
    FROM ${identifier(ref.table)} r WHERE ${Prisma.join(matches, " OR ")} ORDER BY r.id FOR UPDATE`;
}

async function stampLinks(tx: Tx, ref: Reference, rows: Link[]) {
  if (!rows.length) return rows;
  const stamped = await tx.$queryRaw<Link[]>`SELECT r.id, saved.fields, md5(to_jsonb(r)::text) AS stamp
    FROM ${identifier(ref.table)} r JOIN jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
      AS saved(id text, fields text[]) ON r.id=saved.id`;
  if (stamped.length !== rows.length) throw new LocationDeletionError(changed);
  return stamped;
}

async function restoreLinks(tx: Tx, locationId: string, ref: Reference, rows: Link[]) {
  if (!rows.length) return;
  const assignments = ref.fields.map(field => Prisma.sql`${identifier(field)} =
    CASE WHEN ${field} = ANY(saved.fields) THEN ${locationId} ELSE r.${identifier(field)} END`);
  const count = await tx.$executeRaw`UPDATE ${identifier(ref.table)} AS r SET ${Prisma.join(assignments)}
    FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS saved(id text, fields text[], stamp text)
    WHERE r.id=saved.id AND md5(to_jsonb(r)::text)=saved.stamp`;
  if (count !== rows.length) throw new LocationDeletionError(changed);
}

// Restoring a League link also restores access. Check the League and roster.
const leagueStamp = Prisma.sql`md5(to_jsonb(g)::text || COALESCE((
  SELECT jsonb_agg(to_jsonb(m) ORDER BY m.id)::text FROM "CommanderLeagueMember" m WHERE m."leagueId"=g.id
), '[]'))`;

export async function captureLocationLinks(tx: Tx, id: string) {
  const links: Record<string, Link[]> = {};
  for (const ref of references) links[ref.table] = await linkedRows(tx, id, ref);
  const leagues = await tx.$queryRaw<League[]>`SELECT l."leagueId", l."addedAt"::text, ${leagueStamp} AS stamp
    FROM "CommanderLeagueLocation" l JOIN "CommanderLeague" g ON g.id=l."leagueId"
    WHERE l."locationId"=${id} ORDER BY g.id FOR UPDATE OF l, g`;
  return async () => {
    for (const ref of references) links[ref.table] = await stampLinks(tx, ref, links[ref.table]);
    return { links, leagues };
  };
}

export async function deleteLocationWithUndo(tx: Tx, access: Access, id: string) {
  const [row] = await tx.$queryRaw<{ location: SavedLocation; protected: boolean }[]>`SELECT to_jsonb(l) AS location,
    (l."systemManaged" OR l.kind <> 'NORMAL' OR l."normalizedName"='unassigned') AS protected
    FROM "InventoryLocation" l WHERE l.id=${id} AND (${access.admin} OR l."ownerPlayerId"=${access.playerId}) FOR UPDATE`;
  if (!row || row.protected) throw new LocationDeletionError("This location is unavailable to delete.");
  const finishLinks = await captureLocationLinks(tx, id);
  await deleteUnusedLocation(tx, id);
  const { links, leagues } = await finishLinks();
  await tx.inventoryAuditLog.create({ data: { changedByUserId: access.actorId, changeType: "location_deleted",
    beforeJson: row.location, afterJson: { deleted: true, id }, reason: "Location deleted." } });
  await tx.$executeRaw`INSERT INTO "UnusedLocationUndo" ("actorId",token,"ownerId",location,links,leagues,"expiresAt")
    VALUES (${access.actorId},${randomUUID()},${row.location.ownerPlayerId},${JSON.stringify(row.location)}::jsonb,
      ${JSON.stringify(links)}::jsonb,${JSON.stringify(leagues)}::jsonb,clock_timestamp()+interval '5 minutes')
    ON CONFLICT ("actorId") DO UPDATE SET token=excluded.token,"ownerId"=excluded."ownerId",location=excluded.location,
      links=excluded.links,leagues=excluded.leagues,"expiresAt"=excluded."expiresAt"`;
}

export async function latestDeletedLocation(db: PrismaClient, access: Access) {
  const [receipt] = await db.$queryRaw<{token: string; name: string; remainingMs: number}[]>`
    SELECT token, location->>'name' AS name,
      GREATEST(0,EXTRACT(EPOCH FROM ("expiresAt"-clock_timestamp()))*1000)::int AS "remainingMs"
    FROM "UnusedLocationUndo" WHERE "actorId"=${access.actorId} AND (${access.admin} OR "ownerId"=${access.playerId})
      AND "expiresAt">clock_timestamp()`;
  return receipt ?? null;
}

export async function restoreRemovedLocation(tx: Tx, { location, links, leagues }: RemovedLocation) {
  if (location.parentLocationId) {
    const parent = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "InventoryLocation" WHERE id=${location.parentLocationId}
      AND "ownerPlayerId"=${location.ownerPlayerId} AND active AND kind='NORMAL' AND NOT "systemManaged"
      AND "normalizedName"<>'unassigned' FOR SHARE`;
    if (!parent.length) throw new LocationDeletionError("The original parent is unavailable.");
  }
  const inserted = await tx.$executeRaw`INSERT INTO "InventoryLocation"
    SELECT * FROM jsonb_populate_record(NULL::"InventoryLocation", ${JSON.stringify(location)}::jsonb)
    ON CONFLICT DO NOTHING`;
  if (!inserted) throw new LocationDeletionError("A location already uses the original name or ID.");
  for (const ref of references) await restoreLinks(tx, location.id, ref, links[ref.table]);
  for (const league of leagues) {
    const count = await tx.$executeRaw`INSERT INTO "CommanderLeagueLocation" ("locationId","leagueId","addedAt")
      SELECT ${location.id},g.id,${league.addedAt}::timestamp FROM "CommanderLeague" g
      WHERE g.id=${league.leagueId} AND ${leagueStamp}=${league.stamp} FOR SHARE OF g`;
    if (count !== 1) throw new LocationDeletionError(changed);
  }
}

export async function restoreUnusedLocation(tx: Tx, access: Access, token: string) {
  const [receipt] = await tx.$queryRaw<RemovedLocation[]>`SELECT location, links, leagues FROM "UnusedLocationUndo"
    WHERE "actorId"=${access.actorId} AND token=${token} AND (${access.admin} OR "ownerId"=${access.playerId})
      AND "expiresAt">clock_timestamp() FOR UPDATE`;
  if (!receipt) throw new LocationDeletionError(unavailable);
  await restoreRemovedLocation(tx, receipt);
  const { location } = receipt;
  await tx.inventoryAuditLog.create({ data: { changedByUserId: access.actorId, changeType: "location_delete_undone",
    beforeJson: { deleted: true, id: location.id }, afterJson: location, reason: "Undo location deletion." } });
  await tx.$executeRaw`DELETE FROM "UnusedLocationUndo" WHERE "actorId"=${access.actorId} AND token=${token}`;
  return location.id;
}
