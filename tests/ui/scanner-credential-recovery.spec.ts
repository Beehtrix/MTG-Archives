import { expect, test } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { createStoredSession } from "../../lib/auth-sessions";
import { manageAcquisitionBatch } from "../../lib/acquisition-batch-lifecycle";
import { scannerSiteEpoch } from "../../lib/scanner-control-files";
import { scannerSecret } from "../../lib/scanner-protocol";
import { claimScannerRun, createScannerBatch } from "../../lib/scanner-runs";
import { claimScannerPairing, createScannerPairing, recordScannerPulse, revokeScannerAgent } from "../../lib/scanner-store";

for (const width of [1280, 390]) {
  test("owner recovers an interrupted empty scanner segment at width " + width, async ({ context, page, baseURL }) => {
    test.skip(process.env.MTG_SCANNER_CREDENTIAL_REVIEW !== "1", "Requires the disposable scanner review database.");
    test.setTimeout(120_000);
    expect(baseURL).toBe("http://127.0.0.1:13665");
    const url = new URL(process.env.DATABASE_URL!);
    expect(url.hostname).toBe("127.0.0.1");
    expect(url.pathname).toBe("/acquisition_integrity");
    expect(path.basename(process.env.UPLOADS_DATA_PATH!)).toBe("scanner-credential-review");
    const id = "recovery-ui-" + randomUUID(), agentId = randomUUID(), secret = scannerSecret();
    const db = new PrismaClient();
    try {
      await db.player.create({ data: { id, name: id, displayName: id } });
      const user = await db.user.create({ data: { id, playerId: id, username: id, displayName: id, passwordHash: randomUUID() } });
      const location = await db.inventoryLocation.create({ data: { name: id, normalizedName: id, ownerPlayerId: id } });
      const actor = { userId: id, adminMode: false };
      const pair = await createScannerPairing(db, id);
      await claimScannerPairing(db, { version: 1, pairCode: pair.code, agentId, secret, name: "Synthetic scanner" });
      const source = { id: "fixture-wia", name: "Fixture source", backend: "fixture", source: "Wia", qualification: "GenericUnqualified" };
      const token = "Bearer " + agentId + "." + secret;
      await recordScannerPulse(db, token, { version: 1, agentVersion: "fixture", devices: [source] });
      const epoch = await scannerSiteEpoch();
      const run = await createScannerBatch(db, actor, { requestKey: randomUUID(), agentId, deviceId: source.id, locationId: location.id,
        section: "", quantity: 2, loadedCount: 2, operatorLoadedSimplexFronts: true, settings: { dpi: 300, widthInches: 2.6, heightInches: 3.6,
          horizontalPlacement: "Start", duplex: false, color: "RGB", autoCrop: false, deskew: false, removeBlank: false } }, epoch);
      await claimScannerRun(db, token, { version: 1, epoch, runId: run.runId, executionId: randomUUID() }, epoch);
      await context.addCookies([{ name: "mtg_inventory_session", value: await createStoredSession(db, user), url: baseURL! }]);
      await page.setViewportSize({ width, height: 844 });
      await page.goto("/imports/batches?view=all");
      const close = page.getByRole("button", { name: "Close segment with no feed" });
      await expect(close).toHaveCount(0);
      await revokeScannerAgent(db, id, agentId);
      if (width === 390) await manageAcquisitionBatch(db, actor, run.sessionId, "trash");
      await page.goto("/imports/batches?view=" + (width === 390 ? "trash" : "all"));
      await expect(close).toBeVisible();
      await expect(close).toBeDisabled();
      await page.getByRole("checkbox", { name: /I observed no cards feed/ }).check();
      await close.click();
      await expect.poll(async () => (await db.scannerRun.findUniqueOrThrow({ where: { id: run.runId } })).status).toBe("DRAINED");
      await expect(close).toHaveCount(0);
      expect((await db.acquisitionSession.findUniqueOrThrow({ where: { id: run.sessionId } })).scannerReserved).toBe(0);
      expect(await db.inventoryItem.count({ where: { currentOwnerId: id } })).toBe(0);
    } finally {
      // The hosted runner retires the database and private marker directory together.
      await db.$disconnect();
    }
  });
}
