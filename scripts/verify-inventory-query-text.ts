import { readInventorySqlPage } from "../lib/inventory-sql-page";
import { parseInventoryFilters } from "../lib/inventory-filters";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";
import { compileLocalScryfallQuery, constrainInventoryWhereToScryfallQuery } from "../lib/inventory-scryfall-query";

async function main() {
  const url = new URL(process.env.DATABASE_URL || "http://invalid");
  if (process.env.MTG_LOCAL_PILOT_TEST !== "1" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
    || !["/import_integrity", "/inventory_query_1192"].includes(url.pathname))
    throw new Error("Use an isolated query-text or import CI database.");
  const db = new PrismaClient();
  const rollback = new Error("ROLLBACK_QUERY_FIXTURES");
  try {
    await db.$transaction(async tx => {
      const tag = randomUUID();
      const owner = await tx.player.create({data: {name: tag, displayName: tag}});
      const peer = await tx.player.create({data: {name: tag+"-peer", displayName: tag+"-peer"}});
      const base = {name: "Quiet Artifact", setCode: "tst", collectorNumber: "1", typeLine: "Artifact", rarity: "common"};
      const cards = await Promise.all([
        tx.card.create({data: {...base, printedText: "Printed flying. Draw one card.", colors: ["r"], rawScryfallJson: {flavor_text: "A quiet relic."}}}),
        tx.card.create({data: {...base, cardFaces: [{name:"Hidden Face", oracleText:"Flying over water."}],
          rawScryfallJson: {card_faces:[{name:"Ignored Face",oracle_text:"Ignored oracle"}]}}}),
        tx.card.create({data: {...base, rawScryfallJson: {card_faces:[{oracle_text:"Legacy_100% flying"}]}}}),
        tx.card.create({data: {...base, oracleText: "Reach. Draw\na card.", cardFaces: [],
          rawScryfallJson: {card_faces:[{name:"Ignored Face"}]}}}),
      ]);
      for (const card of cards) await tx.inventoryItem.create({data: {currentOwnerId: owner.id, cardId: card.id, quantity: 1, condition: "NM"}});
      const foreign = await tx.card.create({data: {...base, oracleText: "Flying"}});
      await tx.inventoryItem.create({data: {currentOwnerId: peer.id, cardId: foreign.id, quantity: 1, condition: "NM"}});
      const scope = {currentOwnerId: owner.id};
      for (const query of ["o:flying", "o:/flying/", "fulloracle:legacy_100%", "name:Face", "name:Ignored",
        "o=reach", "o!=reach", "-(o:reach OR name:Hidden)", "t:artifact o:flying", "ft:relic"]) {
        const compiled = compileLocalScryfallQuery(query);
        assert.ok(compiled.ok && compiled.cardFilter, query);
        const expected = cards.filter(compiled.matches).map(card => card.id).sort();
        const {where} = await constrainInventoryWhereToScryfallQuery(tx, scope, query);
        const actual = await tx.inventoryItem.findMany({where, select: {cardId:true}});
        assert.deepEqual(actual.map(row => row.cardId).sort(), expected, query);
      }
      for (const query of ["o:flying c:r", "o:flying r:c", "o:/draw.*card/", "-o:/draw.*card/",
        "o:flying c:r OR o:reach", "-(o:flying c:r)", "(o:flying c:r OR c:g)", "o:reach OR r!=m"]) {
        const compiled = compileLocalScryfallQuery(query);
        assert(compiled.ok, query);
        const expected = cards.filter(compiled.matches).map(card => card.id).sort();
        const { where } = await constrainInventoryWhereToScryfallQuery(tx, scope, query);
        const actual = await tx.inventoryItem.findMany({where, select: {cardId:true}});
        assert.deepEqual(actual.map(row => row.cardId).sort(), expected, query);
        const page = await readInventorySqlPage(tx, {
          where, filters: parseInventoryFilters({}), displayMode: "exact", grouping: "printing",
          sort: "cardName", direction: "asc", take: 50, skip: 0,
        });
        assert(page, query);
        assert.deepEqual(page.groups.map(row => row.cardId).sort(), expected, query);
      }
      await tx.card.update({where:{id:cards[3].id},data:{oracleText:"Reminder\nDraw one card."}});
      const lineQuery = await constrainInventoryWhereToScryfallQuery(tx, scope, "o:/draw.*card/");
      assert.equal(await tx.inventoryItem.count({where:{AND:[lineQuery.where, {cardId:cards[3].id}]}}),1);
      await tx.card.update({where:{id:cards[3].id},data:{oracleText:"Draw one\ncard."}});
      assert.equal(await tx.inventoryItem.count({where:{AND:[lineQuery.where, {cardId:cards[3].id}]}}),0);
      await tx.card.update({where:{id:cards[0].id},data:{printedText:"Vigilance",rawScryfallJson:Prisma.DbNull}});
      assert.equal(await tx.cardQueryText.count({where:{cardId:cards[0].id, value:"Printed flying. Draw one card."}}),0);
      assert.equal(await tx.cardQueryText.count({where:{cardId:cards[0].id, value:"Vigilance"}}),1);
      await tx.inventoryItem.deleteMany({where:{cardId:foreign.id}});
      await tx.card.delete({where:{id:foreign.id}});
      assert.equal(await tx.cardQueryText.count({where:{cardId:foreign.id}}),0);
      throw rollback;
    }, {timeout:30000}).catch(error=>{if(error!==rollback) throw error;});
    console.log("Indexed text, evaluator parity, scope, refresh, deletion and rollback passed.");
  } finally { await db.$disconnect(); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
