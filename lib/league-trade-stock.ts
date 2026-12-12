import { cardNameContains } from "./card-name-search";
import type { Prisma } from "@prisma/client";
import type { LeagueInventoryScope } from "./league-inventory-scope";
import { toTradeBuilderItem } from "./trade-builder-item";
import { prisma } from "./prisma";

export async function leagueTradeStock(
  season: LeagueInventoryScope,
  month: number,
  ownerId: string,
  filter: { copyId: string } | { query: string } | { names: string[] },
  preferredPriceProvider?: string | null,
) {
  if ("names" in filter && !filter.names.length) return [];
  const spent = { month, acceptedAt: { not: null }, cancelledAt: null };
  const card: Prisma.CardWhereInput =
    "query" in filter
      ? {
          OR: [
            cardNameContains(filter.query),
            { setCode: { equals: filter.query, mode: "insensitive" } },
            { collectorNumber: filter.query },
          ],
        }
      : "names" in filter
        ? { name: { in: filter.names, mode: "insensitive" } }
        : {};
  const copies = await prisma.leagueOpeningCopy.findMany({
    where: {
      leagueId: season.id,
      ...("copyId" in filter ? { id: filter.copyId } : {}),
      inventoryItem: {
        AND: [season.where, { currentOwnerId: ownerId, quantity: 1, card }],
      },
      offers: { none: spent },
      requests: { none: spent },
    },
    include: {
      inventoryItem: {
        include: { card: true, location: { select: { name: true } } },
      },
    },
    orderBy: [{ inventoryItem: { card: { name: "asc" } } }, { id: "asc" }],
    take: 30,
  });
  return copies.map((copy) => ({
    ...toTradeBuilderItem(copy.inventoryItem, preferredPriceProvider),
    id: copy.id,
    locationName: `${copy.inventoryItem.location?.name ?? "League"} · Copy ${copy.id.slice(-6)}`,
  }));
}
