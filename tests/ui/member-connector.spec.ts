import { seedMemberPriceDigest } from "../../scripts/ci/member-price-digest-fixture";
import { test, expect } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { createStoredSession } from "../../lib/auth-sessions";
import { publicWishlistLink } from "../../lib/public-inventory-link";
import {
  CONNECTOR_CLIENT_ID,
  pkceChallenge,
} from "../../lib/scan-connector-policy";

for (const [label, width, allowWrite] of [
  ["desktop", 1280, true],
  ["phone", 390, false],
] as const) {
  test(
    label + " member consent, MCP access and revocation",
    async ({ page, context, baseURL }) => {
      test.skip(
        process.env.MTG_MEMBER_CONNECTOR_UI !== "1",
        "Requires disposable connector review",
      );
      test.setTimeout(180000);
      expect(baseURL).toBe("http://127.0.0.1:13665");
      const database = new URL(process.env.DATABASE_URL!);
      expect(database.hostname).toBe("127.0.0.1");
      expect(["/acquisition_integrity", "/member_connector_review"]).toContain(
        database.pathname,
      );
      const db = new PrismaClient(),
        id = "connector-ui-" + randomUUID(),
        verifier = randomUUID() + randomUUID();
      const redirect = "https://chatgpt.com/connector_platform_oauth_redirect",
        resource = baseURL + "/api/scan-connector/mcp";
      const query = new URLSearchParams({
        client_id: CONNECTOR_CLIENT_ID,
        redirect_uri: redirect,
        response_type: "code",
        resource,
        scope: "archive:read archive:write",
        state: randomUUID(),
        code_challenge_method: "S256",
        code_challenge: pkceChallenge(verifier),
      });
      try {
        await db.player.create({ data: { id, name: id, displayName: id } });
        const user = await db.user.create({
          data: {
            id,
            username: id,
            displayName: "Connector review",
            passwordHash: randomUUID(),
            playerId: id,
          },
        });
        await context.addCookies([
          {
            name: "mtg_inventory_session",
            value: await createStoredSession(db, user),
            url: baseURL!,
          },
        ]);
        // Playwright routes the initial form POST, but a browser following its
        // HTTP redirect can bypass a route on the external callback address.
        // Submit the real request locally and capture what our server issued.
        const grant = { status: 0, location: "" };
        await page.route(baseURL + "/api/scan-connector/authorize", async route => {
          const response = await route.fetch({ maxRedirects: 0 });
          grant.status = response.status();
          grant.location = response.headers().location ?? "";
          await route.fulfill({ status: 200, contentType: "text/plain", body: "Local OAuth callback" });
        });
        await page.setViewportSize({ width, height: 844 });
        await page.goto("/settings/connections/authorize?" + query);
        const write = page.getByRole("checkbox", {
          name: /make changes to your archive/i,
        });
        await expect(write).not.toBeChecked();
        if (allowWrite) await write.check();
        await expect(
          page.getByRole("button", { name: "Connect account" }),
        ).toBeVisible();
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth,
          ),
        ).toBe(true);
        await page.getByRole("button", { name: "Connect account" }).click();
        await expect(page.getByText("Local OAuth callback", { exact: true })).toBeVisible();
        expect(grant.status).toBe(303);
        const callback = new URL(grant.location);
        expect(callback.origin + callback.pathname).toBe(redirect);
        expect(callback.searchParams.get("state")).toBe(query.get("state"));
        const exchange = await page.request.post("/api/scan-connector/token", {
          form: {
            client_id: CONNECTOR_CLIENT_ID,
            redirect_uri: redirect,
            grant_type: "authorization_code",
            resource,
            code: callback.searchParams.get("code")!,
            code_verifier: verifier,
          },
        });
        expect(exchange.status()).toBe(200);
        const token = await exchange.json();
        expect(token.scope).toBe(
          allowWrite ? "archive:read archive:write" : "archive:read",
        );
        async function call(name: string, args: Record<string, unknown> = {}) {
          const response = await page.request.post(resource, {
            headers: {
              Authorization: "Bearer " + token.access_token,
              Accept: "application/json, text/event-stream",
            },
            data: {
              jsonrpc: "2.0",
              id: 1,
              method: "tools/call",
              params: { name, arguments: args },
            },
          });
          expect(response.status()).toBe(200);
          return (await response.json()).result;
        }
        expect(
          JSON.parse((await call("search_inventory")).content[0].text)
            .totalCopies,
        ).toBe(0);
        const exportDeck = await db.deck.create({ data: {
          name: "Review list", ownerUserId: id, visibility: "PRIVATE",
          cards: { create: { section: "SIDEBOARD", quantity: 2, cardName: "Unresolved fixture" } },
        } });
        const deckFile = JSON.parse((await call("export_decklist", { deckId: exportDeck.id })).content[0].text);
        const download = await page.request.get(deckFile.downloadUrl);
        expect(download.ok()).toBe(true);
        expect(await download.text()).toBe(deckFile.text);
        expect(deckFile.text).toBe("Sideboard\n2 Unresolved fixture\n");
        expect(download.headers()["content-disposition"]).toContain(deckFile.filename);
        const digestDay = "2026-09-21";
        await seedMemberPriceDigest(db, id, digestDay, "Annotated fixture card");
        const digestResult = JSON.parse((await call("get_price_digest", { observedDate: digestDay })).content[0].text);
        const correctionResult = JSON.parse((await call("get_price_digest", { observedDate: digestDay, section: "retractions" })).content[0].text);
        await page.goto("/pricing/digest/" + digestDay);
        await expect(page.getByRole("heading", { name: digestResult.title })).toBeVisible();
        await expect(page.getByRole("region", { name: "Pricing digest movements" })).toContainText(digestResult.rows[0].cardName);
        await expect(page.getByRole("region", { name: "Corrected Pricing alerts" })).toContainText(correctionResult.rows[0].cardName);
        await expect(page.getByText("Showing the 2 largest impacts of 3 movements.")).toBeVisible();
        const practiceDeck = await db.deck.create({ data: {
          ownerUserId: id, name: "Sample fixture", visibility: "PRIVATE",
          cards: { create: Array.from({ length: 10 }, (_, i) => ({ cardName: "Sample card " + i, quantity: 1 })) },
        } });
        const practice = { deckId: practiceDeck.id, seed: "site-parity" };
        const hand = JSON.parse((await call("sample_deck_hand", practice)).content[0].text);
        await page.goto("/decks/" + practiceDeck.id + "/hands");
        await page.getByText("Reproduce a hand with a seed").click();
        await page.getByLabel("Simulation seed").fill(hand.seed);
        await page.getByRole("button", { name: "Deal seeded hand" }).click();
        const handCards = page.getByRole("region", { name: "Sample hand cards" }).locator("article");
        await expect(handCards).toHaveCount(7);
        for (const [index, card] of hand.hand.entries()) await expect(handCards.nth(index)).toContainText(card.name);
        const edit = await call("create_location", { name: "Review box" });
        if (allowWrite)
          expect(JSON.parse(edit.content[0].text).name).toBe("Review box");
        else expect(edit.isError).toBe(true);
        const delivery = await call("set_notification_delivery_preferences", { channel: "email", cardRequests: true });
        if (allowWrite) expect(JSON.parse(delivery.content[0].text).preferences.cardRequests).toBe(true);
        else expect(delivery.isError).toBe(true);
        await page.goto("/settings/email");
        const requests = page.getByRole("checkbox", { name: "Email new card requests from visitors" });
        await expect(requests).toBeChecked({ checked: allowWrite });
        await page.getByRole("checkbox", { name: "Email trade activity" }).check();
        await page.getByRole("button", { name: "Save email preferences" }).click();
        await expect(page.getByText("Email preferences saved.")).toBeVisible();
        const saved = JSON.parse((await call("get_notification_delivery_preferences")).content[0].text);
        expect(saved.email).toEqual({ trades: true, wishlistDigest: false, cardRequests: allowWrite });
        await db.user.update({ where: { id }, data: { bulkCleanupEnabled: true, bulkCleanupMaxCopies: 1 } });
        const printing = await db.card.create({ data: { id, name: "Cleanup UI fixture", typeLine: "Land", setCode: "tst", collectorNumber: "1", rarity: "common", lang: "en" } });
        const stock = await db.inventoryItem.create({ data: { currentOwnerId: id, cardId: printing.id, quantity: 2, condition: "NM" } });
        const cleanup = await call("preview_member_change", { change: {
          kind: "record_bulk_cleanup", operation: { action: "REMOVE" }, selected: [{ id: stock.id, quantity: 1 }],
        } });
        if (allowWrite) {
          expect(cleanup.isError).toBeFalsy();
          const preview = JSON.parse(cleanup.content[0].text);
          expect(preview.summary.quantity).toBe(1);
          expect(await db.bulkCleanupAction.count({ where: { actorUserId: id } })).toBe(0);
          const confirmed = await call("confirm_member_change", { confirmationToken: preview.confirmationToken });
          expect(JSON.parse(confirmed.content[0].text).result.status).toBe("APPLIED");
          await page.goto("/card-hunt?mode=bulk");
          await page.getByText("Recent cleanup history", { exact: true }).click();
          await expect(page.getByText(/Removed 1 copy/)).toBeVisible();
        } else {
          expect(cleanup.isError).toBe(true);
          expect((await db.inventoryItem.findUniqueOrThrow({ where: { id: stock.id } })).quantity).toBe(2);
        }
        const updateAlerts = await call("set_price_alert_settings", { changes: { minPercent: 14.25 } });
        if (allowWrite) expect(JSON.parse(updateAlerts.content[0].text).minPercent).toBe(14.25);
        else expect(updateAlerts.isError).toBe(true);
        await page.goto("/settings/pricing-alerts");
        const percent = page.getByLabel("Minimum percent", { exact: true });
        await expect(percent).toHaveValue(allowWrite ? "14.25" : "25");
        await expect(percent).toHaveAttribute("max", "10000");
        await percent.fill("20000");
        expect(await percent.evaluate(element => (element as HTMLInputElement).validity.rangeOverflow)).toBe(true);
        // Exercise server validation independently of native browser validation.
        await percent.evaluate(element => element.removeAttribute("max"));
        await page.getByRole("button", { name: "Save Pricing digest" }).click();
        await expect(page.getByRole("alert").filter({ hasText: /minimum percent/i })).toBeVisible();
        await expect(percent).toHaveValue(allowWrite ? "14.25" : "25");
        await percent.fill("11.75");
        await page.getByRole("button", { name: "Save Pricing digest" }).click();
        await expect(page.getByText("Preferences saved.")).toBeVisible();
        expect(JSON.parse((await call("get_price_alert_settings")).content[0].text).minPercent).toBe(11.75);
        await page.goto("/decks");
        await page.getByRole("button", { name: /Unlock/ }).first().click();
        await page.getByPlaceholder("Folder name", { exact: true }).fill("Browser folder");
        await page.getByRole("button", { name: "Create folder", exact: true }).click();
        const folderNav = page.getByRole("navigation", { name: "Deck folders" });
        await expect(folderNav.getByRole("button", { name: "Browser folder", exact: true })).toBeVisible();
        const folder = await db.deckFolder.findFirstOrThrow({ where: { ownerUserId: id, name: "Browser folder" } });
        const folderPreview = await call("preview_member_change", { change: { kind: "manage_deck_folder",
          operation: { type: "rename", folderId: folder.id, name: "Renamed through ChatGPT" } } });
        if (allowWrite) {
          const preview = JSON.parse(folderPreview.content[0].text);
          expect(preview.summary.newName).toBe("Renamed through ChatGPT");
          const saved = await call("confirm_member_change", { confirmationToken: preview.confirmationToken });
          expect(JSON.parse(saved.content[0].text).result.name).toBe("Renamed through ChatGPT");
          await page.reload();
          await expect(folderNav.getByRole("button", { name: "Renamed through ChatGPT", exact: true })).toBeVisible();
        } else {
          expect(folderPreview.isError).toBe(true);
          await expect(folderNav.getByRole("button", { name: "Browser folder", exact: true })).toBeVisible();
        }
        await page.goto("/settings/connections");
        const grants = page.getByRole("region", { name: "Connected accounts" });
        await expect(grants.getByText(/Read archive/)).toBeVisible();
        if (allowWrite)
          await expect(grants.getByText(/Change archive/)).toBeVisible();
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth,
          ),
        ).toBe(true);
        await grants.getByRole("button", { name: "Revoke access" }).click();
        await expect(grants.getByText(/Revoked/)).toBeVisible();
        expect((await call("search_inventory")).isError).toBe(true);
      } finally {
        await db.inventoryAuditLog.deleteMany({
          where: { changedByUserId: id },
        });
        await db.bulkCleanupAction.deleteMany({ where: { actorUserId: id } });
        await db.inventoryItem.deleteMany({ where: { currentOwnerId: id } });
        await db.card.deleteMany({ where: { id } });
        await db.inventoryLocation.deleteMany({ where: { ownerPlayerId: id } });
        await db.user.deleteMany({ where: { id } });
        await db.player.deleteMany({ where: { id } });
        await db.$disconnect();
      }
    },
  );
}

test("saved set wishes return after the last copy leaves", async ({ page, context, browser, baseURL }) => {
  test.skip(process.env.MTG_MEMBER_CONNECTOR_UI !== "1", "Requires disposable review database");
  test.setTimeout(120_000);
  expect(baseURL).toBe("http://127.0.0.1:13665");
  const database = new URL(process.env.DATABASE_URL!);
  expect([database.hostname, database.pathname]).toEqual(["127.0.0.1", "/acquisition_integrity"]);
  const db = new PrismaClient();
  const id = "set-wish-ui-" + randomUUID(), printing = randomUUID(), name = "Set wish " + printing.slice(0, 8);
  const guest = await browser.newContext({ baseURL });
  try {
    await db.player.create({ data: { id, name: id, displayName: id } });
    const user = await db.user.create({ data: { id, username: id, displayName: id, passwordHash: randomUUID(),
      playerId: id, publicWishlistCategories: ["sets"] } });
    await context.addCookies([{ name: "mtg_inventory_session", value: await createStoredSession(db, user), url: baseURL! }]);
    await db.card.create({ data: { id: printing, scryfallId: printing, name, setCode: "tst", collectorNumber: "7", lang: "en", rarity: "common", typeLine: "Artifact" } });
    await db.collectorWishlistItem.create({ data: { ownerUserId: id, cardName: name, setCode: "tst",
      preferredFinish: "foil", collectorNumber: "7", mode: "variants", targetKey: printing + ":foil" } });
    const visitor = await guest.newPage();
    const publicPath = publicWishlistLink(id);
    await page.goto("/wishlist?reason=sets");
    await expect(page.getByText(name, { exact: true })).toBeVisible();
    await visitor.goto(publicPath);
    await expect(visitor.locator("main")).toContainText(name);
    const lot = await db.inventoryItem.create({ data: { currentOwnerId: id, cardId: printing, foilStatus: "FOIL", quantity: 1, language: "EN", condition: "NM" } });
    await page.reload();
    await expect(page.getByText("No missing Set Completion wishes.")).toBeVisible();
    await visitor.reload();
    await expect(visitor.locator("main")).not.toContainText(name);
    await page.setViewportSize({width:390,height:844});
    await page.getByRole("link", {name:"Manage all saved wishes"}).click();
    await expect(page.getByText(name, {exact:true})).toBeVisible();
    await db.inventoryItem.update({ where: { id: lot.id }, data: { quantity: 0 } });
    await page.getByRole("link", {name:"Show missing wishes"}).click();
    await expect(page.getByText(name, {exact:true})).toBeVisible();
    await visitor.reload();
    await expect(visitor.locator("main")).toContainText(name);
  } finally {
    await guest.close();
    await db.inventoryItem.deleteMany({where:{cardId:printing,currentOwnerId:id}});
    await db.user.deleteMany({where:{id}});
    await db.player.deleteMany({where:{id}});
    await db.card.deleteMany({where:{id:printing}});
    await db.$disconnect();
  }
});

test("account directory and delivery health require Admin Mode and separate checkboxes", async ({ page, context, baseURL }) => {
  test.skip(process.env.MTG_MEMBER_CONNECTOR_UI !== "1", "Requires disposable connector review");
  test.setTimeout(120_000);
  expect(baseURL).toBe("http://127.0.0.1:13665");
  const database = new URL(process.env.DATABASE_URL!);
  expect(database.hostname).toBe("127.0.0.1");
  expect(["/acquisition_integrity", "/member_connector_review"]).toContain(database.pathname);
  const db = new PrismaClient(), id = "admin-directory-ui-" + randomUUID(), verifier = randomUUID() + randomUUID();
  let callback = "";
  try {
    const user = await db.user.create({ data: { id, username: id, displayName: id, passwordHash: randomUUID(), role: "ADMIN" } });
    await context.addCookies([{ name: "mtg_inventory_session", value: await createStoredSession(db, user), url: baseURL! }]);
    const query = new URLSearchParams({
      client_id: CONNECTOR_CLIENT_ID, redirect_uri: "https://chatgpt.com/connector_platform_oauth_redirect",
      response_type: "code", resource: baseURL + "/api/scan-connector/mcp", scope: "archive:read admin:users:read admin:deliveries:read",
      state: randomUUID(), code_challenge_method: "S256", code_challenge: pkceChallenge(verifier),
    });
    await page.goto("/settings/connections/authorize?" + query);
    const permission = page.getByRole("checkbox", { name: /administrator account directory/i });
    const health = page.getByRole("checkbox", { name: /administrator notification delivery health/i });
    await expect(permission).toBeDisabled();
    await expect(health).toBeDisabled();
    await context.addCookies([{ name: "mtg_admin_mode", value: "1", url: baseURL! }]);
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.reload();
      await expect(permission).toBeEnabled();
      await expect(permission).not.toBeChecked();
      await expect(health).toBeEnabled();
      await expect(health).not.toBeChecked();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    await permission.check();
    await expect(health).not.toBeChecked();
    await health.check();
    await page.route(baseURL + "/api/scan-connector/authorize", async route => {
      const response = await route.fetch({ maxRedirects: 0 });
      callback = response.headers().location;
      await route.fulfill({ status: 200, contentType: "text/plain", body: "Consent response " + response.status() });
    });
    await page.getByRole("button", { name: "Connect account" }).click();
    await expect(page.getByText("Consent response 303", { exact: true })).toBeVisible();
    await page.goto("/settings/connections");
    await expect(page.getByText(/Read administrator account directory/)).toBeVisible();
    await expect(page.getByText(/Read administrator notification delivery health/)).toBeVisible();
    const tokenResponse = await page.request.post("/api/scan-connector/token", { form: {
      grant_type: "authorization_code", client_id: CONNECTOR_CLIENT_ID, redirect_uri: query.get("redirect_uri")!,
      resource: query.get("resource")!, code_verifier: verifier, code: new URL(callback).searchParams.get("code")!,
    } });
    expect(tokenResponse.ok()).toBe(true);
    const access = await tokenResponse.json();
    const job = await db.notificationDeliveryJob.create({ data: {
      transport: id, sourceId: id, sourceType: "UI fixture", destinationKey: id, status: "FAILED", payloadJson: {}, attemptCount: 1,
      attempts: { create: { attemptNumber: 1, startedAt: new Date(), status: "FAILED" } },
    } });
    const response = await page.request.post(query.get("resource")!, {
      headers: { Authorization: "Bearer " + access.access_token, Accept: "application/json, text/event-stream" },
      data: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_admin_delivery_health", arguments: { transport: id } } },
    });
    const result = JSON.parse((await response.json()).result.content[0].text);
    expect(result.byStatus.FAILED).toBe(1);
    expect(result.rows[0].id).toBe(job.id);
    await page.goto("/admin/notifications?q=" + id);
    const recent = page.getByRole("region", { name: "Recent delivery jobs" });
    await expect(recent.getByText("FAILED", { exact: true })).toBeVisible();
    await recent.getByText("Recent attempt history").click();
    await expect(recent.getByText(/#1 FAILED/)).toBeVisible();
  } finally {
    await db.notificationDeliveryJob.deleteMany({ where: { transport: id, sourceId: id } });
    await db.user.deleteMany({ where: { id } });
    await db.$disconnect();
  }
});

test("inbox pages show older activity and mark only notifications present at page load", async ({ page, context, baseURL }) => {
  test.skip(process.env.MTG_MEMBER_CONNECTOR_UI !== "1", "Requires disposable connector review");
  test.setTimeout(120_000);
  expect(baseURL).toBe("http://127.0.0.1:13665");
  const database = new URL(process.env.DATABASE_URL!);
  expect(database.hostname).toBe("127.0.0.1");
  expect(["/acquisition_integrity", "/member_connector_review"]).toContain(database.pathname);
  const db = new PrismaClient();
  const id = "inbox-ui-" + randomUUID();
  try {
    const user = await db.user.create({ data: { id, username: id, passwordHash: randomUUID(), displayName: id } });
    await context.addCookies([{ name: "mtg_inventory_session", value: await createStoredSession(db, user), url: baseURL! }]);
    const message = { recipientUserId: id, category: "test", type: "test" };
    await db.notification.createMany({
      data: Array.from({ length: 251 }, (_, i) => ({ ...message, title: "Notification " + i, createdAt: new Date(1000 * i) })),
    });
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto("/notifications?pageSize=250");
    await expect(page.locator("article")).toHaveCount(250);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("navigation", { name: "Notifications pagination" }).getByRole("link", { name: "Next", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Notification 0", exact: true })).toBeVisible();
    await db.notification.create({ data: { ...message, title: "Later arrival" } });
    await page.getByRole("button", { name: "Mark all read (251)", exact: true }).click();
    await expect(page.getByRole("button", { name: "Mark all read (1)", exact: true })).toBeVisible();
    expect(await db.notification.findMany({ where: { recipientUserId: id, readAt: null }, select: { title: true } })).toEqual([{ title: "Later arrival" }]);
  } finally {
    await db.user.deleteMany({ where: { id } });
    await db.$disconnect();
  }
});
