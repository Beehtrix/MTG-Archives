// Run on the named, disposable local database with no existing real users.
// The dataset is retained for serial web timings. It can be extended from the
// small to the design-size fixture without changing earlier rows.
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { PrismaClient } from "@prisma/client";
import { buildInventoryWhereFromFilters, parseInventoryFilters } from "../../lib/inventory-filters";
import { buildPublicInventoryWhere } from "../../lib/public-collection";
import { readInventoryGroupPageInApplication } from "../../lib/read-inventory-group-page";
import { readInventorySqlPage } from "../../lib/inventory-sql-page";

const url = new URL(process.env.DATABASE_URL!);
assert.equal(url.hostname, "127.0.0.1");
assert.ok(["/inventory_group_page_fixture", "/inventory_group_page_small", "/inventory_grouped_1111", "/inventory_price_1111"].includes(url.pathname));
const priceFixture = url.pathname === "/inventory_price_1111";
const displayMode = priceFixture || url.pathname === "/inventory_grouped_1111" ? "grouped" : "exact";
const db = new PrismaClient();
const size = Number(process.argv[2]);
assert.ok([10000, 100000].includes(size));
const prefix = "inventory-scale-1111-", owner = prefix + "owner";
async function main() {
  assert.equal(await db.user.count({ where: { NOT: { id: owner } } }), 0);
  const start = await db.inventoryItem.count();
  assert.ok([0, 10000, 100000].includes(start) && start <= size);
  if (!start) {
    await db.player.create({ data: { id: owner, name: owner, displayName: "Inventory scale fixture" } });
    await db.user.create({ data: { id: owner, username: owner, displayName: "Inventory scale fixture", playerId: owner,
      passwordHash: "disabled-fixture", inventoryDefaultVisibility: "PUBLIC" } });
  }
  await db.$executeRaw`INSERT INTO "Card" (id, name, "setCode", "collectorNumber", rarity, "typeLine")
    SELECT ${prefix} || n, 'Scale card ' || CASE WHEN ${displayMode}::text = 'grouped' THEN (n + 1) / 2 ELSE n END, CASE WHEN n % 2 = 1 THEN 'aaa' ELSE 'bbb' END,
      n::text, 'common', 'Artifact' FROM generate_series(1, ${size / 4}::int) n ON CONFLICT (id) DO NOTHING`;
  if (priceFixture) {
    // Paired printings have independent prices. Cover missing prices, alternate
    // currencies and per-finish Scryfall fallback in the same account.
    await db.$executeRaw`UPDATE "Card" c SET prices = jsonb_build_object(
      'usd', CASE WHEN n % 9 = 0 THEN NULL ELSE (n % 113 + 0.31)::text END,
      'usd_foil', CASE WHEN n % 7 = 0 THEN NULL ELSE (n % 37 + 0.75)::text END,
      'mtgjson', CASE WHEN n % 3 = 0 THEN jsonb_build_object('cardmarket', jsonb_build_object(
        'normal', jsonb_build_object('retail', jsonb_build_object('EUR', n % 43 + 0.5)),
        'foil', jsonb_build_object('market', jsonb_build_object('EUR', n % 31 + 0.25)))) ELSE '{}'::jsonb END)
      FROM generate_series(${start / 4 + 1}::int, ${size / 4}::int) n WHERE c.id = ${prefix} || n`;
  }
  await db.$executeRaw`INSERT INTO "InventoryItem" (id, "cardId", "currentOwnerId", quantity, condition, language, "updatedAt", "foilStatus")
    SELECT ${prefix} || n, ${prefix} || ((n - 1) / 4 + 1), ${owner}, 1 + (n % 2), 'NM', 'EN', now(),
      CASE WHEN ${priceFixture} AND n % 4 = 0 THEN 'FOIL' ELSE 'NONFOIL' END::"FoilStatus"
    FROM generate_series(${start + 1}::int, ${size}::int) n`;
  await db.$executeRaw`ANALYZE "InventoryItem"`;
  await db.$executeRaw`ANALYZE "Card"`;
  for (const grouping of ["printing", "public"] as const) {
    const cases = priceFixture
      ? [["priceUsd", ""], ["preferredPriceLabel", ""], ["cardName", ""]]
      : [["cardName", ""], ["quantity", ""], ["cardName", "card 10"]];
    for (const [sort, name] of cases) {
      const range = priceFixture && sort === "cardName" ? { priceMin: "10", priceMax: "20" } : {};
      const preferredProvider = sort === "preferredPriceLabel" ? "cardmarket" : "scryfall";
      const filters = parseInventoryFilters({ cardName: name, ...range });
      const where = grouping === "public" ? buildPublicInventoryWhere({ cardName: name })
        : buildInventoryWhereFromFilters(filters, { playerId: owner });
      const options = { grouping, where, filters, displayMode, sort, preferredProvider, direction: "asc", skip: 0, take: 50 } as const;
      for (const [reader, fn] of [["application", readInventoryGroupPageInApplication], ["sql", readInventorySqlPage]] as const) {
        const times: number[] = [];
        let groups = 0, firstMs = 0;
        for (let n = 0; n < 4; n++) {
          const before = performance.now();
          const result = await fn(db, options);
          assert.ok(result);
          assert.equal(result.groups.length, Math.min(result.totalGroups, 50));
          if (!name && !range.priceMin) {
            assert.equal(result.totalCopies, size * 1.5);
            assert.equal(result.totalGroups, size / (displayMode === "grouped" && !priceFixture ? 8 : 4));
            if (displayMode === "grouped") assert.ok(result.groups.every(group => group.cardIds?.length === 2));
          }
          const elapsed = Math.round(performance.now() - before);
          if (n) times.push(elapsed);
          else firstMs = elapsed;
          groups = result.totalGroups;
        }
        console.log(JSON.stringify({ size, copies: size * 1.5, displayMode, grouping, sort, name, preferredProvider, range, reader, groups, firstMs, ms: times, median: [...times].sort((a,b) => a-b)[1] }));
      }
    }
  }
}
main().finally(() => db.$disconnect()).catch(error => { console.error(error); process.exitCode = 1; });
