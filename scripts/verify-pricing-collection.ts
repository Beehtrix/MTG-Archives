import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { getCollectionValueSummary, getOwnedPriceScope } from "../lib/pricing-collection";

async function run() {
  const url = new URL(process.env.DATABASE_URL!);
  assert.equal(process.env.MTG_LOCAL_PILOT_TEST, "1");
  assert(["127.0.0.1","localhost"].includes(url.hostname));
  assert(["/import_integrity","/pricing_value_1112"].includes(url.pathname));
  const db = new PrismaClient();
  const rollback = new Error("ROLLBACK_PRICING_FIXTURE");
  try {
    await db.$transaction(async tx => {
      const tag = randomUUID();
      const owner = await tx.player.create({data:{name:tag,displayName:tag}});
      const peer = await tx.player.create({data:{name:tag+"-p",displayName:tag+"-p"}});
      const user = await tx.user.create({data:{username:tag,displayName:tag,passwordHash:"fixture",playerId:owner.id}});
      const deck = await tx.deck.create({data:{ownerUserId:user.id,name:"Test deck"}});
      const shelf = await tx.inventoryLocation.create({data:{ownerPlayerId:owner.id,name:"Shelf",normalizedName:"shelf"}});
      const box = await tx.inventoryLocation.create({data:{ownerPlayerId:owner.id,name:"Deck box",normalizedName:"deck box",kind:"DECK",deckId:deck.id}});
      const card = await tx.card.create({data:{name:"Quoted printing",mtgjsonUuid:tag,setCode:"tst",rarity:"common",
        collectorNumber:"1",typeLine:"Artifact",prices:{usd:"2.50",usd_etched:"0.00",mtgjson:{cardmarket:{normal:{retail:{EUR:4}}},tcgplayer:{foil:{retail:{USD:{amount:8}}}}}}}});
      const noFoil = await tx.card.create({data:{name:"No foil",setCode:"alt",rarity:"common",
        collectorNumber:"2",typeLine:"Artifact",prices:{usd:"75.0",usd_foil:"unavailable"}}});
      const stock = {condition:"NM",cardId:card.id,currentOwnerId:owner.id,originalOpenerId:owner.id,locationId:shelf.id};
      await tx.inventoryItem.createMany({data:[
        {...stock,quantity:2},{...stock,quantity:3},{...stock,quantity:2,foilStatus:"FOIL",foil:true,locationId:box.id},
        {...stock,quantity:4,foilStatus:"ETCHED",foil:true,locationId:null},{...stock,cardId:noFoil.id,quantity:3,foilStatus:"FOIL",foil:true},
        {...stock,currentOwnerId:peer.id,quantity:50,locationId:null},{...stock,quantity:0},
      ]});
      const value = await getCollectionValueSummary(tx,owner.id,"tcgplayer");
      assert.deepEqual([value.totalQuantity,value.totalValue,value.missingPriceQuantity],[14,28.5,3]);
      assert.deepEqual(value.deckRows.map(r=>[r.label,r.quantity,r.value]),[["Test deck",2,16]]);
      assert.deepEqual(value.locationRows.map(r=>[r.label,r.quantity,r.value,r.missingPriceQuantity]),[["Shelf",8,12.5,3],["Unassigned",4,0,0]]);
      const filters = {set:"TST",finish:"normal",name:"quoted",uppercaseLabels:true};
      const scope = await getOwnedPriceScope(tx,owner.id,filters);
      assert.deepEqual(scope.ownedCards,[{mtgjsonUuid:tag,finish:"normal",setCode:"tst",quantity:5}]);
      assert.deepEqual(scope.setOptions.map(s=>s.value),["ALT","TST"]);
      assert.equal((await getOwnedPriceScope(tx,owner.id,{...filters,name:"absent"})).ownedCards.length,0);
      assert.equal((await getCollectionValueSummary(tx,null)).totalQuantity,0);
      console.log("PASS SQL collection values, owner scope, exact finishes, location and deck totals, zero values, malformed prices and filtered holdings");
      throw rollback;
    },{timeout:30000}).catch(e=>{if(e!==rollback)throw e});
  } finally { await db.$disconnect(); }
}
run().catch(e=>{console.error(e);process.exitCode=1});
