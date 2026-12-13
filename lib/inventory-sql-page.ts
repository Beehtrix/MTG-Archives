import { Prisma, type PrismaClient, type FoilStatus } from "@prisma/client";
import type { InventoryFilters } from "./inventory-filters";
import { inventorySqlWhere } from "./inventory-sql-where";
import { readInventoryOwnerPage, unfilteredPrintingOwner } from "./inventory-owner-page";

type PageGroup = {
  cardId: string; foilStatus: FoilStatus; currentOwnerId?: string; condition?: string; language?: string;
  cardIds?: string[]; _sum: { quantity: number }; _count: { _all: number };
};

export type InventoryGroupPage = { groups: PageGroup[]; totalCopies: number; totalGroups: number; firstName: string | null };
type Db = Pick<PrismaClient, "$queryRaw">;

// Keep the ICU order used by the ordinary application comparator. If this
// PostgreSQL build has no ICU, its existing application-side sort still works.
const natural = Prisma.sql`COLLATE "inventory_natural_order"`;
export async function readInventorySqlPage(db: Db, options: {
  where: Prisma.InventoryItemWhereInput; filters: InventoryFilters; displayMode: "exact" | "grouped";
  grouping: "printing" | "owner" | "public"; sort: string; direction: "asc" | "desc"; skip: number; take: number;
}): Promise<InventoryGroupPage | null> {
  const { where, filters, grouping, sort, direction, skip, take } = options;
  if (options.displayMode !== "exact" || !["cardName", "quantity", "setCode", "releasedAt"].includes(sort)
      || !Number.isSafeInteger(skip) || skip < 0 || !Number.isSafeInteger(take) || take < 1 || take > 250
      || filters.colors.length || filters.colorIdentity.length || filters.keyword
      || filters.priceMin !== undefined || filters.priceMax !== undefined) return null;
  const predicate = inventorySqlWhere(where);
  if (!predicate) return null;
  const [capability] = await db.$queryRaw<{ available: boolean }[]>`SELECT to_regcollation('inventory_natural_order') IS NOT NULL AS available`;
  if (!capability.available) return null;
  if (options.displayMode === "exact" && grouping === "printing" && (sort === "cardName" || sort === "quantity")
      && filters.priceMin === undefined && filters.priceMax === undefined) {
    const owner = unfilteredPrintingOwner(where);
    if (owner !== null) {
      const page = await readInventoryOwnerPage(db, owner, sort, direction, skip, take);
      if (page) return page;
    }
  }
  const keys = [Prisma.sql`i."cardId"`, Prisma.sql`i."foilStatus"`];
  if (grouping === "owner") keys.push(Prisma.sql`i."currentOwnerId"`);
  if (grouping !== "printing") keys.push(Prisma.sql`i.condition`, Prisma.sql`i.language`);
  const owner = grouping === "owner" ? Prisma.sql`g."currentOwnerId"` : Prisma.sql`NULL::text`;
  const condition = grouping !== "printing" ? Prisma.sql`g.condition` : Prisma.sql`NULL::text`;
  const language = grouping !== "printing" ? Prisma.sql`g.language` : Prisma.sql`NULL::text`;
  const order = sort === "quantity" ? Prisma.sql`g.copies` : sort === "releasedAt" ? Prisma.sql`c."releasedAt"`
    : sort === "setCode" ? Prisma.sql`c."setCode" ${natural}` : Prisma.sql`c.name ${natural}`;
  const dir = direction === "desc" ? Prisma.sql`DESC` : Prisma.sql`ASC`;
  const identity = Prisma.sql`array_to_json(ARRAY[g."foilStatus"::text, ${owner}, ${condition}, ${language}])::text ${natural}`;
  const rows = await db.$queryRaw<{
    totalGroups: bigint; totalCopies: bigint; cardId: string | null; name: string | null; foilStatus: FoilStatus;
    ownerId: string | null; condition: string | null; language: string | null; copies: bigint; lots: bigint;
  }[]>`
    WITH grouped AS MATERIALIZED (
      SELECT ${Prisma.join(keys)}, SUM(i.quantity)::bigint AS copies, COUNT(*) AS lots
      FROM "InventoryItem" i
      LEFT JOIN "Card" c ON c.id = i."cardId"
      LEFT JOIN "InventoryLocation" l ON l.id = i."locationId"
      LEFT JOIN "Deck" d ON d.id = l."deckId"
      LEFT JOIN "User" du ON du.id = d."ownerUserId"
      WHERE ${predicate}
      GROUP BY ${Prisma.join(keys)}
    )
    SELECT totals.*, p.* FROM (
      SELECT COUNT(*) AS "totalGroups", COALESCE(SUM(copies), 0)::bigint AS "totalCopies" FROM grouped
    ) totals LEFT JOIN LATERAL (
      SELECT g."cardId", g."foilStatus", ${owner} AS "ownerId", ${condition} AS condition, ${language} AS language,
             g.copies, g.lots, c.name, ${order} AS "primaryOrder", ${identity} AS "identityOrder"
      FROM grouped g JOIN "Card" c ON c.id = g."cardId"
      ORDER BY ${order} ${dir} NULLS LAST, g."cardId" ${natural},
               ${identity},
               g."cardId", ${owner}, g."foilStatus", ${condition}, ${language}
      LIMIT ${take} OFFSET ${skip}
    ) p ON true
    ORDER BY p."primaryOrder" ${dir} NULLS LAST, p."cardId" ${natural}, p."identityOrder",
             p."cardId", p."ownerId", p."foilStatus", p.condition, p.language`;
  return {
    groups: rows.flatMap(row => row.cardId === null ? [] : [{
      cardId: row.cardId, foilStatus: row.foilStatus, currentOwnerId: row.ownerId ?? undefined,
      condition: row.condition ?? undefined, language: row.language ?? undefined,
      _sum: { quantity: Number(row.copies) }, _count: { _all: Number(row.lots) },
    }]),
    totalGroups: Number(rows[0].totalGroups), totalCopies: Number(rows[0].totalCopies), firstName: rows[0].name,
  };
}
