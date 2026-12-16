import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { Client } from "pg";
import { createStoredSession } from "../../lib/auth-sessions";

test("admin verifies one legacy refresh on desktop and phone", async ({ page, context, baseURL }) => {
  test.skip(process.env.MTG_MEMBER_CONNECTOR_UI !== "1", "Uses disposable app and pricing databases");
  test.setTimeout(120_000);
  expect(baseURL).toBe("http://127.0.0.1:13665");
  const appUrl = new URL(process.env.DATABASE_URL!);
  const pricingUrl = new URL(process.env.PRICING_DATABASE_URL!);
  expect([appUrl.hostname, appUrl.pathname]).toEqual(["127.0.0.1", "/acquisition_integrity"]);
  expect([pricingUrl.hostname, pricingUrl.pathname]).toEqual(["127.0.0.1", "/pricing_legacy_ui"]);
  const app = new PrismaClient(), db = new Client({ connectionString: pricingUrl.href });
  const id = "legacy-ui-" + randomUUID();
  await db.connect();
  try {
    const admin = await app.user.create({ data: { id, username: id, displayName: id, role: "ADMIN", passwordHash: randomUUID() } });
    await context.addCookies([{ name: "mtg_inventory_session", value: await createStoredSession(app, admin), url: baseURL! }]);
    await db.query("INSERT INTO price_import_jobs(id, type, status, created_at) VALUES ($1,'MTGJSON_REFRESH_ALL','RUNNING',now()-interval '1 year')", [id]);
    await db.query("INSERT INTO price_import_jobs(id, type, status) SELECT $1::text || n, 'MTGJSON_REFRESH_ALL', 'SUCCEEDED' FROM generate_series(1,11) n", [id]);
    const enableAdmin = () => context.addCookies([{ name: "mtg_admin_mode", value: "1", url: baseURL! }]);
    await enableAdmin();
    const area = page.getByRole("region", { name: "Legacy refreshes" });
    const confirm = area.getByRole("checkbox");
    const submit = area.getByRole("button", { name: "Mark interrupted" });
    await page.goto("/admin/prices");
    for (const width of [1280,390]) {
      await page.setViewportSize({width, height: 844});
      await expect(area.getByText(id, { exact: true })).toBeVisible();
      await expect(submit).toBeEnabled();
      expect(await area.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    }
    await submit.click();
    expect(await confirm.evaluate(el => (el as HTMLInputElement).validity.valueMissing)).toBe(true);
    await confirm.check();
    await context.clearCookies({ name: "mtg_admin_mode" });
    await submit.click();
    await expect(page).not.toHaveURL(/\/admin\/prices(?:\?|$)/);
    expect((await db.query("SELECT status FROM price_import_jobs WHERE id=$1", [id])).rows[0].status).toBe("RUNNING");
    await enableAdmin();
    await page.goto("/admin/prices");
    await confirm.check();
    await submit.click();
    await expect(page.getByText(/Refresh marked interrupted\./)).toBeVisible();
    await expect(area).toHaveCount(0);
    const receipt = await db.query("SELECT metadata_json FROM price_worker_logs WHERE metadata_json->>'jobId'=$1", [id]);
    expect(receipt.rows[0].metadata_json.actorUserId).toBe(id);
  } finally {
    await db.query("DELETE FROM price_worker_logs WHERE metadata_json->>'jobId'=$1", [id]);
    await db.query("DELETE FROM price_import_jobs WHERE left(id,length($1::text))=$1", [id]);
    await app.user.deleteMany({ where: { id } });
    await db.end();
    await app.$disconnect();
  }
});
