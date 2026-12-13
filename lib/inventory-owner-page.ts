import { Prisma, type FoilStatus, type PrismaClient } from "@prisma/client";
import type { InventoryGroupPage } from "./inventory-sql-page";

export function unfilteredPrintingOwner(where: Prisma.InventoryItemWhereInput): string | null {
  const quantity = where.quantity;
  if (Object.keys(where).length !== 2 || typeof where.currentOwnerId !== "string" ||
      !quantity || typeof quantity !== "object" || Object.keys(quantity).length !== 1 ||
      quantity.gt !== 0) return null;
  return where.currentOwnerId;
}

type Row = { copies: bigint; groups: bigint; name: string | null; card_id: string | null;
  finish: FoilStatus; group_copies: bigint; lots: bigint };

export async function readInventoryOwnerPage(db: Pick<PrismaClient, "$queryRaw">, owner: string,
  sort: "cardName" | "quantity", direction: "asc" | "desc", skip: number, take: number): Promise<InventoryGroupPage | null> {
  const order = direction === "asc" ? Prisma.sql`ASC` : Prisma.sql`DESC`;
  const key = sort === "quantity" ? Prisma.sql`copies` : Prisma.sql`name COLLATE inventory_natural_order`;
  // A clean page only reads the index. The freshness predicates and page
  // rows share one snapshot even if a stock change commits during the read.
  const read = () => db.$queryRaw<Row[]>`
    SELECT o.copies, o.groups, p.* FROM inventory_page_owner o
    LEFT JOIN LATERAL (
      SELECT name,card_id,finish,finish_order,copies AS group_copies,lots,${key} AS sort_key
      FROM inventory_page_printing WHERE owner_id=${owner} AND indexable AND o.groups>${skip}
      ORDER BY sort_key ${order},card_id COLLATE inventory_natural_order,
        finish_order,card_id LIMIT ${take} OFFSET ${skip}
    ) p ON true
    WHERE o.owner_id=${owner}
      AND o.generation=coalesce((SELECT generation FROM inventory_page_catalog WHERE singleton),0)
      AND NOT EXISTS (SELECT FROM inventory_page_dirty WHERE owner_id=${owner})
      AND NOT EXISTS (SELECT FROM inventory_page_printing WHERE owner_id=${owner} AND NOT indexable)
    ORDER BY p.sort_key ${order},p.card_id COLLATE inventory_natural_order,
      p.finish_order,p.card_id`;
  let rows = await read();
  if (!rows.length) {
    await db.$queryRaw`SELECT inventory_page_refresh(${owner}) IS NULL AS attempted`;
    rows = await read();
    if (!rows.length) return null;
  }
  return {
    groups: rows.flatMap(r => r.card_id === null ? [] : [{
      cardId: r.card_id, foilStatus: r.finish, _sum: { quantity: Number(r.group_copies) }, _count: { _all: Number(r.lots) },
    }]),
    totalCopies: Number(rows[0].copies), totalGroups: Number(rows[0].groups), firstName: rows[0].name,
  };
}
