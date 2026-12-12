import type { Prisma, PrismaClient } from "@prisma/client";
import { readInventorySqlPage, type InventoryGroupPage } from "./inventory-sql-page";
import { inventoryCardMatchesPostFilters } from "./inventory-filters";
import { isInventoryLocationSort, enrichInventoryGroupsForLocationSort } from "./inventory-sort";
import { enrichInventoryGroupsForFactSort } from "./inventory-sort-enrichment";
import { inventorySortMetadataSelect } from "./inventory-sort-metadata";
import { prepareInventoryPageGroups } from "./inventory-page-groups";

type Options = Parameters<typeof readInventorySqlPage>[1] & { preferredProvider?: string | null };

export async function readInventoryGroupPage(db: PrismaClient, options: Options): Promise<InventoryGroupPage> {
  const page = await readInventorySqlPage(db, options);
  if (page) return page;
  return readInventoryGroupPageInApplication(db, options);
}

// Advanced filters and sorts that depend on application metadata retain their
// existing semantics. Filter and group the complete selection before slicing.
export async function readInventoryGroupPageInApplication(db: PrismaClient, options: Options): Promise<InventoryGroupPage> {
  const { where, displayMode, grouping, filters, sort, direction, skip, take, preferredProvider } = options;
  const keyFields: Prisma.InventoryItemScalarFieldEnum[] = ["cardId", "foilStatus"];
  if (displayMode === "exact" && grouping !== "printing") {
    if (grouping === "owner") keyFields.unshift("currentOwnerId");
    keyFields.push("condition", "language");
  }
  const orderBy = [
    { cardId: "asc" as const },
    ...(keyFields.includes("currentOwnerId") ? [{ currentOwnerId: "asc" as const }] : []),
    { foilStatus: "asc" as const },
    ...(keyFields.includes("condition") ? [{ condition: "asc" as const }, { language: "asc" as const }] : []),
  ];
  const groups = await db.inventoryItem.groupBy({
    by: keyFields, where, _sum: { quantity: true }, _count: { _all: true },
    orderBy,
  });
  const located = isInventoryLocationSort(sort)
    ? await enrichInventoryGroupsForLocationSort(db, groups, where, keyFields) : groups;
  const sortable = await enrichInventoryGroupsForFactSort(db, located, where, keyFields, sort, grouping === "public");
  const cards = await db.card.findMany({
    where: { id: { in: Array.from(new Set(sortable.map(group => group.cardId))) } },
    select: inventorySortMetadataSelect(sort, filters),
  });
  const byId = new Map(cards.map(card => [card.id, card]));
  const matching = sortable.filter(group => inventoryCardMatchesPostFilters(byId.get(group.cardId), filters, group.foilStatus));
  const { sortedGroups } = prepareInventoryPageGroups(matching, byId, displayMode, sort, direction, preferredProvider);
  const pageGroups = sortedGroups.slice(skip, skip + take);
  return {
    groups: pageGroups,
    totalGroups: sortedGroups.length,
    totalCopies: matching.reduce((sum, group) => sum + (group._sum.quantity ?? 0), 0),
    firstName: byId.get(pageGroups[0]?.cardId)?.name ?? null,
  };
}
