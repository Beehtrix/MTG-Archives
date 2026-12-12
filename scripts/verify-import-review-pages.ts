import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { getImportReviewSummary, filterImportReviewItems } from "../lib/import-review";
import { readImportReviewPage } from "../lib/import-review-page";

async function main() {
  const url = new URL(process.env.DATABASE_URL || "http://invalid");
  if (process.env.MTG_LOCAL_PILOT_TEST !== "1" || !["127.0.0.1","localhost","[::1]"].includes(url.hostname)
    || !["/import_integrity","/import_review_1202"].includes(url.pathname)) throw new Error("Use a local disposable import fixture.");
  const db = new PrismaClient(), rollback = new Error("ROLLBACK_REVIEW_ROWS");
  try {
    await db.$transaction(async tx => {
      const tag = randomUUID();
      const owner = await tx.player.create({data:{name:tag,displayName:tag}});
      const batchData = {filename:"fixture.csv",importType:"inventory_csv:add",selectedPlayerId:owner.id,
        selectedOriginalOpenerId:owner.id,status:"PREVIEW"};
      const batch = await tx.importBatch.create({data:batchData});
      const other = await tx.importBatch.create({data:batchData});
      const card = await tx.card.create({data:{name:"Matched printing",typeLine:"Artifact",setCode:"tst",collectorNumber:"1",rarity:"common"}});
      const statuses = ["matched","new","manually_resolved","skipped","unmatched","ambiguous","error","imported"];
      const rows = Array.from({length:205}, (_,i)=>({ id:tag+"-"+i, rowNumber:i+1, importBatchId:batch.id,
        status:statuses[i%statuses.length], cardPrintingId:i%17===0 ? null : card.id,
        parsedRowJson:{quantity:i===3 ? "invalid" : 2, name:"Fixture "+i, warning:i===11 ? "Warning" : ""},
        rawRowJson:{Note:i===202 ? "Rare: value, here" : ""}}));
      await tx.importBatchItem.createMany({data:rows});
      const foreign = await tx.importBatchItem.create({data:{...rows[0],id:randomUUID(),importBatchId:other.id}});
      const page = await readImportReviewPage(tx,batch.id,"all","",2,foreign.id);
      assert.equal(page.resolverItem,null);
      assert.equal(page.items.length,100);
      assert.equal(page.items[0].rowNumber,101);
      assert.deepEqual(page.summary,getImportReviewSummary(rows));
      const last = await readImportReviewPage(tx,batch.id,"all","",1000,rows[0].id);
      assert.equal(last.pagination.page,3);
      assert.equal(last.items.length,5);
      assert.equal(last.resolverItem?.rowNumber,1);
      const searched = await readImportReviewPage(tx,batch.id,"all",'"Note":"Rare: value, here"',1);
      assert.deepEqual(searched.items.map(item=>item.rowNumber),[203]);
      for(const filter of ["failed","resolved","needs-review","unresolved","skipped","committed"] as const) {
        const result = await readImportReviewPage(tx,batch.id,filter,"",1);
        assert.equal(result.pagination.total,filterImportReviewItems(rows,filter).length,filter);
      }
      throw rollback;
    },{timeout:30000}).catch(error=>{if(error!==rollback) throw error;});
    console.log("Bounded pages, aggregate parity, literal search and resolver scope passed.");
  } finally { await db.$disconnect(); }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
