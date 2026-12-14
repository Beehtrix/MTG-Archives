import { expect, test, type Page } from "@playwright/test";
import { PrismaClient } from "@prisma/client";

// Run against a database seeded by scripts/seed-card-request-fixture.ts.
test.skip(process.env.MTG_CARD_REQUEST_FIXTURE !== "1", "Requires the disposable card request fixture.");

const storePath = "/public/inventory/card-request-store";
const store = "Corner Card Shop";
const prefix = "card-request-fixture-";
const db = new PrismaClient();

test.afterAll(async () => db.$disconnect());

async function resetFixture() {
  await db.cardRequest.deleteMany({});
  await db.publicSubmissionThrottle.deleteMany({});
  await db.inventoryItem.update({ where: { id: prefix + "bolt-nonfoil" }, data: { quantity: 2 } });
  await db.user.update({ where: { username: "card-request-store" }, data: { publicCardRequestsEnabled: false } });
  await db.notification.deleteMany({});
  await db.notificationPreference.deleteMany({});
}

async function login(page: Page, username = "card-request-store") {
  await page.goto("/login");
  await page.getByLabel(/username or email/i).fill(username);
  await page.getByLabel(/^password$/i).fill("card-request-fixture-only");
  await page.getByRole("button", { name: /^log in$/i }).click();
  await page.waitForURL(/\/dashboard/);
}

function row(page: Page, text: string) {
  return page.locator(".inventory-results tbody tr").filter({ hasText: text });
}

for (const viewport of [{ width: 1366, height: 900 }, { width: 390, height: 844 }]) {
  test(`guest card request ${viewport.width}: opt-in, pick, persist, explain, send`, async ({ page, browser }) => {
    test.setTimeout(150_000);
    await resetFixture();
    await page.setViewportSize(viewport);
    const guestContext = await browser.newContext({ viewport });
    const guest = await guestContext.newPage();
    const errors: string[] = [];
    guest.on("pageerror", (error) => errors.push(error.message));
    try {
      // Off by default: the guest sees no request controls.
      await guest.goto(storePath);
      await expect(row(guest, "Lightning Bolt").first()).toBeVisible();
      await expect(guest.getByRole("button", { name: /^Add .* to your request$/ })).toHaveCount(0);
      const refused = await guest.request.post("/api/public/inventory/card-request-store/requests", {
        headers: { Origin: new URL(guest.url()).origin }, data: { name: "x", startedAt: 0, lines: [{ cardId: prefix + "ring", quantity: 1 }] },
      });
      expect(refused.status()).toBe(403);

      // The owner turns requests on.
      await login(page);
      await page.goto("/settings");
      const sharing = page.getByRole("region", { name: "Public Inventory sharing", exact: true });
      const toggle = sharing.getByRole("checkbox", { name: "Let visitors send me card requests" });
      await expect(toggle).not.toBeChecked();
      await toggle.check();
      await sharing.getByRole("button", { name: "Save Inventory sharing" }).click();
      await expect(page.getByText("Inventory sharing saved.")).toBeVisible();
      await expect(toggle).toBeChecked();
      // Turning requests on also turns on email for them; the owner can change it later.
      expect((await db.notificationPreference.findFirstOrThrow({ where: { category: "card_requests" } })).emailEnabled).toBe(true);

      // The guest picks cards; quantities stop at what is listed and explain why.
      await guest.goto(storePath + "?sort=cardName");
      await expect(guest.getByText(`then send your list to ${store}. No account needed.`)).toBeVisible();
      const nonfoilBolt = row(guest, "#146").filter({ hasNotText: "FOIL" });
      const addBolt = nonfoilBolt.getByRole("button", { name: "Add Lightning Bolt to your request" });
      await expect(addBolt).toBeVisible();
      await addBolt.scrollIntoViewIfNeeded();
      const addBox = await addBolt.boundingBox();
      expect(addBox!.x + addBox!.width).toBeLessThanOrEqual(viewport.width);
      await addBolt.click();
      const bar = guest.getByRole("region", { name: "Your card request" });
      await expect(bar).toContainText("1 card in your request for " + store);
      await nonfoilBolt.getByRole("button", { name: "One more Lightning Bolt" }).click();
      await expect(nonfoilBolt.getByText("All 2 listed")).toBeVisible();
      await expect(nonfoilBolt.getByRole("button", { name: "One more Lightning Bolt" })).toBeDisabled();
      await row(guest, "Sol Ring").getByRole("button", { name: "Add Sol Ring to your request" }).click();
      await expect(bar).toContainText("3 cards in your request");
      const barBox = await bar.boundingBox();
      expect(barBox!.y + barBox!.height).toBeLessThanOrEqual(viewport.height + 1);

      // Any-printing requests come from the grouped view.
      await guest.goto(storePath + "?displayMode=grouped&sort=cardName");
      await row(guest, "Counterspell").getByRole("button", { name: "Add Counterspell to your request" }).click();
      await expect(bar).toContainText("4 cards");

      // The list follows the guest across reloads.
      await guest.reload();
      await expect(bar).toContainText("4 cards in your request");

      // Sending explains each missing requirement.
      await bar.getByRole("button", { name: "Review and send" }).click();
      const drawer = guest.getByRole("dialog", { name: "Your card request" });
      await expect(drawer.getByRole("list", { name: "Cards in your request" }).getByRole("listitem")).toHaveCount(3);
      await expect(drawer.getByText("Enter your name so the store knows whose list this is.")).toBeVisible();
      await expect(drawer.getByRole("button", { name: "Send request" })).toBeDisabled();
      await drawer.getByRole("button", { name: "Enter name" }).click();
      await expect(drawer.getByLabel("Your name")).toBeFocused();
      await guest.keyboard.type("Alex");
      await drawer.getByLabel(/Note for/).fill("Picking up Saturday");

      // A card sells while the guest decides: the problem line explains itself and offers the fix.
      await db.inventoryItem.update({ where: { id: prefix + "bolt-nonfoil" }, data: { quantity: 1 } });
      await guest.waitForTimeout(2_100);
      await drawer.getByRole("button", { name: "Send request" }).click();
      await expect(drawer.getByRole("alert")).toHaveText("One card in your request is no longer available in that quantity.");
      await expect(drawer.getByText("Only 1 available now.")).toBeVisible();
      await expect(drawer.getByRole("button", { name: "Send request" })).toBeDisabled();
      await guest.screenshot({ path: `test-results/card-requests-problem-${viewport.width}.png` });
      await drawer.getByRole("button", { name: "Change to 1" }).click();
      await expect(drawer.getByRole("button", { name: "Send request" })).toBeEnabled();
      await drawer.getByRole("button", { name: "Send request" }).click();

      const sent = guest.getByRole("dialog", { name: "Request sent" });
      await expect(sent.getByRole("heading", { name: `Request sent to ${store}` })).toBeVisible();
      const reference = (await sent.locator("[data-card-request-reference]").textContent())!.trim();
      expect(reference).toMatch(/^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
      await guest.screenshot({ path: `test-results/card-requests-sent-${viewport.width}.png` });
      await sent.getByRole("button", { name: "Done" }).click();
      await expect(bar).toHaveCount(0);

      const saved = await db.cardRequest.findUniqueOrThrow({ where: { reference }, include: { lines: { orderBy: { position: "asc" } } } });
      expect([saved.guestName, saved.note, saved.status, saved.cardCount]).toEqual(["Alex", "Picking up Saturday", "NEW", 3]);
      expect(saved.lines.map((line) => [line.cardName, line.anyPrinting, line.finish, line.quantity])).toEqual([
        ["Lightning Bolt", false, "NONFOIL", 1], ["Sol Ring", false, "NONFOIL", 1], ["Counterspell", true, null, 1],
      ]);
      // Nothing was held or removed.
      expect((await db.inventoryItem.findUniqueOrThrow({ where: { id: prefix + "bolt-nonfoil" } })).quantity).toBe(1);
      expect((await db.inventoryItem.findUniqueOrThrow({ where: { id: prefix + "ring" } })).quantity).toBe(4);

      // Private and other members' cards never appear.
      expect(await guest.content()).not.toMatch(/PRIVATE-BACKROOM-CARD|MEMBER-ONLY-CARD|Back Room/);

      // The detail drawer offers the same Add control (the main way in on a phone).
      await guest.goto(storePath + "?sort=cardName");
      await row(guest, "Sol Ring").getByRole("button", { name: "Sol Ring", exact: true }).click();
      const detail = guest.getByRole("dialog", { name: "Sol Ring" });
      await detail.getByRole("button", { name: "Add Sol Ring to your request" }).click();
      await expect(detail.getByText("1 requested")).toBeVisible();
      await expect(detail.getByRole("button", { name: /^Wishlist from/ })).toHaveCount(0);

      // The owner gets a notification and works the request from the inbox.
      await page.goto("/notifications");
      const notice = page.getByText("Card request from Alex");
      await expect(notice).toBeVisible();
      await expect(page.getByText(`3 cards · reference ${reference}`)).toBeVisible();
      await page.goto("/card-requests");
      await expect(page.getByRole("link", { name: /^New\s*1$/ })).toHaveAttribute("aria-current", "page");
      const listed = page.locator(`[data-card-request="${reference}"]`);
      await expect(listed).toContainText("Alex");
      await expect(listed).toContainText("1 Lightning Bolt, 1 Sol Ring, 1 Counterspell");
      await expect(listed).toContainText("Picking up Saturday");
      await listed.click();
      await expect(page.getByRole("heading", { name: "Request from Alex" })).toBeVisible();
      await expect(page.locator("[data-card-request-status]")).toHaveText("New");
      // A copy sold after the request: the owner sees the shortfall before pulling.
      await db.inventoryItem.update({ where: { id: prefix + "ring" }, data: { quantity: 0 } });
      await page.reload();
      await expect(page.getByText("1 card has fewer public copies now than requested.")).toBeVisible();
      const ringLine = page.locator('[data-card-request-line="Sol Ring"]');
      await expect(ringLine.getByRole("cell").nth(2)).toContainText("0");
      await page.screenshot({ path: `test-results/card-requests-detail-${viewport.width}.png`, fullPage: true });
      await db.inventoryItem.update({ where: { id: prefix + "ring" }, data: { quantity: 4 } });
      await page.getByText("Show as a card list").click();
      await expect(page.locator("#card-request-list-text")).toHaveValue("1 Lightning Bolt (M10) 146\n1 Sol Ring (C21) 263\n1 Counterspell");
      // Open in Card Hunt plans the request at once and moves it to In progress.
      await page.getByRole("button", { name: "Open in Card Hunt" }).click();
      await expect(page).toHaveURL(/\/card-hunt\?request=/);
      await expect(page.getByRole("heading", { name: `Request ${reference} from Alex` })).toBeVisible();
      await expect(page.getByText(/3 to pull · 0 short/)).toBeVisible();
      expect((await db.cardRequest.findUniqueOrThrow({ where: { reference } })).status).toBe("IN_PROGRESS");
      if (viewport.width < 640) {
        const huntOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(huntOverflow).toBeLessThanOrEqual(1);
      }
      await page.screenshot({ path: `test-results/card-requests-hunt-${viewport.width}.png`, fullPage: true });
      await page.getByRole("link", { name: `Back to request ${reference}` }).click();
      await expect(page.locator("[data-card-request-status]")).toHaveText("In progress");
      await page.getByRole("button", { name: "Mark done" }).click();
      await expect(page.locator("[data-card-request-status]")).toHaveText("Done");
      expect((await db.cardRequest.findUniqueOrThrow({ where: { reference } })).closedAt).not.toBeNull();
      await page.getByRole("link", { name: "Back to done requests" }).click();
      await expect(page.getByRole("link", { name: /^Done\s*1$/ })).toHaveAttribute("aria-current", "page");
      await expect(page.locator(`[data-card-request="${reference}"]`)).toBeVisible();
      if (viewport.width < 640) {
        const ownerOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(ownerOverflow).toBeLessThanOrEqual(1);
      }
      await page.screenshot({ path: `test-results/card-requests-inbox-${viewport.width}.png` });

      // Another member cannot open it.
      const memberContext = await browser.newContext({ viewport });
      const member = await memberContext.newPage();
      await login(member, "card-request-member");
      // The loading screen streams first, so the status is 200; the page itself is not found.
      await member.goto(`/card-requests/${saved.id}`);
      await expect(member.getByRole("heading", { name: "404" })).toBeVisible();
      await expect(member.getByText(/Alex|Picking up Saturday|Lightning Bolt/)).toHaveCount(0);
      await member.goto("/card-requests");
      await expect(member.locator(`[data-card-request="${reference}"]`)).toHaveCount(0);
      await memberContext.close();

      if (viewport.width < 640) {
        const overflow = await guest.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
        expect(overflow).toBeLessThanOrEqual(1);
      }
      await guest.screenshot({ path: `test-results/card-requests-${viewport.width}.png`, fullPage: false });
      expect(errors).toEqual([]);
    } finally {
      await guestContext.close();
    }
  });
}
