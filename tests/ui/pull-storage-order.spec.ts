import { expect, test } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { createStoredSession } from "../../lib/auth-sessions";

for (const width of [1280, 390]) {
  test(`Card Hunt and Bulk Cleanup walk the configured sections at ${width}px`, async ({ page, context, baseURL }) => {
    test.skip(process.env.MTG_PULL_ORDER_UI !== "1", "Uses an isolated pull-list review database.");
    const database = new URL(process.env.DATABASE_URL!);
    expect([database.hostname, database.pathname]).toEqual(["127.0.0.1", "/acquisition_integrity"]);
    expect(baseURL).toBe("http://127.0.0.1:13665");
    const db = new PrismaClient(), tag = randomUUID();
    const order = ["Front", "Middle", "Back", "Row 2", "Row 10"];
    try {
      const owner = await db.player.create({ data: { name: tag, displayName: tag } });
      const user = await db.user.create({ data: {
        username: tag, displayName: tag, playerId: owner.id, passwordHash: tag,
        bulkCleanupEnabled: true, bulkCleanupMaxCopies: 0,
      } });
      const location = await db.inventoryLocation.create({ data: {
        ownerPlayerId: owner.id, name: "Box 7", normalizedName: "box 7",
        storageLayout: { capacity: null, sections: order.slice(0, 3).map(name => ({ name, capacity: null })) },
      } });
      const card = await db.card.create({ data: {
        name: "Route " + tag, scryfallId: randomUUID(), oracleId: randomUUID(), setCode: "tst",
        collectorNumber: "1", typeLine: "Artifact", rarity: "common",
      } });
      await db.inventoryItem.createMany({ data: [...order].reverse().map(locationSection => ({
        cardId: card.id, currentOwnerId: owner.id, locationId: location.id, locationSection, condition: "NM", quantity: 1,
      })) });
      const deck = await db.deck.create({ data: { ownerUserId: user.id, name: "Section route" } });
      await db.deckCard.create({ data: {
        deckId: deck.id, cardId: card.id, oracleId: card.oracleId, cardName: card.name, quantity: order.length,
      } });
      await context.addCookies([{ name: "mtg_inventory_session", value: await createStoredSession(db, user), url: baseURL! }]);
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/card-hunt?deckId=" + deck.id);
      await page.getByRole("button", { name: "Find cards", exact: true }).click();
      const expected = order.map(label => "Box 7 / " + label);
      const hunt = page.getByRole("region", { name: "Hunt results" });
      const sections = hunt.getByRole("cell").filter({ hasText: /^Box 7 \/ / });
      await expect(sections).toHaveText(expected);
      await hunt.getByRole("button", { name: "Ascending" }).click();
      await expect(sections).toHaveText([...expected].reverse());
      await page.goto("/card-hunt?mode=bulk");
      const bulk = page.getByRole("region", { name: "Bulk cleanup", exact: true });
      const bulkSections = bulk.getByRole("cell").filter({ hasText: /^Box 7 \/ / });
      await expect(bulkSections).toHaveText(expected);
      await bulk.locator("select").filter({ has: page.getByRole("option", { name: "Fewer sections" }) }).selectOption("FEWER_SECTIONS");
      await expect(bulkSections).toHaveText(expected);
    } finally {
      await db.$disconnect();
    }
  });
}
