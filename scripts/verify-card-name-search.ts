import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { cardNameContains } from "../lib/card-name-search";
import { searchLocalCardCatalog } from "../lib/local-card-search";

async function main() {
  const address = new URL(process.env.DATABASE_URL ?? "");
  if (!["localhost", "127.0.0.1", "mtg-search-db"].includes(address.hostname) ||
      !["/import_integrity", "/search_1161"].includes(address.pathname)) throw Error("Search fixture database required.");
  const db = new PrismaClient();
  try {
    await db.$transaction(async tx => {
      const prefix = randomUUID();
      const card = await tx.card.create({ data: { name: prefix + " Éowyn // Back", typeLine: "Creature",
        cardFaces: [{name: "Éowyn"}, {name: prefix + " Réserve_7%"}],
        setCode: "tst", collectorNumber: "1161", rarity: "rare" } });
      const matches = async (q: string) => (await tx.card.findMany({
        where: { id: card.id, ...cardNameContains(q) }, select: { id: true },
      })).length;
      assert.equal(await matches("eowyn"), 1);
      assert.equal(await matches("reserve_7%"), 1);
      assert.equal(await matches("reserve_8%"), 0);
      assert.deepEqual((await searchLocalCardCatalog(tx, { query: prefix + " Reserve_7%", setCode: "", limit: 8, includeFaceNames: true })).map(row => row.id), [card.id]);
      await tx.card.update({ where: { id: card.id }, data: { name: prefix + " New", cardFaces: [] } });
      assert.equal(await matches("eowyn"), 0);
      assert.equal(await matches("reserve_7%"), 0);
      assert.equal(await matches("_"), 0);
      assert.equal(await matches("%"), 0);
      assert.equal(await matches(prefix + " new"), 1);
      await tx.card.delete({ where: { id: card.id } });
    });
  } finally { await db.$disconnect(); }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
