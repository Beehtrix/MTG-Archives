import { Prisma } from "@prisma/client";
import { matchesColors, type InventoryFilters } from "./inventory-filters";

const colors = ["W", "U", "B", "R", "G"];
const colorSets = Array.from({ length: 32 }, (_, mask) =>
  colors.filter((_, index) => (mask & (1 << index)) !== 0),
);

export function inventorySqlColorFilter(filters: InventoryFilters) {
  const predicates: Prisma.Sql[] = [];
  const unknown: Prisma.Sql[] = [];
  for (const [column, selected, mode] of [
    [Prisma.sql`c."inventoryColorMask"`, filters.colors, filters.colorMode],
    [Prisma.sql`c."inventoryIdentityMask"`, filters.colorIdentity, filters.colorIdentityMode],
  ] as const) {
    if (!selected.length) continue;
    const masks = colorSets.flatMap((actual, mask) => matchesColors(actual, selected, mode) ? [mask] : []);
    // Include the sentinel in the scoped query so its presence and totals are
    // observed in the same snapshot. The caller can then use the JS evaluator.
    predicates.push(Prisma.sql`${column} IN (${Prisma.join([-1, ...masks])})`);
    unknown.push(Prisma.sql`${column} = -1`);
  }
  if (!predicates.length) return null;
  return { predicate: Prisma.join(predicates, " AND "), unknown: Prisma.join(unknown, " OR ") };
}
