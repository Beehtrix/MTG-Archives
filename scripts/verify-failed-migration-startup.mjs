import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";

const target = new URL(process.env.DATABASE_URL);
assert.equal(process.env.MTG_LOCAL_PILOT_TEST, "1");
assert(["127.0.0.1","localhost"].includes(target.hostname));
assert(["/import_integrity","/migration_recovery_1114"].includes(target.pathname));
const schema = "migration_check_" + randomUUID().replaceAll("-", "");
const db = new PrismaClient();
target.searchParams.set("schema", schema);

async function probe(expectPause) {
  const child = spawn(process.execPath, ["scripts/failed-migration-startup.mjs","19"], {
    env: {...process.env, DATABASE_URL: target.toString()},
    stdio: ["ignore","pipe","pipe"],
  });
  const close = once(child,"close");
  let log = "";
  let sawPause = false;
  let timedOut = false;
  child.stderr.on("data", data => {
    log += data.toString();
    if (expectPause && !sawPause && log.includes("Web startup is paused")) {
      sawPause = true;
      child.kill("SIGTERM");
    }
  });
  const timeout = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, 15000);
  try {
    const [code, signal] = await close;
    assert.equal(timedOut,false,log);
    assert.equal(sawPause,expectPause,log);
    assert.equal(code,expectPause ? 0 : 19,log);
    assert.equal(signal,null,log);
    if (expectPause) {
      assert.match(log,/fixture_failed/);
      assert.doesNotMatch(log,/fixture_finished|fixture_rolled_back/);
    }
  } finally { clearTimeout(timeout); }
}

try {
  await db.$executeRawUnsafe(`CREATE SCHEMA "${schema}"`);
  await db.$executeRawUnsafe(`CREATE TABLE "${schema}"."_prisma_migrations"
    (id text PRIMARY KEY, migration_name text NOT NULL, started_at timestamptz DEFAULT now(),
     finished_at timestamptz, rolled_back_at timestamptz)`);
  await db.$executeRawUnsafe(`INSERT INTO "${schema}"."_prisma_migrations"
    (id,migration_name,finished_at,rolled_back_at) VALUES
    ('1','fixture_finished',now(),NULL),('2','fixture_rolled_back',NULL,now())`);
  await probe(false);
  await db.$executeRawUnsafe(`INSERT INTO "${schema}"."_prisma_migrations" (id,migration_name)
    VALUES ('3','fixture_failed')`);
  await probe(true);
  console.log("PASS recorded failure holds startup, names only unfinished migrations and exits on SIGTERM");
} finally {
  await db.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
  await db.$disconnect();
}
