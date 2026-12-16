import { test, expect } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { createStoredSession } from "../../lib/auth-sessions";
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
        const edit = await call("create_location", { name: "Review box" });
        if (allowWrite)
          expect(JSON.parse(edit.content[0].text).name).toBe("Review box");
        else expect(edit.isError).toBe(true);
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

test("account directory consent requires Admin Mode and a separate checkbox", async ({ page, context, baseURL }) => {
  test.skip(process.env.MTG_MEMBER_CONNECTOR_UI !== "1", "Requires disposable connector review");
  test.setTimeout(120_000);
  expect(baseURL).toBe("http://127.0.0.1:13665");
  const database = new URL(process.env.DATABASE_URL!);
  expect(database.hostname).toBe("127.0.0.1");
  expect(["/acquisition_integrity", "/member_connector_review"]).toContain(database.pathname);
  const db = new PrismaClient(), id = "admin-directory-ui-" + randomUUID();
  try {
    const user = await db.user.create({ data: { id, username: id, displayName: id, passwordHash: randomUUID(), role: "ADMIN" } });
    await context.addCookies([{ name: "mtg_inventory_session", value: await createStoredSession(db, user), url: baseURL! }]);
    const query = new URLSearchParams({
      client_id: CONNECTOR_CLIENT_ID, redirect_uri: "https://chatgpt.com/connector_platform_oauth_redirect",
      response_type: "code", resource: baseURL + "/api/scan-connector/mcp", scope: "archive:read admin:users:read",
      state: randomUUID(), code_challenge_method: "S256", code_challenge: pkceChallenge(randomUUID() + randomUUID()),
    });
    await page.goto("/settings/connections/authorize?" + query);
    const permission = page.getByRole("checkbox", { name: /administrator account directory/i });
    await expect(permission).toBeDisabled();
    await context.addCookies([{ name: "mtg_admin_mode", value: "1", url: baseURL! }]);
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.reload();
      await expect(permission).toBeEnabled();
      await expect(permission).not.toBeChecked();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    }
    await permission.check();
    await page.route(baseURL + "/api/scan-connector/authorize", async route => {
      const response = await route.fetch({ maxRedirects: 0 });
      await route.fulfill({ status: 200, contentType: "text/plain", body: "Consent response " + response.status() });
    });
    await page.getByRole("button", { name: "Connect account" }).click();
    await expect(page.getByText("Consent response 303", { exact: true })).toBeVisible();
    await page.goto("/settings/connections");
    await expect(page.getByText(/Read administrator account directory/)).toBeVisible();
  } finally {
    await db.user.deleteMany({ where: { id } });
    await db.$disconnect();
  }
});
