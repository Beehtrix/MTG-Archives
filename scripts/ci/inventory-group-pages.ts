import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { buildInventoryWhereFromFilters, parseInventoryFilters } from "../../lib/inventory-filters";
import { readInventoryGroupPage, readInventoryGroupPageInApplication } from "../../lib/read-inventory-group-page";
import { readInventorySqlPage } from "../../lib/inventory-sql-page";
import { buildPublicInventoryWhere } from "../../lib/public-collection";

const url = new URL(process.env.DATABASE_URL!);
assert.equal(url.hostname, "127.0.0.1");
assert.ok(["/inventory_group_page_fixture", "/inventory_delete_fixture"].includes(url.pathname));
const db = new PrismaClient(), prefix = "page-" + randomUUID();
const players = ["public", "private", "inactive"].map(suffix => prefix + suffix);
type Options = Parameters<typeof readInventorySqlPage>[1];
async function compare(options: Options) {
  const bounded = await readInventorySqlPage(db, options);
  assert.ok(bounded, "Expected a SQL page");
  const legacy = await readInventoryGroupPageInApplication(db, options);
  const keys = (page: typeof legacy) => page.groups.map(g => [g.cardId, g.foilStatus, g.currentOwnerId, g.condition, g.language, g._sum.quantity, g._count._all]);
  assert.deepEqual(keys(bounded), keys(legacy));
  assert.deepEqual([bounded.totalGroups, bounded.totalCopies, bounded.firstName], [legacy.totalGroups, legacy.totalCopies, legacy.firstName]);
  return bounded;
}

async function main() {
  for (const [i, id] of players.entries()) {
    await db.player.create({ data: { id, name: id, displayName: id } });
    await db.user.create({ data: { id, username: id, displayName: id, playerId: id, passwordHash: "fixture",
      isActive: i !== 2, inventoryDefaultVisibility: i === 0 ? "PUBLIC" : "PRIVATE", deckDefaultVisibility: "PUBLIC" } });
  }
  const names = ["Land 20", "Land 2", "?lan", "elan", "A % _", "Private only"];
  const cards = await Promise.all(names.map((name, i) => db.card.create({ data: { id: prefix + i,
    name, setCode: i % 2 ? "bb" : "aa", collectorNumber: String(i), rarity: "common", typeLine: "Land" } })));
  const add = async (player: string, card: number, n: number, visibility: "PUBLIC" | "PRIVATE" | "INHERIT", active = true, deck = false) => {
    const storage = deck ? await db.deck.create({ data: { ownerUserId: player, name: prefix, visibility: "INHERIT" } }) : null;
    const tag = randomUUID();
    const location = await db.inventoryLocation.create({ data: { name: tag, normalizedName: tag, ownerPlayerId: player,
      visibility, active, kind: deck ? "DECK" : "NORMAL", deckId: storage?.id } });
    for (const condition of ["NM", "LP"]) await db.inventoryItem.create({ data: {
      quantity: n, currentOwnerId: player, cardId: cards[card].id, locationId: location.id, condition,
      foilStatus: n % 2 === 0 ? "FOIL" : "NONFOIL",
    } });
  };
  for (let i = 0; i < 5; i++) await add(players[0], i, i + 1, "INHERIT");
  await add(players[0], 0, 2, "PUBLIC", true, true);
  await add(players[0], 5, 10, "PRIVATE");
  await add(players[0], 5, 10, "PUBLIC", false);
  await add(players[1], 5, 10, "INHERIT");
  await add(players[1], 2, 3, "PUBLIC");
  await add(players[2], 5, 10, "PUBLIC");
  let compared = 0;
  for (const grouping of ["owner", "printing", "public"] as const) {
    for (const search of ["", "land", "?lan", "absent-name"]) {
      const filters = parseInventoryFilters({ cardName: search });
      const where = grouping === "public" ? buildPublicInventoryWhere({ owner: players, cardName: search })
        : buildInventoryWhereFromFilters(filters, { adminModeActive: grouping === "owner", playerId: players[0] });
      const scope = { AND: [where, { currentOwnerId: { in: players } }] };
      for (const sort of ["cardName", "quantity", "setCode", "releasedAt"]) {
        for (const direction of ["asc", "desc"] as const) {
          for (const skip of [0, 2, 100]) {
            const result = await compare({ where: scope, filters, grouping, displayMode: "exact", sort, direction, skip, take: 2 });
            if (grouping === "public") assert.ok(result.groups.every(g => g.cardId !== cards[5].id));
            compared++;
          }
        }
      }
    }
  }
  await db.card.update({where: {id: cards[0].id}, data: {colors: ["w", "G", "G"], colorIdentity: ["WG"]}});
  await db.card.update({where: {id: cards[1].id}, data: {colors: [], colorIdentity: "W, U",
    cardFaces: [{colors: [], colorIndicator: null, color_indicator: ["U"]}, {colors: ["R"]}]}});
  await db.card.update({where: {id: cards[2].id}, data: {colors: "['R', 'G']", colorIdentity: []}});
  await db.card.update({where: {id: cards[3].id}, data: {colors: ["C"], colorIdentity: ["C"],
    cardFaces: [{colors: ["B"], color_indicator: ["R"]}]}});
  for (const mode of ["any", "exact", "include", "atLeast", "atMost"]) {
    for (const params of [{colors: "WG", colorMode: mode}, {colorIdentity: "C", colorIdentityMode: mode},
      {colors: "CU", colorMode: mode, colorIdentity: "WU", colorIdentityMode: mode}]) {
      const filters = parseInventoryFilters(params);
      for (const grouping of ["printing", "owner", "public"] as const) {
        const where = grouping === "public" ? buildPublicInventoryWhere({owner: players}) :
          buildInventoryWhereFromFilters(filters, {adminModeActive: grouping === "owner", playerId: players[0]});
        await compare({where: {AND: [where, {currentOwnerId: {in: players}}]}, filters, grouping,
          displayMode: "exact", sort: "quantity", direction: "desc", take: 2, skip: 0});
      }
    }
  }
  // The established JS interpretation handles unusual legacy arrays. Only
  // eligible rows under the requested color dimension should cause fallback.
  await db.card.update({where: {id: cards[5].id}, data: {colorIdentity: [["R"]]}});
  const legacyOptions: Options = { where: {cardId: cards[5].id}, filters: parseInventoryFilters({colorIdentity:"R"}),
    grouping:"printing", displayMode:"exact", sort:"cardName", direction:"asc", take:2, skip:0 };
  assert.equal(await readInventorySqlPage(db, legacyOptions), null);
  assert.deepEqual(await readInventoryGroupPage(db, legacyOptions), await readInventoryGroupPageInApplication(db, legacyOptions));
  await compare({...legacyOptions, where:{AND:[legacyOptions.where,buildPublicInventoryWhere({owner:players})]}});
  await compare({...legacyOptions, filters:parseInventoryFilters({colors:"C"})});
  const options: Options = { where: {}, filters: parseInventoryFilters({}), grouping: "owner", displayMode: "exact", sort: "cardName", direction: "asc", skip: 0, take: 10 };
  assert.equal(await readInventorySqlPage(db, { ...options, where: { AND: [{ seasonCopy: { is: null } }] } }), null);
  assert.equal(await readInventorySqlPage(db, { ...options, displayMode: "grouped" }), null);
  assert.equal(await readInventorySqlPage(db, { ...options, filters: parseInventoryFilters({ priceMin: "3" }) }), null);
  console.log(`${compared} SQL pages matched the established results, copy totals and ordering under owner, admin and public scopes.`);
}
main().finally(async () => {
  await db.inventoryItem.deleteMany({ where: { currentOwnerId: { in: players } } });
  await db.inventoryLocation.deleteMany({ where: { ownerPlayerId: { in: players } } });
  await db.user.deleteMany({ where: { id: { in: players } } });
  await db.player.deleteMany({ where: { id: { in: players } } });
  await db.card.deleteMany({ where: { id: { startsWith: prefix } } });
  await db.$disconnect();
}).catch(error => { console.error(error); process.exitCode = 1; });
