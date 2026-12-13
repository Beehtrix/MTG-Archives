import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { cleanupCorrectionFixture } from "./correction-fixture";
import { openScanTools } from "./scan-tools";

function database(body: string) {
  return execFileSync("docker", ["exec", "-i", "mtg-archives-web-1", "node"], { windowsHide: true, encoding: "utf8", timeout: 30000,
    input: `const {PrismaClient}=require('@prisma/client');const p=new PrismaClient();(async()=>{${body}})().catch(e=>{console.error(e.message);process.exitCode=1}).finally(()=>p.$disconnect());` });
}

// Excess copies are visible on their own cards and in the progress strip, so they
// are pulled for bulk before the rest of the batch goes to Inventory.
test("excess scans show where they are going and open the bulk pull list", async ({ page, baseURL }) => {
  test.skip(process.env.MTG_LOCAL_PILOT_TEST !== "1", "Owned local acquisition fixture");
  expect(baseURL).toBe("http://127.0.0.1:13001"); test.setTimeout(180000);
  const tag = `ui-scan-bulk-${randomUUID()}`, password = randomUUID();
  const printing = { id: `${tag}-card`, name: "Bulk diversion fixture", setCode: "tst", collectorNumber: "1",
    lang: "en", imageUri: null, finishes: ["nonfoil", "foil"] };
  try {
    database(`const n=${JSON.stringify(tag)};const hash=await require('bcryptjs').hash(${JSON.stringify(password)},10);await p.player.create({data:{id:n,name:n,displayName:n}});await p.user.create({data:{id:n,username:n,displayName:n,playerId:n,passwordHash:hash,bulkCleanupEnabled:true,bulkCleanupMaxCopies:1}});await p.inventoryLocation.create({data:{id:n,name:n,normalizedName:n,ownerPlayerId:n,type:'Box',storageLayout:{capacity:20,sections:[{name:'A',capacity:20}]}}});await p.card.create({data:{...${JSON.stringify(printing)},scryfallId:require('crypto').randomUUID(),typeLine:'Creature',rarity:'common'}});`);
    await page.goto("/login"); await page.getByLabel(/username or email/i).fill(tag); await page.getByLabel(/^password$/i).fill(password);
    await page.getByRole("button", { name: /^log in$/i }).click(); await page.waitForURL(/\/dashboard/);
    const created = await page.request.post("/api/acquisition", { headers: { origin: baseURL! }, data: { requestKey: randomUUID(), locationId: tag, section: "A", quantity: 3 } });
    expect(created.ok()).toBe(true); const batch = (await created.json()).id;
    const photos: string[] = [];
    for (const background of ["#335577", "#557733", "#773355"]) {
      const bytes = await sharp({ create: { width: 300, height: 420, channels: 3, background } }).jpeg().toBuffer();
      const reserved = await page.request.post(`/api/acquisition/${batch}`, { headers: { origin: baseURL! }, data: { action: "reserve", requestKey: randomUUID() } });
      expect(reserved.ok()).toBe(true); const { slot } = await reserved.json();
      const uploaded = await page.request.post(`/api/acquisition/${batch}/photos?slot=${slot.id}&key=${randomUUID()}&generation=${slot.generation}&inputKind=CARD_SCAN`, { headers: { origin: baseURL!, "content-type": "image/jpeg" }, data: bytes });
      expect(uploaded.ok()).toBe(true); photos.push((await uploaded.json()).id);
      database(`await p.acquisitionProcessingJob.updateMany({where:{run:{sessionId:${JSON.stringify(batch)}},status:{in:['PENDING','RUNNING']}},data:{status:'FAILED',leaseToken:null,leaseExpiresAt:null,errorCode:'CONTROLLED_UI_FIXTURE'}});`);
    }
    const endpoint = `/api/acquisition/${batch}/review`;
    for (const photoId of photos) {
      const record = await (await page.request.get(`${endpoint}?photoId=${photoId}`)).json();
      expect((await page.request.post(endpoint, { headers: { origin: baseURL! }, data: { action: "accept", photoId, revision: record.revision,
        decision: { cardId: printing.id, finish: "NONFOIL", condition: "NM", language: "en" } } })).ok()).toBe(true);
    }
    // Controlled physical evidence, as in acquisition-draft-actions: each photo is one counted card.
    database(`await p.acquisitionCandidate.updateMany({where:{run:{sessionId:${JSON.stringify(batch)}}},data:{uncertainty:[],countConfirmed:true}});`);
    const state = await (await page.request.get(`/api/acquisition/${batch}`)).json();
    expect((await page.request.post(`/api/acquisition/${batch}`, { headers: { origin: baseURL! }, data: { action: "control", requestKey: randomUUID(), revision: state.revision, command: "STOP" } })).ok()).toBe(true);
    await page.goto(`/imports/scan?batch=${batch}`);
    const strip = page.getByRole("region", { name: "Batch progress", exact: true });
    await expect(strip.getByRole("button", { name: "2 going to bulk" })).toBeVisible();
    await expect(strip.getByRole("link", { name: "Pull 2 excess cards for bulk", exact: true })).toBeVisible();
    await expect(strip.getByRole("link", { name: "Add all to Inventory instead", exact: true })).toBeVisible();
    await expect(page.locator("[data-excess-scan]")).toHaveCount(2);
    const tabs = page.getByRole("region", { name: "Scanning controls", exact: true });
    for (const removed of ["View", "Bulk actions"]) await expect(tabs.getByRole("button", { name: removed, exact: true })).toHaveCount(0);
    const review = await openScanTools(page, "Review");
    await expect(review.getByRole("region", { name: "Bulk match review", exact: true })).toBeVisible();
    await expect(review.getByRole("button", { name: "2 columns", exact: true })).toBeVisible();
    for (const width of [1366, 390]) {
      await page.setViewportSize({ width, height: 900 }); await page.locator("[data-excess-scan]").first().scrollIntoViewIfNeeded();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: `test-results/scan-bulk-diversion-${width}.png` });
    }
    await page.setViewportSize({ width: 1366, height: 900 });
    const excessCard = page.locator('[data-testid^="capture-card-"]').filter({ has: page.locator("[data-excess-scan]") }).last();
    await excessCard.getByRole("button", { name: "Send to bulk", exact: true }).click();
    await expect(tabs.getByRole("button", { name: "Send to bulk", exact: true })).toHaveAttribute("aria-expanded", "true");
    const selected = page.locator('[id^="excess-scan-"] input[type=checkbox]:checked');
    await expect(selected).toHaveCount(1); await expect(selected).toBeFocused();
    await page.screenshot({ path: "test-results/scan-bulk-pull-list-1366.png" });
  } finally {
    database(`const n=${JSON.stringify(tag)};await p.acquisitionSession.updateMany({where:{createdByUserId:n},data:{phase:'CANCELLED'}});const w={run:{session:{createdByUserId:n}}};const photos=await p.acquisitionPhoto.findMany({where:w,select:{id:true}});
      ${cleanupCorrectionFixture}
      await p.acquisitionCommitMember.deleteMany({where:{candidate:w}});await p.acquisitionCommit.deleteMany({where:w});await p.inventoryAuditLog.deleteMany({where:{changedByUserId:n}});await p.inventoryItem.deleteMany({where:{currentOwnerId:n}});
      for(const model of ['acquisitionProcessingJob','acquisitionProcessingTurn','acquisitionPhoto','acquisitionObservation','acquisitionCountCorrection','acquisitionCandidate','acquisitionArtifact','acquisitionCaptureSlot','acquisitionCommand','acquisitionEvent'])await p[model].deleteMany({where:w});
      await p.acquisitionRun.deleteMany({where:{session:{createdByUserId:n}}});await p.acquisitionSession.deleteMany({where:{createdByUserId:n}});await p.inventoryLocation.deleteMany({where:{ownerPlayerId:n}});await p.authSession.deleteMany({where:{userId:n}});await p.user.deleteMany({where:{id:n}});await p.player.deleteMany({where:{id:n}});await p.card.deleteMany({where:{id:${JSON.stringify(printing.id)}}});
      const fs=require('fs/promises'),paths=require('path'),root=process.env.UPLOADS_DATA_PATH;if(!root||!paths.isAbsolute(root))throw new Error('Private fixture path unavailable');for(const photo of photos){if(!/^[a-f0-9-]{36}$/.test(photo.id))throw new Error('Invalid owned photo identity');for(const suffix of ['.original','.preview.jpg'])await fs.unlink(paths.join(root,'acquisition-v1',photo.id+suffix)).catch(e=>{if(e.code!=='ENOENT')throw e;});}`);
  }
});
