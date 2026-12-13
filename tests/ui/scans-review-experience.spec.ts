import { openScanTools } from "./scan-tools";
import {test, expect} from "@playwright/test";
import {execFileSync} from "node:child_process";
import {resetDesktopReviewInventory} from "./scan-review-fixture";

test.skip(process.env.MTG_SCANS_EXPERIENCE_TEST !== "1", "Owned disposable scan-review fixture required");
test.use({video: "off", actionTimeout: 15000});
test.beforeAll(({baseURL})=>{if(["http://127.0.0.1:13295","http://127.0.0.1:13305"].includes(baseURL??""))resetDesktopReviewInventory(process.env.MTG_SCAN_REVIEW_OWNER);});
function database(body: string) {
  const container = process.env.MTG_INVENTORY_TEST_CONTAINER ?? "";
  if (!/^[a-f0-9]{64}$/.test(container)) throw Error("Immutable owned review container required");
  return JSON.parse(execFileSync("docker", ["exec", "-i", container, "node"], {
    windowsHide: true, encoding: "utf8", timeout: 30000,
    input: `const {PrismaClient}=require('@prisma/client');const p=new PrismaClient();(async()=>{if(new URL(process.env.DATABASE_URL).pathname!=='/review_pending_performance')throw Error('Wrong fixture');${body}})().then(result=>console.log(JSON.stringify(result))).catch(e=>{console.error(e.message);process.exitCode=1}).finally(()=>p.$disconnect());`,
  }));
}
for (const width of [1366, 390, 320]) test(`focused comparison and two-column overview at ${width}px`, async ({page, baseURL}) => {
  test.setTimeout(180000);
  expect(["http://127.0.0.1:13275","http://127.0.0.1:13285","http://127.0.0.1:13295","http://127.0.0.1:13305"]).toContain(baseURL);
  const f = database("return JSON.parse(require('fs').readFileSync('/tmp/scans-experience-fixture.json','utf8'));");
  const originals=database(`return p.acquisitionPhoto.findMany({where:{runId:${JSON.stringify(f.runId)}},orderBy:{id:'asc'},select:{id:true,digest:true,bytes:true,purgedAt:true}});`);
  database(`return p.acquisitionCandidate.updateMany({where:{runId:${JSON.stringify(f.runId)}},data:{review:null,revision:{increment:1}}});`);
  await page.context().addCookies([{name:"mtg_inventory_session", value:f.token, url:baseURL!, httpOnly:true, sameSite:"Lax"}]);
  const endpoint = `/api/acquisition/${f.batch}/review`;
  const errors: string[] = []; page.on("pageerror", error => errors.push(error.message));
  await page.route(`**${endpoint}?photoId=*`, async route => {
    const response = await route.fetch(), record = await response.json();
    await route.fulfill({response, json:{...record, recognitionStatus:"NO_MATCH", visualStatus:"COMPLETE", printingStatus:"COMPLETE", catalog:null,
      suggestions:[{printing:f.printing,reasons:["Controlled presentation fixture"]}]}});
  });
  await page.setViewportSize({width, height:900});
  await page.goto(`/imports/scan?batch=${f.batch}`);
  await (await openScanTools(page, "Review")).getByRole("link", {name: "Review saved cards", exact:true}).click();
  const first=page.getByTestId("capture-card-1"), second=page.getByTestId("capture-card-2");
  await expect((await openScanTools(page, "Review")).getByRole("button",{name:"1 column",exact:true})).toHaveAttribute("aria-pressed","true");
  await expect(first).toBeVisible(); await expect(second).toBeVisible();
  expect((await second.boundingBox())!.y).toBeGreaterThan((await first.boundingBox())!.y);
  await expect(first.getByRole("img",{name:/Printing:/})).toBeVisible();
  await expect.poll(()=>first.locator("canvas").evaluate((el:HTMLCanvasElement)=>el.width)).toBeGreaterThan(0);
  await first.getByRole("button",{name:"Correct",exact:true}).click();
  const tools = await openScanTools(page, "Review");
  await tools.getByRole("button", {name: "Open card 1 controls", exact: true}).click();
  const condition = tools.getByRole("combobox", {name:"Card condition",exact:true});
  await condition.selectOption("LP");
  await condition.press("Escape");
  await expect(first.getByRole("combobox", {name:"Card condition",exact:true})).toHaveValue("LP");
  await (await openScanTools(page, "Review")).getByRole("button",{name:"Next card",exact:true}).click();
  await expect(second).toBeVisible(); await expect(first).toBeVisible();
  await (await openScanTools(page, "Review")).getByRole("button",{name:"Previous card",exact:true}).click();
  await expect(first.getByRole("combobox",{name:"Card condition",exact:true})).toHaveValue("LP");
  await (await openScanTools(page, "Review")).getByRole("button", {name: "2 columns",exact:true}).click();
  await expect(first).toBeVisible(); await expect(second).toBeVisible();
  const a=await first.boundingBox(),b=await second.boundingBox();
  expect(Math.abs(a!.y-b!.y)<5).toBe(true);
  await page.screenshot({path:`test-results/scans-overview-${width}.png`,fullPage:false});
  await (await openScanTools(page, "Review")).getByRole("button",{name:"1 column",exact:true}).click();
  await expect(first.getByRole("combobox",{name:"Card condition",exact:true})).toHaveValue("LP");
  await page.reload(); await first.scrollIntoViewIfNeeded();
  await expect(first.getByRole("combobox",{name:"Card condition",exact:true})).toHaveValue("LP");
  // A rejected save keeps the selected card, draft and physical order.
  let reject=true;
  await page.route(`**${endpoint}`,async route=>{
    if(route.request().method()==="POST" && reject) await route.fulfill({status:409,json:{error:"Controlled stale review"}});
    else await route.continue();
  });
  await first.getByRole("button",{name:"Save and next",exact:true}).click();
  await expect(first).toContainText("Controlled stale review"); await expect(second).toBeVisible();
  await expect(first.getByRole("combobox",{name:"Card condition",exact:true})).toHaveValue("LP");
  reject=false;
  await first.getByRole("button",{name:"Save and next",exact:true}).click();
  await expect(second).toBeVisible(); await expect(second).toBeFocused();
  await expect.poll(()=>second.evaluate(element=>element.getBoundingClientRect().top >= document.querySelector('.scan-workspace-toolbar')!.getBoundingClientRect().bottom)).toBe(true);
  const saved=await (await page.request.get(`${endpoint}?photoId=${f.photos[0]}`)).json();
  expect(saved.review.condition).toBe("LP"); expect(saved.review.finish).toBe("NONFOIL");
  expect(saved.review.openerPlayerId).toBe(f.user);
  await second.getByRole("button",{name:"Confirm and next",exact:true}).click();
  await expect(page.getByTestId("capture-card-3")).toBeVisible();
  const show=(await openScanTools(page, "Review")).getByRole("combobox",{name:"Show cards",exact:true});
  await show.selectOption("added"); await expect((await openScanTools(page, "Review")).getByRole("combobox",{name:"Jump to card",exact:true})).toBeDisabled();
  await expect(page.getByText("No cards in this view. Choose All to return to the batch.",{exact:true})).toBeVisible();
  await show.selectOption("all");
  await (await openScanTools(page, "Review")).getByRole("combobox",{name:"Jump to card",exact:true}).selectOption(f.slots[13]);
  await expect(page.getByTestId("capture-card-14")).toBeVisible();
  await expect((await openScanTools(page, "Review")).getByRole("button",{name:"Next card",exact:true})).toBeDisabled();
  await expect((await openScanTools(page, "Review")).getByRole("button",{name:"Previous card",exact:true})).toBeEnabled();
  if (width===1366) {
    for (let i=2;i<13;i++) {
      const current=await (await page.request.get(`${endpoint}?photoId=${f.photos[i]}`)).json();
      const response=await page.request.post(endpoint,{headers:{origin:baseURL!},data:{action:"accept",photoId:f.photos[i],revision:current.revision,
        decision:{cardId:f.printing.id,finish:"NONFOIL",condition:"NM",language:"en",openerPlayerId:f.user}}});
      expect(response.ok(),await response.text()).toBe(true);
    }
    await page.reload();
    await (await openScanTools(page, "Review")).getByRole("combobox",{name:"Jump to card",exact:true}).selectOption(f.slots[13]);
    await page.getByTestId("capture-card-14").getByRole("button",{name:"Confirm and next",exact:true}).click();
    await expect(page.getByText("No other cards awaiting review on this page. Check the other saved-card pages.",{exact:true})).toBeVisible();
    await expect(page.getByTestId("capture-card-14")).toBeVisible();
  }
  const toolbar = await openScanTools(page, "Review");
  await expect(toolbar.getByRole("group", { name: "Review layout" })).toBeVisible();
  await expect(toolbar.getByRole("group", { name: "Review mode" })).toBeVisible();
  await openScanTools(page, "Batch");
  await expect(page.getByRole("combobox", { name: "Batch finish", exact: true })).toBeVisible();
  await expect(page.getByRole("button",{name:"Save batch defaults",exact:true})).toBeVisible();
  await (await openScanTools(page, "Review")).getByRole("link", {name: "Review saved cards",exact:true}).click();
  await (await openScanTools(page, "Review")).getByRole("combobox",{name:"Jump to card",exact:true}).selectOption(f.slots[12]);
  await (await openScanTools(page, "Review")).getByRole("button",{name:"Next card",exact:true}).click();
  await expect.poll(()=>page.getByTestId("capture-card-14").locator("canvas").evaluate((el:HTMLCanvasElement)=>el.width)).toBeGreaterThan(0);
  await page.screenshot({path:`test-results/scans-focus-${width}.png`,fullPage:false});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
  expect(database(`return p.inventoryItem.count({where:{currentOwnerId:${JSON.stringify(f.user)}}});`)).toBe(0);
  expect(database(`return p.acquisitionPhoto.findMany({where:{runId:${JSON.stringify(f.runId)}},orderBy:{id:'asc'},select:{id:true,digest:true,bytes:true,purgedAt:true}});`)).toEqual(originals);
  expect(errors).toEqual([]);
});
