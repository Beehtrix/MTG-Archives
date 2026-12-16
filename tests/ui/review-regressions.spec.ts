import { expect, test, type BrowserContext } from "@playwright/test";
import { PrismaClient, type User } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { createStoredSession } from "../../lib/auth-sessions";

test.skip(process.env.MTG_REVIEW_REGRESSIONS !== "1", "Requires the disposable review database.");
const base = "http://127.0.0.1:13665";
const db = new PrismaClient();
const tag = randomUUID();
const cardName = "Fixture Lotus " + tag;
const instant = "2026-09-21T00:30:00.000Z";
const twin = "Twin box " + tag;
let admin: User, member: User, unlinked: User;
let memberDeck: string, emptyDeck: string, memberCard: string, adminCard: string, editing: string;

async function account(label: string, role: "ADMIN" | "PLAYER", linked = true) {
  const name = label + "-" + tag;
  const player = linked ? await db.player.create({ data: { name, displayName: name } }) : null;
  return db.user.create({ data: { username: name, displayName: name, passwordHash: randomUUID(), playerId: player?.id, role } });
}

async function signIn(context: BrowserContext, user: User) {
  await context.addCookies([{ name: "mtg_inventory_session", value: await createStoredSession(db, user), url: base }]);
  if (user.role === "ADMIN") await context.addCookies([{ name: "mtg_admin_mode", value: "1", url: base }]);
}

test.beforeAll(async ({ baseURL }) => {
  expect(baseURL).toBe(base);
  const url = new URL(process.env.DATABASE_URL!);
  expect(url.hostname).toBe("127.0.0.1");
  expect(url.pathname).toBe("/review_regressions_1278");
  admin = await account("Admin", "ADMIN");
  member = await account("Member", "PLAYER");
  unlinked = await account("Unlinked", "PLAYER", false);
  memberDeck = (await db.deck.create({ data: { ownerUserId: member.id, name: "Member deck" } })).id;
  emptyDeck = (await db.deck.create({ data: { ownerUserId: unlinked.id, name: "Empty deck" } })).id;
  const oracleId = randomUUID();
  for (const [user, setCode] of [[admin, "adm"], [member, "mem"]] as const) {
    const location = await db.inventoryLocation.create({ data: { ownerPlayerId: user.playerId!, name: twin, normalizedName: twin.toLowerCase() } });
    const card = await db.card.create({ data: {
      name: cardName, scryfallId: randomUUID(), oracleId, typeLine: "Artifact", setCode, collectorNumber: "1", rarity: "common",
    } });
    await db.inventoryItem.create({ data: { currentOwnerId: user.playerId!, originalOpenerId: user.playerId!, cardId: card.id,
      quantity: 1, locationId: location.id, notes: user.username, condition: "NM", language: "EN", sourceType: "MANUAL" } });
    if (user.id === admin.id) adminCard = card.id;
    else memberCard = card.id;
  }
  editing = (await db.inventoryLocation.create({ data: { ownerPlayerId: member.playerId!, name: "Editing", normalizedName: "editing", description: "Before edit" } })).id;
  await db.notification.create({ data: { recipientUserId: member.id, category: "system", type: "fixture",
    title: "Time zone boundary", createdAt: new Date(instant) } });
});

test.afterAll(async () => { await db.$disconnect(); });
test.beforeEach(() => { test.setTimeout(150_000); });

test("admin import resolves the deck owner's printing and personal import resolves the admin's", async ({ context }) => {
  await signIn(context, admin);
  for (const [deckId, expected] of [[memberDeck, memberCard], ["", adminCard]]) {
    const response = await context.request.post(base + "/api/decks/import/resolve", { headers: { origin: base },
      data: { deckId, text: "1 " + cardName, policy: "owned-only" } });
    expect(response.status()).toBe(200);
    const result = await response.json();
    expect(result.lines).toHaveLength(1);
    expect(result.lines[0]).toMatchObject({ selectedCardId: expected, ownedQuantity: 1 });
  }
});

test("unlinked member deletes their empty deck", async ({ context, page }) => {
  await signIn(context, unlinked);
  await page.goto("/decks/" + emptyDeck);
  await page.getByRole("button", { name: "Deck options", exact: true }).click();
  await page.getByRole("button", { name: "Delete deck", exact: true }).click();
  page.once("dialog", dialog => dialog.accept());
  await page.locator("#safe-delete").getByRole("button", { name: "Delete deck", exact: true }).click();
  await expect.poll(() => db.deck.count({ where: { id: emptyDeck } })).toBe(0);
  expect(await db.deck.count({ where: { id: memberDeck } })).toBe(1);
});

test("failed location rename retains submitted values and preserves the saved location", async ({ context, page }) => {
  await signIn(context, member);
  await page.goto("/locations?selected=" + editing + "&edit=" + editing);
  const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Save location", exact: true }) });
  const name = form.getByLabel("Name", { exact: true });
  const description = form.getByLabel("Description", { exact: true });
  await name.fill(twin);
  await description.fill("Unsaved description");
  await form.getByRole("button", { name: "Save location", exact: true }).click();
  await expect(page.getByText(/already exists at this level/).first()).toBeVisible();
  await expect(name).toHaveValue(twin);
  await expect(description).toHaveValue("Unsaved description");
  expect(await db.inventoryLocation.findUniqueOrThrow({ where: { id: editing } })).toMatchObject({ name: "Editing", description: "Before edit" });
});

test("admin move destination picker distinguishes identically named boxes by owner", async ({ context, page }) => {
  await signIn(context, admin);
  await page.goto("/inventory");
  await page.getByRole("button", { name: "Select all matching filters" }).click();
  await page.getByRole("button", { name: /Move cards/ }).click();
  const picker = page.getByTestId("storage-destination");
  await picker.getByLabel("Only destinations with free space").uncheck();
  await picker.getByRole("combobox").fill(twin);
  for (const user of [admin, member]) {
    await expect(picker.getByRole("option").filter({ hasText: twin }).filter({ hasText: user.displayName })).toBeVisible();
  }
});

test("notification hydrates to each viewer's local calendar day for the same instant", async ({ browser }) => {
  for (const [timezoneId, date] of [["America/Chicago", "9/20/2026"], ["Asia/Tokyo", "9/21/2026"]]) {
    const context = await browser.newContext({ baseURL: base, locale: "en-US", timezoneId });
    try {
      await signIn(context, member);
      const initial = await context.request.get(base + "/notifications");
      expect(await initial.text()).toMatch(new RegExp('<time[^>]*datetime="' + instant.replaceAll(".", "\\.") + '"', "i"));
      const page = await context.newPage();
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      page.on("console", msg => { if (msg.type() === "error" && /hydrat/i.test(msg.text())) errors.push(msg.text()); });
      await page.goto("/notifications");
      const expected = await page.evaluate(value => new Date(value).toLocaleString(), instant);
      expect(expected).toContain(date);
      await expect(page.locator('time[datetime="' + instant + '"]')).toHaveText(expected);
      expect(errors).toEqual([]);
    } finally { await context.close(); }
  }
});

test("member CSV export fetches bounded pages and delivers each scoped row exactly once", async ({ context }) => {
  await signIn(context, member);
  const prefix = "csv-" + tag + "-";
  const notes = Array.from({ length: 513 }, (_, index) => prefix + index.toString().padStart(3, "0"));
  await db.inventoryItem.createMany({ data: notes.map(note => ({ currentOwnerId: member.playerId!,
    originalOpenerId: member.playerId!, cardId: memberCard, notes: note, condition: "NM", language: "EN", sourceType: "MANUAL" as const, quantity: 1 })) });
  async function fetchCalls() {
    const [row] = await db.$queryRaw<{ calls: bigint }[]>`SELECT COALESCE(sum(calls), 0)::bigint AS calls
      FROM pg_stat_statements WHERE dbid=(SELECT oid FROM pg_database WHERE datname=current_database())
        AND query ILIKE 'FETCH%FROM inventory_export%'`;
    return Number(row.calls);
  }
  const before = await fetchCalls();
  const response = await context.request.get(base + "/api/inventory/export?format=full");
  expect(response.status()).toBe(200);
  const buffer = await response.body();
  expect(Number(response.headers()["content-length"])).toBe(buffer.length);
  const csv = buffer.toString("utf8");
  expect(csv.match(new RegExp(prefix + "\\d{3}", "g"))?.sort()).toEqual(notes);
  expect(csv).toContain(member.username);
  expect(csv).not.toContain(admin.username);
  expect(await fetchCalls() - before).toBeGreaterThanOrEqual(4);
});
