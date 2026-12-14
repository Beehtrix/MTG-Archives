import { expect, test, type Page } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

test.use({ trace: "off", screenshot: "off", video: "off" });
const quote = JSON.stringify;
function database<T>(body: string): T {
  return JSON.parse(execFileSync("docker", ["exec", "-i", "mtg-archives-web-1", "node"], {
    input: `const {PrismaClient}=require('@prisma/client');const p=new PrismaClient();(async()=>{${body}})().then(x=>console.log(JSON.stringify(x))).catch(()=>{console.error('Quick add fixture failed');process.exitCode=1}).finally(()=>p.$disconnect());`,
    encoding: "utf8", timeout: 30_000,
  }));
}
const stock = (owner: string) => database<number>(
  `return (await p.inventoryItem.aggregate({where:{currentOwnerId:${quote(owner)}},_sum:{quantity:true}}))._sum.quantity ?? 0;`);
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
}

test("Quick add saves each picked printing to the chosen location with undo, on desktop and phone", async ({ page, baseURL }) => {
  test.skip(process.env.MTG_LOCAL_PILOT_TEST !== "1", "Requires disposable local snapshot");
  expect(baseURL).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  test.setTimeout(180_000);
  const tag = `ui-quick-add-${randomUUID()}`, password = randomUUID();
  let owner = "";
  try {
    owner = database<string>(`
      return p.$transaction(async tx=>{
        const tag=${quote(tag)}, passwordHash=await require('bcryptjs').hash(${quote(password)},10);
        const owner=await tx.player.create({data:{name:tag,displayName:'Quick adder'}});
        await tx.user.create({data:{username:tag,displayName:'Quick adder',passwordHash,playerId:owner.id}});
        await tx.inventoryLocation.create({data:{name:'Quick shelf',normalizedName:'quick shelf',ownerPlayerId:owner.id,type:'Box'}});
        return owner.id;
      });`);
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto("/login");
    await page.getByLabel(/username or email/i).fill(tag);
    await page.getByLabel(/^password$/i).fill(password);
    await page.getByRole("button", { name: /^log in$/i }).click();
    await page.waitForURL(/\/dashboard/);
    await page.goto("/imports/quick");
    await expect(page.getByRole("heading", { name: "Quick add", exact: true })).toBeVisible();
    await expect(page.getByText("Choose a location to add cards.")).toBeVisible();

    await page.getByLabel("Search destinations").fill("Quick shelf");
    await page.getByRole("option", { name: /Quick shelf/ }).click();
    await expect(page.getByText("Choose a location to add cards.")).toHaveCount(0);

    // Keyboard only: type, Enter picks the name, Enter adds the focused printing.
    const name = page.getByRole("combobox", { name: "Card name" });
    await name.fill("Forest");
    await expect(page.getByRole("option", { name: /^Forest/ }).first()).toBeVisible();
    await name.press("Enter");
    const printings = page.getByRole("group", { name: "Printings of Forest" });
    await expect(printings.getByRole("button").first()).toBeFocused();
    await expect.poll(() => printings.locator("img").first().evaluate(image => (image as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    await page.screenshot({ path: "test-results/quick-add-printings-desktop.png" });
    await page.keyboard.press("Enter");
    const recent = page.getByRole("region", { name: "Added this session" });
    await expect(recent.getByText(/^Added( ·|\.)/).first()).toBeVisible();
    await expect(name).toBeFocused();
    await expect(name).toHaveValue("");
    expect(stock(owner)).toBe(1);

    await recent.getByRole("button", { name: "Undo adding Forest" }).click();
    await expect(recent.getByText("Undone.")).toBeVisible();
    expect(stock(owner)).toBe(0);
    await noOverflow(page);
    await page.screenshot({ path: "test-results/quick-add-desktop.png" });

    // Phone: the location is remembered on this device; pointer picks and +1.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await expect(page.getByText("Choose a location to add cards.")).toHaveCount(0);
    await expect(page.getByText("Quick shelf", { exact: true })).toBeVisible();
    await name.fill("Forest");
    await page.getByRole("option", { name: /^Forest/ }).first().click();
    await printings.getByRole("button").nth(1).click();
    await expect(recent.getByText(/^Added( ·|\.)/).first()).toBeVisible();
    await recent.getByRole("button", { name: "Add another Forest" }).first().click();
    await expect(recent.getByText(/^Added( ·|\.)/)).toHaveCount(2);
    expect(stock(owner)).toBe(2);
    await noOverflow(page);
    await page.screenshot({ path: "test-results/quick-add-phone.png", fullPage: true });
  } finally {
    database(`
      const tag=${quote(tag)};
      const players=await p.player.findMany({where:{name:tag},select:{id:true}}), ids=players.map(x=>x.id);
      const items=await p.inventoryItem.findMany({where:{currentOwnerId:{in:ids}},select:{id:true}});
      const users=await p.user.findMany({where:{username:tag},select:{id:true}});
      await p.inventoryAuditLog.deleteMany({where:{OR:[{inventoryItemId:{in:items.map(x=>x.id)}},{changedByUserId:{in:users.map(x=>x.id)}}]}});
      await p.inventoryItem.deleteMany({where:{currentOwnerId:{in:ids}}});
      await p.authSession.deleteMany({where:{userId:{in:users.map(x=>x.id)}}});
      await p.user.deleteMany({where:{username:tag}});
      await p.inventoryLocation.deleteMany({where:{ownerPlayerId:{in:ids}}});
      await p.player.deleteMany({where:{id:{in:ids}}});
      return true;`);
  }
});
