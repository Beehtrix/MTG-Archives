import { cancelAndCleanCorrectionFixture } from "./correction-fixture";
import { openScanTools } from "./scan-tools";
import { expect, test } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import sharp from "sharp";
import { COUNTED_SCANNER_DEVICE, COUNTED_SCANNER_BACKEND } from "../../lib/scanner-counted-profile";
function database(body:string) {
  return execFileSync("docker",["exec","-i","mtg-archives-web-1","node"],{input:
    "const {PrismaClient}=require('@prisma/client');const p=new PrismaClient();(async()=>{"+body+"})().catch(e=>{console.error(e.message);process.exitCode=1}).finally(()=>p.$disconnect());",
    encoding:"utf8",timeout:30000,windowsHide:true});
}
// Every disabled Start or Inventory action names what is missing and offers the fix.
test("scan setup and paused Inventory addition explain their blockers",async({page,baseURL})=>{
  test.skip(process.env.MTG_LOCAL_PILOT_TEST!=="1","Owned local protocol fixture; no helper process or physical feed");
  expect(baseURL).toBe("http://127.0.0.1:13001");test.setTimeout(180000);
  const tag="ui-scan-requirements-"+randomUUID(),password=randomUUID(),agentId=randomUUID(),secret=randomBytes(32).toString("base64url");
  const headers={authorization:"Bearer "+agentId+"."+secret},origin={origin:baseURL!};
  const source={id:COUNTED_SCANNER_DEVICE,name:"Counted protocol fixture",backend:COUNTED_SCANNER_BACKEND,source:"Twain",qualification:"KnownWorking"};
  const bytes=await sharp({create:{width:300,height:420,channels:3,background:"white"}}).png().toBuffer();
  let primaryFailed = false; let primaryError: unknown;
  try {
    database("const n="+JSON.stringify(tag)+";const hash=await require('bcryptjs').hash("+JSON.stringify(password)+",10);await p.player.create({data:{id:n,name:n,displayName:n}});await p.user.create({data:{id:n,username:n,displayName:n,playerId:n,passwordHash:hash}});await p.inventoryLocation.create({data:{id:n,name:n,normalizedName:n,ownerPlayerId:n,type:'Box',storageLayout:{capacity:170,sections:[{name:'A',capacity:85},{name:'B',capacity:85}]}}});const card=await p.card.findFirstOrThrow();await p.inventoryItem.create({data:{currentOwnerId:n,cardId:card.id,quantity:2,condition:'NM',locationId:n,locationSection:'A'}});");
    await page.goto("/login");await page.getByLabel(/username or email/i).fill(tag);await page.getByLabel(/^password$/i).fill(password);
    await page.getByRole("button",{name:/^log in$/i}).click();await page.waitForURL(/\/dashboard/);
    const pair=await page.request.post("/api/scanners",{headers:origin,data:{action:"pair"}});expect(pair.ok()).toBe(true);
    expect((await page.request.post("/api/scanner-agent/pair",{data:{version:1,pairCode:(await pair.json()).code,agentId,secret,name:"Counted protocol fixture"}})).ok()).toBe(true);
    const pulse=async(devices:object[])=>expect((await page.request.post("/api/scanner-agent/pulse",{headers,data:{version:1,agentVersion:"0.3.0-native",devices}})).ok()).toBe(true);
    // An online helper with no usable source: the checklist says so instead of a silent grey button.
    await pulse([]);await page.goto("/imports/scan?input=scanner");
    const toolbar=page.getByRole("region",{name:"Scan setup",exact:true});
    const checklist=toolbar.getByRole("list",{name:"Ready to scan"});
    const start=toolbar.getByRole("button",{name:"Start scanner batch",exact:true});
    await expect(start).toBeDisabled();
    await expect(toolbar).toContainText("2 things to finish before you can start scanning.");
    await expect(checklist.locator("[data-requirement=scanner]")).toHaveAttribute("data-state","blocked");
    await expect(checklist.locator("[data-requirement=destination]")).toContainText("Choose a box");
    await expect(toolbar.getByRole("button",{name:"Destination",exact:true}).locator("[data-group-status]")).toHaveAttribute("data-group-status","attention");
    for(const width of [1366,390]) {await page.setViewportSize({width,height:900});await checklist.scrollIntoViewIfNeeded();
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
      await page.screenshot({path:"test-results/scan-start-requirements-blocked-"+width+".png"});}
    await page.setViewportSize({width:1366,height:900});
    await checklist.getByRole("button",{name:"Choose box",exact:true}).click();
    const destination=page.getByTestId("storage-destination").getByRole("combobox");
    await expect(destination).toBeFocused();
    await destination.fill(tag);await page.getByRole("option").first().click();
    await page.getByRole("button",{name:/^A\s/}).click();
    await expect(checklist.locator("[data-requirement=destination]")).toHaveAttribute("data-state","done");
    await expect(toolbar).toContainText("Choose a scanner to start scanning.");
    await checklist.getByRole("button",{name:"Choose scanner",exact:true}).click();
    const scannerSource=page.getByRole("combobox",{name:"Scanner source",exact:true});
    await expect(scannerSource).toBeVisible();await expect(scannerSource).toBeFocused();
    await expect(toolbar.getByRole("button",{name:"Scan settings",exact:true})).toHaveAttribute("aria-expanded","true");
    await pulse([source]);await page.getByRole("button",{name:"Refresh scanners"}).click();
    await expect(checklist.locator("[data-requirement=scanner]")).toHaveAttribute("data-state","done");
    await expect(checklist.locator("[data-requirement=space]")).toContainText("83 spaces free");
    await expect(toolbar).toContainText("Ready to start scanning.");
    await toolbar.getByRole("button",{name:"Destination",exact:true}).click();
    const setup=page.getByRole("region",{name:"New scan batch"});
    await setup.getByLabel("Set a batch limit (optional)").check();await setup.getByLabel("Cards in this batch").fill("90");
    await expect(checklist.locator("[data-requirement=limit]")).toContainText("Set a batch limit from 1 to 83");
    await expect(start).toBeDisabled();
    await setup.getByLabel("Cards in this batch").fill("3");
    await expect(start).toBeEnabled();
    for(const width of [1366,390]) {await page.setViewportSize({width,height:900});await checklist.scrollIntoViewIfNeeded();
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
      await page.screenshot({path:"test-results/scan-start-requirements-ready-"+width+".png"});}
    await page.setViewportSize({width:1366,height:900});
    await pulse([source]);await start.click();
    const scanner=page.getByRole("region",{name:"Scanner batch"});
    await expect(scanner).toContainText("Waiting for the Windows helper to start.");
    await pulse([source]);
    const polled=await page.request.post("/api/scanner-agent/runs",{headers,data:{action:"poll",version:1}});expect(polled.ok()).toBe(true);
    const {run,epoch}=await polled.json();const claim={version:1,runId:run.runId,epoch,executionId:randomUUID()};
    expect((await page.request.post("/api/scanner-agent/runs",{headers,data:{action:"claim",...claim}})).ok()).toBe(true);
    for(let sequence=1;sequence<=2;sequence++) {
      const metadata={...claim,artifactId:randomUUID(),sequence,timestamp:new Date().toISOString(),side:"UNKNOWN",physicalBoundary:"UNKNOWN"};
      const response=await page.request.post("/api/scanner-agent/images",{headers:{...headers,"content-type":"image/png","x-mtg-scanner":JSON.stringify(metadata)},data:bytes});
      expect(response.ok(),await response.text()).toBe(true);
    }
    expect((await page.request.post("/api/scanner-agent/runs",{headers,data:{action:"finish",...claim,outcome:{outcome:"SOURCE_EXHAUSTED",
      imageCount:2,elapsedMs:100,knownPhysicalItems:null,sourceExhausted:"REPORTED_EMPTY",nativeError:null}}})).ok()).toBe(true);
    await expect(scanner).toContainText("Hopper emptied early. 1 card remains in this batch.");
    // The progress strip names the paused stage and its one next step.
    const strip=page.getByRole("region",{name:"Batch progress",exact:true});
    await expect(strip.locator("[data-next-step]")).toHaveAttribute("data-next-step","paused");
    await expect(strip.getByRole("link",{name:"Refill or end the batch",exact:true})).toBeVisible();
    await expect(strip.getByTestId("scan-review-summary")).toContainText("2 to review");
    // The paused batch blocks Inventory addition and offers the end action in place.
    const inventory=await openScanTools(page,"Inventory");
    const blocker=inventory.getByRole("list",{name:"Before adding to Inventory"});
    await expect(blocker).toContainText("This batch is paused");
    await expect(inventory).toContainText("End this paused batch to add its cards to Inventory.");
    await expect(inventory.getByRole("button",{name:"Prepare all confirmed cards",exact:true})).toBeDisabled();
    await expect(inventory.getByRole("link",{name:"Go to capture controls",exact:true})).toBeVisible();
    for(const width of [1366,390]) {await page.setViewportSize({width,height:900});await blocker.scrollIntoViewIfNeeded();
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
      await page.screenshot({path:"test-results/scan-paused-inventory-"+width+".png"});}
    await page.setViewportSize({width:1366,height:900});
    await blocker.getByRole("button",{name:"End batch with saved cards",exact:true}).click();
    await expect(inventory.getByRole("list",{name:"Before adding to Inventory"})).toHaveCount(0);
    await expect(inventory.getByRole("button",{name:"Prepare all confirmed cards",exact:true})).toBeEnabled();
    const phase=database("console.log((await p.acquisitionSession.findUniqueOrThrow({where:{id:"+JSON.stringify(run.sessionId)+"},select:{phase:true}})).phase);").trim();
    expect(phase).toBe("COMPLETE");
    // Once ended, the next step is reviewing; counts filter the saved cards.
    await expect(strip).toHaveAttribute("data-stage","review");
    const nextStep=strip.getByRole("link",{name:"Review next card",exact:true});
    await expect(nextStep).toBeVisible();
    await nextStep.click();
    await expect(page.getByTestId("capture-card-1")).toBeFocused();
    await strip.getByRole("button",{name:"2 to review"}).click();
    await expect(strip.getByRole("button",{name:"2 to review"})).toHaveAttribute("aria-pressed","true");
    await expect((await openScanTools(page,"Review")).getByRole("combobox",{name:"Show cards",exact:true})).toHaveValue("awaiting");
    for(const width of [1366,390]) {await page.setViewportSize({width,height:900});
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
      await page.screenshot({path:"test-results/scan-batch-progress-"+width+".png"});}
    await page.setViewportSize({width:1366,height:900});
  } catch (error) { primaryFailed = true; primaryError = error; throw error; } finally {
    const cleanupErrors: unknown[] = [];
    let cleanupSQL: string;
    try { cleanupSQL = cancelAndCleanCorrectionFixture(tag); } catch (error) {
      throw new AggregateError(primaryFailed ? [primaryError,error] : [error], "Owned scanner fixture cleanup failed");
    }
    try { database(cleanupSQL + "console.log('{}');"); } catch (error) { cleanupErrors.push(error); }
    try {
      database("const n="+JSON.stringify(tag)+",w={run:{session:{createdByUserId:n}}};await p.acquisitionSession.updateMany({where:{createdByUserId:n},data:{phase:'CANCELLED'}});const fs=require('fs/promises'),paths=require('path'),root=process.env.UPLOADS_DATA_PATH;if(!root||!paths.isAbsolute(root))throw Error('Private fixture root unavailable');const photos=await p.acquisitionPhoto.findMany({where:w,select:{id:true},orderBy:{id:'asc'}}),runs=await p.scannerRun.findMany({where:{agent:{userId:n}},select:{id:true},orderBy:{id:'asc'}});for(const item of [...photos,...runs])if(!/^[a-f0-9-]{36}$/.test(item.id))throw Error('Invalid owned fixture identity');const fileErrors=[];const remove=async file=>{try{await fs.unlink(file);}catch(error){if(error?.code!=='ENOENT')fileErrors.push(error);}};for(const photo of photos)for(const suffix of ['.original','.preview.jpg'])await remove(paths.join(root,'acquisition-v1',photo.id+suffix));for(const run of runs)await remove(paths.join(root,'scanner-control-v1',run.id+'.start.json'));if(fileErrors.length)throw new AggregateError(fileErrors,'Owned scanner fixture file cleanup incomplete; retain database graph for retry');await p.scannerRun.deleteMany({where:{agent:{userId:n}}});for(const model of ['acquisitionProcessingJob','acquisitionProcessingTurn','acquisitionPhoto','acquisitionObservation','acquisitionCountCorrection','acquisitionCandidate','acquisitionArtifact','acquisitionCaptureSlot','acquisitionCommand','acquisitionEvent'])await p[model].deleteMany({where:w});await p.acquisitionRun.deleteMany({where:{session:{createdByUserId:n}}});await p.acquisitionSession.deleteMany({where:{createdByUserId:n}});await p.scannerPairing.deleteMany({where:{userId:n}});await p.scannerAgent.deleteMany({where:{userId:n}});await p.authSession.deleteMany({where:{userId:n}});await p.inventoryItem.deleteMany({where:{currentOwnerId:n}});await p.inventoryLocation.deleteMany({where:{id:n}});await p.user.deleteMany({where:{id:n}});await p.player.deleteMany({where:{id:n}});");
    } catch (error) { cleanupErrors.push(error); }
    try { database(cleanupSQL + "console.log('{}');"); } catch (error) { cleanupErrors.push(error); }
    if (cleanupErrors.length) throw new AggregateError(primaryFailed ? [primaryError,...cleanupErrors] : cleanupErrors, "Owned scanner fixture cleanup failed");
  }
});
