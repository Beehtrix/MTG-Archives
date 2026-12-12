import { Prisma } from "@prisma/client";

export class InventoryDeleteUndoError extends Error {}

type Tx = Prisma.TransactionClient;

// These nullable foreign keys are detached by PostgreSQL when a lot is deleted.
// The two legacy Trade columns may both point to the same lot.
const references = [
  { table: "InventoryAuditLog", columns: ["inventoryItemId"] },
  { table: "ImportBatchItem", columns: ["inventoryItemId"] },
  { table: "TradeWishlistItem", columns: ["targetInventoryItemId"] },
  { table: "Trade", columns: ["offeredInventoryItemId", "requestedInventoryItemId"] },
  { table: "TradeLine", columns: ["inventoryItemId"] },
] as const;
type Link = { id: string; stamp: string; slots: string[]; targets?: Record<string, string> };
export type DetachedLinks = Record<string, Link[]>;

// Identifiers come only from the static table above. Values use bound parameters.
const identifier = (name: string) => Prisma.raw('"' + name + '"');

export async function captureInventoryLinks(tx: Tx, items: string | string[]) {
  const itemIds = typeof items === "string" ? [items] : items;
  const links: DetachedLinks = {};
  for (const { table, columns } of references) {
    const match = columns.map(name => Prisma.sql`r.${identifier(name)} = ANY(${itemIds}::text[])`);
    const slots = columns.map((name, i) => Prisma.sql`CASE WHEN ${match[i]} THEN ${name}::text END`);
    const targets = columns.map(name => Prisma.sql`${name}::text, r.${identifier(name)}`);
    const after = columns.map((name, i) => Prisma.sql`${name}::text, CASE WHEN ${match[i]} THEN NULL ELSE r.${identifier(name)} END`);
    links[table] = await tx.$queryRaw<Link[]>(Prisma.sql`
      SELECT id, array_remove(ARRAY[${Prisma.join(slots)}], NULL) AS slots, jsonb_build_object(${Prisma.join(targets)}) AS targets,
        md5((to_jsonb(r) || jsonb_build_object(${Prisma.join(after)}))::text) AS stamp
      FROM ${identifier(table)} r WHERE ${Prisma.join(match, " OR ")} ORDER BY id FOR UPDATE`);
  }
  return links;
}

export async function restoreInventoryLinks(tx: Tx, legacyLotId: string | null, links: DetachedLinks) {
  for (const { table, columns } of references) {
    const saved = links[table];
    if (!saved.length) continue;
    const changes = columns.map(name =>
      Prisma.sql`${identifier(name)} = CASE WHEN ${name}::text = ANY(saved.slots) THEN COALESCE(saved.targets->>${name}::text, ${legacyLotId}::text) ELSE r.${identifier(name)} END`);
    const count = await tx.$executeRaw(Prisma.sql`
      UPDATE ${identifier(table)} r SET ${Prisma.join(changes)}
      FROM jsonb_to_recordset(${JSON.stringify(saved)}::jsonb) AS saved(id text, stamp text, slots text[], targets jsonb)
      WHERE r.id=saved.id AND md5(to_jsonb(r)::text)=saved.stamp`);
    if (count !== saved.length) throw new InventoryDeleteUndoError("A record linked to this lot changed after deletion.");
  }
}
