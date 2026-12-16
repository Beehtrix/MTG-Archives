import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { Client } from "pg";
import { interruptLegacyPricingRefresh } from "../lib/pricing-legacy-interruption";

async function main() {
  assert.equal(process.env.MTG_LOCAL_PILOT_TEST, "1", "Local/CI database opt-in required");
  const url = new URL(process.env.PRICING_DATABASE_URL || "");
  assert(["postgres:", "postgresql:"].includes(url.protocol));
  assert(["127.0.0.1", "localhost", "pricing-postgres"].includes(url.hostname));
  for (const key of url.searchParams.keys()) assert.equal(key, "schema");
  url.search = "";
  const env = { ...process.env };
  for (const key of ["PGHOST", "PGHOSTADDR", "PGPORT", "PGDATABASE", "PGSERVICE", "PGSERVICEFILE"]) delete env[key];
  url.pathname = "/postgres";
  const admin = new Client({ connectionString: url.href });
  const name = "pricing_restart_" + randomUUID().replaceAll("-", "");
  await admin.connect();
  let created = false;
  url.pathname = "/" + name;
  const db = new Client({ connectionString: url.href });
  const responses: ServerResponse[] = [];
  const server = createServer((req, res) => {
    assert.equal(req.url, "/prices");
    responses.push(res);
  });
  const children = new Map<ChildProcess, Promise<[number | null, NodeJS.Signals | null]>>();
  const jobs = () => db.query("SELECT * FROM price_import_jobs ORDER BY created_at, id").then(result => result.rows);
  try {
    await admin.query('CREATE DATABASE "' + name + '"');
    created = true;
    await db.connect();
    await db.query(`CREATE TABLE "Card" (id text PRIMARY KEY, "mtgjsonUuid" text,
      prices jsonb, "priceLastFetchedAt" timestamptz);
      INSERT INTO "Card" VALUES ('test-card', 'fixture', '{"other":true}', NULL)`);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const addr = server.address();
    assert(addr && typeof addr === "object");
    const childEnv = {
      ...env, PRICING_DATABASE_URL: url.href, APP_DATABASE_URL: url.href,
      PRICING_WORKER_ID: "same-configured-worker-name",
      PRICING_AUTO_SCHEDULE_ENABLED: "1", PRICING_DAILY_IDENTIFIER_MAPPING_ENABLED: "0",
      PRICING_RAW_ARCHIVE_RETENTION_ENABLED: "0", PRICING_ARCHIVE_MAINTENANCE_ENABLED: "0",
      MTGJSON_ALL_PRICES_URL: "http://127.0.0.1:" + addr.port + "/prices",
    };
    function start(daily = true) {
      const child = spawn(process.execPath, ["--import", "tsx", "scripts/pricing-worker.ts", "--once"], {
        env: { ...childEnv, PRICING_DAILY_REFRESH_ENABLED: daily ? "1" : "0" },
        stdio: ["ignore", "ignore", "pipe"], timeout: 90_000, killSignal: "SIGKILL",
      });
      let error = "";
      child.stderr.on("data", data => { error = (error + data.toString()).slice(-900); });
      const ended = once(child, "close") as Promise<[number | null, NodeJS.Signals | null]>;
      children.set(child, ended);
      return { child, ended, async success() {
        const [code] = await ended;
        assert.equal(code, 0, error.replaceAll(url.href, "[fixture]"));
      } };
    }
    async function waitingForFeed(count: number) {
      const end = Date.now() + 60_000;
      while (responses.length < count && Date.now() < end) await delay(50);
      assert.equal(responses.length, count, "Expected a live import waiting at the loopback feed");
    }

    await start(false).success();
    await db.query("INSERT INTO price_import_jobs (id,type,status) VALUES ('manual','MTGJSON_REFRESH_ALL','QUEUED')");
    const first = start();
    await waitingForFeed(1);
    const active = await jobs();
    assert.equal(active.length, 2);
    assert(active.every(job => job.status === "RUNNING" && job.worker_run_id === active[0].worker_run_id));
    const scheduled = active.find(job => job.id !== "manual")!;
    // Age, reused worker name and an idle heartbeat from another process do not prove death.
    await db.query("UPDATE price_worker_runs SET started_at = now() - interval '3 days' WHERE id = $1", [scheduled.worker_run_id]);
    await db.query("UPDATE price_import_jobs SET processed_count = 7 WHERE id = $1", [scheduled.id]);
    await start().success();
    assert((await jobs()).every(job => job.status === "RUNNING"));
    assert.equal(responses.length, 1);
    first.child.kill("SIGKILL");
    assert.equal((await first.ended)[1], "SIGKILL");
    responses[0].destroy();

    await start(false).success();
    const failed = await jobs();
    assert.equal(failed.length, 2);
    assert(failed.every(job => job.status === "FAILED" && job.finished_at && job.interrupted));
    assert.equal(failed.find(job => job.id === scheduled.id)?.processed_count, 7);
    assert.equal((await db.query("SELECT status FROM price_worker_runs WHERE id=$1", [scheduled.worker_run_id])).rows[0].status, "FAILED");

    const retry = start();
    await waitingForFeed(2);
    await start().success();
    responses[1].end(JSON.stringify({ data: { fixture: { paper: { tcgplayer: {
      retail: { normal: { "2026-06-30": 1.25 } },
    } } } } }));
    await retry.success();
    await start().success();
    const final = await jobs();
    assert.equal(responses.length, 2);
    assert.equal(final.length, 3);
    const replacement = final.find(job => job.status === "SUCCEEDED");
    assert(replacement);
    assert.equal(replacement.payload_json.retryOf, scheduled.id);
    assert.equal(replacement.processed_count, 1);
    assert.equal(replacement.inserted_count, 1);
    const schedules = (await db.query("SELECT * FROM price_scheduler_runs")).rows;
    assert.equal(schedules.length, 1);
    assert.equal(schedules[0].job_id, replacement.id);
    assert.equal((await db.query("SELECT price FROM price_snapshots")).rows[0].price, "1.2500");

    const card = (await db.query('SELECT prices, "priceLastFetchedAt" FROM "Card"')).rows[0];
    assert.equal(card.prices.other, true);
    assert.equal(card.prices.mtgjson.tcgplayer.normal.retail.USD.amount, 1.25);
    assert(card.priceLastFetchedAt);

    const plan = spawn(process.execPath, ["--import", "tsx", "scripts/pricing-raw-retention-pass.ts"], { env: childEnv, stdio: ["ignore", "pipe", "inherit"], timeout: 30_000 });
    let output = "";
    plan.stdout.on("data", data => { output += data.toString(); });
    assert.equal((await once(plan, "close"))[0], 0);
    assert.equal(JSON.parse(output).activeImports, 0);

    await db.query("INSERT INTO price_worker_runs (id,worker_id,status) VALUES ('old-run','historical','RUNNING')");
    await db.query("INSERT INTO price_import_jobs (id,type,status) VALUES ('old-job','MTGJSON_REFRESH_ALL','RUNNING')");
    const history = async () => (await db.query("SELECT to_jsonb(r) AS run, to_jsonb(j) AS job FROM price_worker_runs r, price_import_jobs j WHERE r.id='old-run' AND j.id='old-job'")).rows;
    const legacy = await history();
    await start().success();
    assert.deepEqual(await history(), legacy);
    const actor = { id: "fixture-admin", username: "Fixture admin" };
    const interrupt = (id: string, verified = true) => interruptLegacyPricingRefresh(url.href, id, actor, verified);
    await assert.rejects(interrupt("old-job", false), /verified/);
    assert.deepEqual(await history(), legacy);
    await db.query("UPDATE price_import_jobs SET processed_count=37, error='original note', requested_by='original requester' WHERE id='old-job'");
    await db.query("INSERT INTO price_import_jobs(id,type,status,worker_run_id) VALUES ('owned-running','MTGJSON_REFRESH_ALL','RUNNING','old-run'), ('old-mapping','MTGJSON_MAP_IDENTIFIERS','RUNNING',NULL)");
    assert.equal(await interrupt("owned-running"), false);
    assert.equal(await interrupt("old-mapping"), false);
    const old = (await history())[0];
    const results = await Promise.all([interrupt("old-job"), interrupt("old-job")]);
    assert.deepEqual(results.sort(), [false, true]);
    const resolved = (await history())[0];
    assert.deepEqual(resolved.run, old.run);
    assert.deepEqual(resolved.job, { ...old.job, status: "FAILED", interrupted: true, finished_at: resolved.job.finished_at, error: resolved.job.error });
    assert.ok(resolved.job.finished_at);
    assert.match(resolved.job.error, /^original note\nMarked interrupted by Fixture admin/);
    const receipts = await db.query("SELECT metadata_json FROM price_worker_logs WHERE metadata_json->>'jobId'='old-job'");
    assert.deepEqual(receipts.rows, [{ metadata_json: { jobId: "old-job", actorUserId: actor.id, actorUsername: actor.username, workerStoppedVerified: true } }]);
    await db.query("UPDATE price_scheduler_runs SET job_id='old-job' WHERE job_id=$1", [replacement.id]);
    const beforeRestart = await jobs();
    await start().success();
    assert.deepEqual(await jobs(), beforeRestart, "manual interruption preserves the historical schedule without replaying its feed");
    console.log("PASS: dead worker and both claims settled, live and legacy claims preserved, daily retry deduplicated, retention plan unblocked.");
  } finally {
    for (const [child, ended] of children) {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      await ended;
    }
    server.closeAllConnections();
    if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
    await db.end();
    if (created) await admin.query('DROP DATABASE "' + name + '"');
    await admin.end();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
