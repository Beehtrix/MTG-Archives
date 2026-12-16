import { fetchMtgjsonIdentifierMappings } from "../lib/pricing-identifier-stream";
import { waitForPricingDatabase } from "../lib/pricing-database-readiness";
import { spawnSync } from "node:child_process";
import { Client, type QueryResult } from "pg";
import { randomUUID } from "node:crypto";
import { inPricingMaintenanceWindow } from "./pricing-archive-maintenance-window";
import { pricingArchiveCanPauseImports } from "./pricing-archive-authorization";
import os from "node:os";
import {
  extractMtgjsonIdentifierMappings,
  extractMtgjsonPriceSnapshots,
} from "../lib/pricing-mtgjson";
import {
  pricingSummarySchemaSql,
  refreshPricingSummariesSql,
} from "./pricing-summary-sql";
import { pricingSnapshotUpsertSql } from "./pricing-snapshot-upsert-sql";
import { splitArchivedFeed, writeArchivedFeedFile } from "./pricing-archived-feed";

type WorkerOptions = {
  once: boolean;
  intervalMs: number;
  workerId: string;
  databaseUrl: string;
  appDatabaseUrl: string | null;
  mtgjsonAllPricesUrl: string;
  mtgjsonAllIdentifiersUrl: string;
  defaultCurrency: string;
  importBatchSize: number;
  maxCards: number;
  autoScheduleEnabled: boolean;
  dailyRefreshEnabled: boolean;
  dailyIdentifierMappingEnabled: boolean;
  backupDir: string | null;
};

const args = new Set(process.argv.slice(2));

function envInt(name: string, fallback: number) {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function envBool(name: string, fallback: boolean) {
  const raw = process.env[name];
  if (!raw) return fallback;
  return ["1", "true", "yes", "on"].includes(raw.toLowerCase());
}

function redactDatabaseUrl(url: string) {
  try {
    const parsed = new URL(url);
    parsed.username = parsed.username ? "REDACTED" : "";
    parsed.password = parsed.password ? "REDACTED" : "";
    return parsed.toString();
  } catch {
    return "[invalid database url]";
  }
}

function psqlDatabaseUrl(url: string) {
  const parsed = new URL(url);
  parsed.searchParams.delete("schema");
  return parsed.toString();
}

function options(): WorkerOptions {
  const databaseUrl = process.env.PRICING_DATABASE_URL;
  if (!databaseUrl) {
    throw new Error("PRICING_DATABASE_URL is required for the pricing worker.");
  }

  return {
    once: args.has("--once"),
    intervalMs: envInt("PRICING_WORKER_INTERVAL_MS", 15 * 60 * 1000),
    workerId:
      process.env.PRICING_WORKER_ID ||
      `${os.hostname()}-${process.pid}-${randomUUID().slice(0, 8)}`,
    databaseUrl,
    appDatabaseUrl: process.env.APP_DATABASE_URL || null,
    mtgjsonAllPricesUrl:
      process.env.MTGJSON_ALL_PRICES_URL ||
      `${process.env.MTGJSON_BASE_URL || "https://mtgjson.com/api/v5"}/AllPricesToday.json`,
    mtgjsonAllIdentifiersUrl:
      process.env.MTGJSON_ALL_IDENTIFIERS_URL ||
      `${process.env.MTGJSON_BASE_URL || "https://mtgjson.com/api/v5"}/AllIdentifiers.json`,
    defaultCurrency: process.env.MTGJSON_PRICE_CURRENCY_DEFAULT || "USD",
    importBatchSize: envInt("PRICING_IMPORT_BATCH_SIZE", 500),
    maxCards: envInt("PRICING_IMPORT_MAX_CARDS", 0),
    autoScheduleEnabled: envBool("PRICING_AUTO_SCHEDULE_ENABLED", true),
    dailyRefreshEnabled: envBool("PRICING_DAILY_REFRESH_ENABLED", true),
    dailyIdentifierMappingEnabled: envBool(
      "PRICING_DAILY_IDENTIFIER_MAPPING_ENABLED",
      true,
    ),
    backupDir: process.env.BACKUP_DIR || null,
  };
}

function psql(databaseUrl: string, sql: string) {
  const psqlUrl = psqlDatabaseUrl(databaseUrl);
  const result = spawnSync(
    "psql",
    [psqlUrl, "-v", "ON_ERROR_STOP=1", "-q", "-c", sql],
    { encoding: "utf8", maxBuffer: 1024 * 1024 * 8 },
  );

  if (result.status !== 0) {
    throw new Error(
      result.error?.message ||
        result.stderr?.trim() ||
        result.stdout?.trim() ||
        "psql command failed",
    );
  }
}

function psqlOutput(databaseUrl: string, sql: string) {
  const psqlUrl = psqlDatabaseUrl(databaseUrl);
  const result = spawnSync(
    "psql",
    [psqlUrl, "-v", "ON_ERROR_STOP=1", "-q", "-t", "-A", "-c", sql],
    { encoding: "utf8", maxBuffer: 1024 * 1024 * 8 },
  );

  if (result.status !== 0) {
    throw new Error(
      result.error?.message ||
        result.stderr?.trim() ||
        result.stdout?.trim() ||
        "psql command failed",
    );
  }

  return result.stdout.trim();
}

function sqlString(value: string | null | undefined) {
  if (value == null) return "NULL";
  return `'${value.replace(/'/g, "''")}'`;
}

function sqlJson(value: unknown) {
  return `${sqlString(JSON.stringify(value))}::jsonb`;
}

function initializeSchema(databaseUrl: string) {
  psql(
    databaseUrl,
    `
CREATE TABLE IF NOT EXISTS price_worker_heartbeats (
  worker_id TEXT PRIMARY KEY,
  status TEXT NOT NULL,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  message TEXT
);

CREATE TABLE IF NOT EXISTS price_worker_runs (
  id TEXT PRIMARY KEY,
  worker_id TEXT NOT NULL,
  status TEXT NOT NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ,
  message TEXT,
  error TEXT
);

CREATE TABLE IF NOT EXISTS price_worker_logs (
  id BIGSERIAL PRIMARY KEY,
  run_id TEXT,
  worker_id TEXT NOT NULL,
  level TEXT NOT NULL,
  message TEXT NOT NULL,
  metadata_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS price_import_jobs (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  status TEXT NOT NULL,
  requested_by TEXT,
  payload_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at TIMESTAMPTZ,
  finished_at TIMESTAMPTZ,
  error TEXT
);

CREATE TABLE IF NOT EXISTS price_scheduler_runs (
  id BIGSERIAL PRIMARY KEY,
  schedule_key TEXT NOT NULL,
  job_type TEXT NOT NULL,
  scheduled_for DATE NOT NULL,
  job_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  metadata_json JSONB
);

ALTER TABLE price_worker_runs ADD COLUMN IF NOT EXISTS session_owned BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE price_import_jobs
  ADD COLUMN IF NOT EXISTS worker_run_id TEXT,
  ADD COLUMN IF NOT EXISTS interrupted BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS processed_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS inserted_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS corrected_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS skipped_count INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS price_snapshots (
  id BIGSERIAL PRIMARY KEY,
  scryfall_id TEXT,
  mtgjson_uuid TEXT,
  card_name TEXT,
  set_code TEXT,
  collector_number TEXT,
  provider TEXT NOT NULL,
  finish TEXT NOT NULL,
  price_type TEXT NOT NULL,
  currency TEXT NOT NULL,
  observed_date DATE NOT NULL,
  price NUMERIC(12, 4) NOT NULL,
  raw_json JSONB,
  revision_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE price_snapshots ADD COLUMN IF NOT EXISTS revision_count INTEGER NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX IF NOT EXISTS price_snapshots_identity_key
  ON price_snapshots (
    (COALESCE(mtgjson_uuid, '')),
    (COALESCE(scryfall_id, '')),
    provider,
    finish,
    price_type,
    currency,
    observed_date
  );

CREATE INDEX IF NOT EXISTS price_snapshots_card_observed_idx
  ON price_snapshots (scryfall_id, mtgjson_uuid, observed_date DESC);

CREATE INDEX IF NOT EXISTS price_snapshots_provider_currency_observed_idx
  ON price_snapshots (provider, currency, observed_date DESC);

CREATE INDEX IF NOT EXISTS price_import_jobs_status_created_idx
  ON price_import_jobs (status, created_at);

CREATE INDEX IF NOT EXISTS price_worker_runs_active_session_idx
  ON price_worker_runs (id) WHERE session_owned AND status = 'RUNNING';

CREATE UNIQUE INDEX IF NOT EXISTS price_scheduler_runs_key_date_idx
  ON price_scheduler_runs (schedule_key, scheduled_for);

CREATE INDEX IF NOT EXISTS price_worker_logs_created_idx
  ON price_worker_logs (created_at DESC);
`,
  );
  // Keep the large history index build outside the multi-statement schema
  // transaction so a populated installation can continue ingesting prices.
  const invalidIndex = psqlOutput(
    databaseUrl,
    `SELECT EXISTS (
       SELECT 1 FROM pg_class c
       JOIN pg_index i ON i.indexrelid = c.oid
       WHERE c.relname = 'price_snapshots_uuid_scope_observed_idx'
         AND NOT i.indisvalid
     )`,
  );
  if (invalidIndex === "t") {
    // A cancelled concurrent build can leave an invalid name behind; IF NOT
    // EXISTS would otherwise silently keep a nonfunctional index forever.
    psql(
      databaseUrl,
      "DROP INDEX CONCURRENTLY price_snapshots_uuid_scope_observed_idx",
    );
  }
  psql(
    databaseUrl,
    `CREATE INDEX CONCURRENTLY IF NOT EXISTS price_snapshots_uuid_scope_observed_idx
     ON price_snapshots (mtgjson_uuid, provider, finish, price_type, currency, observed_date DESC)
     WHERE mtgjson_uuid IS NOT NULL`,
  );
  psql(databaseUrl, pricingSummarySchemaSql);
}

function heartbeat(
  databaseUrl: string,
  workerId: string,
  status: string,
  message: string,
) {
  psql(
    databaseUrl,
    `
INSERT INTO price_worker_heartbeats (worker_id, status, last_seen_at, message)
VALUES (${sqlString(workerId)}, ${sqlString(status)}, now(), ${sqlString(message)})
ON CONFLICT (worker_id) DO UPDATE SET
  status = EXCLUDED.status,
  last_seen_at = EXCLUDED.last_seen_at,
  message = EXCLUDED.message;
`,
  );
}

function log(
  databaseUrl: string,
  runId: string | null,
  workerId: string,
  level: "info" | "error",
  message: string,
  metadata?: unknown,
) {
  psql(
    databaseUrl,
    `
INSERT INTO price_worker_logs (run_id, worker_id, level, message, metadata_json)
VALUES (${sqlString(runId)}, ${sqlString(workerId)}, ${sqlString(level)}, ${sqlString(message)}, ${
      metadata === undefined ? "NULL" : sqlJson(metadata)
    });
`,
  );
}

// Only upgraded runs hold this lock. PostgreSQL releases it when the owning
// connection ends, even after SIGKILL. An old heartbeat cannot prove a crash.
async function recoverInterruptedRuns(client: Client, runId: string | null = null,
  reason = "Pricing worker connection ended before completion.") {
  await client.query(`
    WITH abandoned AS (
      UPDATE price_worker_runs
      SET status = 'FAILED', finished_at = now(), error = $2
      WHERE session_owned AND status = 'RUNNING' AND ($1::text IS NULL OR id = $1)
        AND pg_try_advisory_xact_lock(hashtextextended(id, 1103))
      RETURNING id
    )
    UPDATE price_import_jobs SET status = 'FAILED', interrupted = TRUE,
      finished_at = now(), error = $2
    WHERE status = 'RUNNING' AND worker_run_id IN (SELECT id FROM abandoned)
  `, [runId, reason]);
}

function enqueueScheduledJob(
  databaseUrl: string,
  scheduleKey: string,
  jobType: string,
  workerId: string,
) {
  const jobId = randomUUID();
  const output = psqlOutput(
    databaseUrl,
    `
WITH inserted_schedule AS (
  INSERT INTO price_scheduler_runs (
    schedule_key,
    job_type,
    scheduled_for,
    job_id,
    metadata_json
  )
  VALUES (
    ${sqlString(scheduleKey)},
    ${sqlString(jobType)},
    CURRENT_DATE,
    ${sqlString(jobId)},
    ${sqlJson({ source: "pricing-worker", workerId })}
  )
  ON CONFLICT (schedule_key, scheduled_for) DO UPDATE
    SET job_id = EXCLUDED.job_id,
        metadata_json = EXCLUDED.metadata_json || jsonb_build_object('retryOf', price_scheduler_runs.job_id)
    WHERE EXISTS (
      SELECT 1 FROM price_import_jobs interrupted_job
      WHERE interrupted_job.id = price_scheduler_runs.job_id
        AND interrupted_job.status = 'FAILED' AND interrupted_job.interrupted
        AND interrupted_job.worker_run_id IS NOT NULL
    )
  RETURNING job_id, metadata_json
),
inserted_job AS (
  INSERT INTO price_import_jobs (
    id,
    type,
    status,
    requested_by,
    payload_json
  )
  SELECT
    job_id,
    ${sqlString(jobType)},
    'QUEUED',
    ${sqlString("pricing-worker")},
    ${sqlJson({ source: "scheduler", scheduleKey })} ||
      jsonb_strip_nulls(jsonb_build_object('retryOf', metadata_json->>'retryOf'))
  FROM inserted_schedule
  RETURNING id
)
SELECT COALESCE(json_agg(id), '[]'::json) FROM inserted_job;
`,
  );
  return (JSON.parse(output || "[]") as string[])[0] || null;
}

function enqueueDueScheduledJobs(opts: WorkerOptions, runId: string) {
  if (!opts.autoScheduleEnabled) return [];
  const enqueued: Array<{ jobId: string; type: string }> = [];
  const schedules = [
    opts.dailyIdentifierMappingEnabled
      ? {
          scheduleKey: "daily-mtgjson-identifiers",
          jobType: "MTGJSON_MAP_IDENTIFIERS",
        }
      : null,
    opts.dailyRefreshEnabled
      ? {
          scheduleKey: "daily-mtgjson-refresh",
          jobType: "MTGJSON_REFRESH_ALL",
        }
      : null,
  ].filter((schedule): schedule is { scheduleKey: string; jobType: string } =>
    Boolean(schedule),
  );

  for (const schedule of schedules) {
    const jobId = enqueueScheduledJob(
      opts.databaseUrl,
      schedule.scheduleKey,
      schedule.jobType,
      opts.workerId,
    );
    if (!jobId) continue;
    enqueued.push({ jobId, type: schedule.jobType });
    log(
      opts.databaseUrl,
      runId,
      opts.workerId,
      "info",
      "Pricing scheduler queued job.",
      { jobId, jobType: schedule.jobType, scheduleKey: schedule.scheduleKey },
    );
  }
  return enqueued;
}

async function claimQueuedJobs(client: Client, runId: string) {
  const result = await client.query<{ id: string; type: string }>(
    `
WITH claimed AS (
  UPDATE price_import_jobs
  SET status = 'RUNNING', started_at = now(), worker_run_id = $1
  WHERE id IN (
    SELECT id
    FROM price_import_jobs
    WHERE status = 'QUEUED'
    ORDER BY created_at ASC
    LIMIT 5
    FOR UPDATE SKIP LOCKED
  )
  RETURNING id, type
)
SELECT id, type FROM claimed;
`, [runId],
  );
  const jobs = result.rows;
  const priority: Record<string, number> = {
    MTGJSON_MAP_IDENTIFIERS: 0,
    MTGJSON_REFRESH_ALL: 1,
  };
  return jobs.sort(
    (a, b) => (priority[a.type] ?? 99) - (priority[b.type] ?? 99),
  );
}

async function completeJob(
  client: Client,
  runId: string,
  jobId: string,
  status: string,
  counts: {
    processed: number;
    inserted: number;
    corrected?: number;
    skipped: number;
  },
  error?: string,
) {
  const result = await client.query(
    `
UPDATE price_import_jobs
SET status = $3, finished_at = now(), processed_count = $4,
    inserted_count = $5, corrected_count = $6, skipped_count = $7, error = $8
WHERE id = $1 AND worker_run_id = $2 AND status = 'RUNNING';
`, [jobId, runId, status, counts.processed, counts.inserted, counts.corrected ?? 0, counts.skipped, error ?? null],
  );
  if (result.rowCount !== 1) throw new Error("Pricing job claim is no longer current.");
}

async function fetchMtgjsonAllPrices(opts: WorkerOptions) {
  const response = await fetch(opts.mtgjsonAllPricesUrl, {
    headers: { "user-agent": "MTG-Archives pricing-worker" },
  });
  if (!response.ok) {
    throw new Error(
      `MTGJSON price fetch failed with HTTP ${response.status} ${response.statusText}`,
    );
  }
  return response.json();
}


function loadAppMtgjsonUuids(appDatabaseUrl: string | null) {
  if (!appDatabaseUrl) return [];
  const output = psqlOutput(
    appDatabaseUrl,
    `
SELECT COALESCE(json_agg("mtgjsonUuid"), '[]'::json)
FROM (
  SELECT DISTINCT "mtgjsonUuid"
  FROM "Card"
  WHERE "mtgjsonUuid" IS NOT NULL
  ORDER BY "mtgjsonUuid"
) cards;
`,
  );
  return JSON.parse(output || "[]") as string[];
}

async function publishMtgjsonIdentifierMappings(
  client: Client,
  appDatabaseUrl: string | null,
  mappings: ReturnType<typeof extractMtgjsonIdentifierMappings>,
  batchSize: number,
) {
  if (!appDatabaseUrl || !mappings.length) return 0;
  let updated = 0;
  for (let start = 0; start < mappings.length; start += batchSize) {
    await client.query("SELECT 1"); // Fence each cross-database write on the owning session.
    const batch = mappings.slice(start, start + batchSize);
    const output = psqlOutput(
      appDatabaseUrl,
      `
WITH input AS (
  SELECT *
  FROM jsonb_to_recordset(${sqlJson(batch)}::jsonb) AS row(
    "mtgjsonUuid" text,
    "scryfallId" text
  )
),
updated AS (
  UPDATE "Card" card
  SET "mtgjsonUuid" = input."mtgjsonUuid"
  FROM input
  WHERE card."scryfallId" = input."scryfallId"
    AND (
      card."mtgjsonUuid" IS NULL OR
      card."mtgjsonUuid" = input."mtgjsonUuid"
    )
    AND NOT EXISTS (
      SELECT 1
      FROM "Card" conflict_card
      WHERE conflict_card."mtgjsonUuid" = input."mtgjsonUuid"
        AND conflict_card.id <> card.id
    )
  RETURNING 1
)
SELECT count(*) FROM updated;
`,
    );
    updated += Number.parseInt(output || "0", 10) || 0;
  }
  return updated;
}

async function insertSnapshots(
  client: Client,
  snapshots: ReturnType<typeof extractMtgjsonPriceSnapshots>,
  batchSize: number,
  rawBoundary: string | null,
) {
  let inserted = 0;
  let corrected = 0;
  const byIdentity = new Map<string, (typeof snapshots)[number]>();
  for (const snapshot of snapshots) {
    byIdentity.set(
      [
        snapshot.mtgjsonUuid,
        snapshot.provider,
        snapshot.finish,
        snapshot.priceType,
        snapshot.currency,
        snapshot.observedDate,
      ].join("\u0000"),
      snapshot,
    );
  }
  const uniqueSnapshots = [...byIdentity.values()];
  for (let start = 0; start < uniqueSnapshots.length; start += batchSize) {
    const batch = uniqueSnapshots.slice(start, start + batchSize);
    // The snapshot SQL returns counts from its SELECT between BEGIN and COMMIT.
    const results: QueryResult[] | QueryResult = await client.query(pricingSnapshotUpsertSql(batch, rawBoundary));
    const counts = (Array.isArray(results) ? results : [results]).find(result => result.command === "SELECT")?.rows[0];
    if (!counts) throw new Error("Pricing snapshot upsert did not return counts.");
    inserted += Number(counts.inserted);
    corrected += Number(counts.corrected);
  }
  return { inserted, corrected };
}

async function archiveFeedState(client: Client) {
  const result = await client.query(`SELECT json_build_object(
    'boundary', (SELECT raw_archived_through::text FROM price_summary_state WHERE singleton),
    'segments', (SELECT COALESCE(json_agg(json_build_object(
      'date', observed_date::text, 'fingerprint', identity_fingerprint)), '[]'::json)
      FROM price_raw_archive_segment)) AS state;`);
  const parsed = result.rows[0].state as { boundary: string | null;
    segments: Array<{ date: string; fingerprint: string | null }> };
  return { boundary: parsed.boundary,
    fingerprints: new Map(parsed.segments.filter((row) => row.fingerprint)
      .map((row) => [row.date, row.fingerprint!] as const)) };
}

async function queueArchivedFeed(client: Client, opts: WorkerOptions, jobId: string,
  snapshots: ReturnType<typeof extractMtgjsonPriceSnapshots>) {
  const state = await archiveFeedState(client);
  const split = splitArchivedFeed(snapshots, state.boundary, state.fingerprints);
  if (split.changed.length && !opts.backupDir)
    throw new Error("BACKUP_DIR is required to queue archived Pricing feed changes");
  for (const day of split.changed) {
    const file = writeArchivedFeedFile(opts.backupDir!, day.date,
      day.fingerprint, day.rows);
    await client.query(`INSERT INTO price_archive_feed_queue
      (observed_date, identity_fingerprint, source_job_id, spool_path,
       spool_sha256, row_count)
      VALUES (${sqlString(day.date)}::date, ${sqlString(day.fingerprint)},
        ${sqlString(jobId)}, ${sqlString(file.path)},
        ${sqlString(file.fileSha256)}, ${file.rows})
      ON CONFLICT (observed_date, identity_fingerprint) DO NOTHING;`);
  }
  return { boundary: state.boundary, live: split.live,
    changedDates: split.changed.length, missingDates: split.missingDates };
}

async function refreshSummaries(
  client: Client,
  snapshots: ReturnType<typeof extractMtgjsonPriceSnapshots>,
) {
  const result = await client.query(`SELECT (SELECT MAX(id) FROM price_snapshots)::text AS max_id,
     source_revision::text AS revision FROM price_summary_state WHERE singleton = TRUE`);
  const { max_id: sourceMaxId, revision: sourceRevision } = result.rows[0] ?? {};
  if (!/^\d+$/.test(sourceRevision ?? ""))
    throw new Error("Pricing summary revision state is unavailable.");
  const maxIdSql = /^\d+$/.test(sourceMaxId ?? "") ? sourceMaxId : "NULL";
  const unique = new Map<
    string,
    {
      mtgjson_uuid: string;
      provider: string;
      finish: string;
      price_type: string;
      currency: string;
    }
  >();
  for (const row of snapshots) {
    const key = [
      row.mtgjsonUuid,
      row.provider,
      row.finish,
      row.priceType,
      row.currency,
    ].join("\u0000");
    unique.set(key, {
      mtgjson_uuid: row.mtgjsonUuid,
      provider: row.provider,
      finish: row.finish,
      price_type: row.priceType,
      currency: row.currency,
    });
  }
  // Keep the SQL payload bounded even for a full MTGJSON refresh. Repeated
  // keys are safe: each transaction rebuilds a projection from raw history.
  const keys = [...unique.values()];
  for (let start = 0; start < keys.length; start += 500) {
    await client.query(
      refreshPricingSummariesSql(
        JSON.stringify(keys.slice(start, start + 500)),
      ),
    );
  }
  await client.query(
    `UPDATE price_summary_state
     SET source_max_id = ${maxIdSql},
         summary_revision = ${sourceRevision},
         refreshed_at = now()
     WHERE singleton = TRUE AND ready = TRUE`,
  );
}

function buildCurrentPriceProjection(
  snapshots: ReturnType<typeof extractMtgjsonPriceSnapshots>,
) {
  const byCard = new Map<string, Record<string, any>>();
  const latestKeys = new Map<string, string>();

  for (const snapshot of snapshots) {
    const key = [
      snapshot.mtgjsonUuid,
      snapshot.provider,
      snapshot.finish,
      snapshot.priceType,
      snapshot.currency,
    ].join("\u0000");
    const previousDate = latestKeys.get(key);
    if (previousDate && previousDate >= snapshot.observedDate) continue;
    latestKeys.set(key, snapshot.observedDate);

    const cardPrices = byCard.get(snapshot.mtgjsonUuid) || {};
    cardPrices[snapshot.provider] ||= {};
    cardPrices[snapshot.provider][snapshot.finish] ||= {};
    cardPrices[snapshot.provider][snapshot.finish][snapshot.priceType] ||= {};
    cardPrices[snapshot.provider][snapshot.finish][snapshot.priceType][
      snapshot.currency
    ] = {
      amount: snapshot.price,
      observedDate: snapshot.observedDate,
    };
    byCard.set(snapshot.mtgjsonUuid, cardPrices);
  }

  return Array.from(byCard, ([mtgjsonUuid, currentPrices]) => ({
    mtgjsonUuid,
    currentPrices,
  }));
}

async function publishCurrentPrices(
  client: Client,
  appDatabaseUrl: string | null,
  snapshots: ReturnType<typeof extractMtgjsonPriceSnapshots>,
) {
  if (!appDatabaseUrl || !snapshots.length) return 0;
  const rows = buildCurrentPriceProjection(snapshots);
  let updated = 0;
  const batchSize = 25;
  for (let start = 0; start < rows.length; start += batchSize) {
    await client.query("SELECT 1");
    const batch = rows.slice(start, start + batchSize);
    const output = psqlOutput(
      appDatabaseUrl,
      `
WITH input AS (
  SELECT *
  FROM jsonb_to_recordset(${sqlJson(batch)}::jsonb) AS row(
    "mtgjsonUuid" text,
    "currentPrices" jsonb
  )
),
updated AS (
  UPDATE "Card" card
  SET prices = jsonb_set(
        COALESCE(card.prices::jsonb, '{}'::jsonb),
        '{mtgjson}',
        input."currentPrices",
        true
      ),
      "priceLastFetchedAt" = now()
  FROM input
  WHERE card."mtgjsonUuid" = input."mtgjsonUuid"
  RETURNING 1
)
SELECT count(*) FROM updated;
`,
    );
    updated += Number.parseInt(output || "0", 10) || 0;
  }
  return updated;
}

async function processRefreshAllJob(
  client: Client,
  opts: WorkerOptions,
  runId: string,
  jobId: string,
) {
  log(
    opts.databaseUrl,
    runId,
    opts.workerId,
    "info",
    "Fetching MTGJSON prices.",
    {
      jobId,
      url: opts.mtgjsonAllPricesUrl,
      maxCards: opts.maxCards || null,
    },
  );
  const targetMtgjsonUuids = loadAppMtgjsonUuids(opts.appDatabaseUrl);
  const payload = await fetchMtgjsonAllPrices(opts);
  const snapshots = extractMtgjsonPriceSnapshots(payload, {
    defaultCurrency: opts.defaultCurrency,
    maxCards: opts.maxCards,
    targetMtgjsonUuids,
  });
  const archived = await queueArchivedFeed(client, opts, jobId, snapshots);
  const { inserted, corrected } = await insertSnapshots(
    client,
    archived.live,
    opts.importBatchSize,
    archived.boundary,
  );
  await refreshSummaries(client, archived.live);
  const projected = await publishCurrentPrices(client, opts.appDatabaseUrl, archived.live);
  await completeJob(client, runId, jobId, "SUCCEEDED", {
    processed: snapshots.length,
    inserted,
    corrected,
    skipped: snapshots.length - inserted - corrected,
  });
  log(
    opts.databaseUrl,
    runId,
    opts.workerId,
    "info",
    "Pricing job imported snapshots.",
    {
      jobId,
      processed: snapshots.length,
      inserted,
      corrected,
      skipped: snapshots.length - inserted - corrected,
      projected,
      archivedDatesQueued: archived.changedDates,
      archivedSourceDatesMissing: archived.missingDates.length,
      targetCards: targetMtgjsonUuids.length,
    },
  );
  return { processed: snapshots.length, inserted, corrected, projected };
}

async function processMapIdentifiersJob(
  client: Client,
  opts: WorkerOptions,
  runId: string,
  jobId: string,
) {
  log(
    opts.databaseUrl,
    runId,
    opts.workerId,
    "info",
    "Fetching MTGJSON identifiers.",
    {
      jobId,
      url: opts.mtgjsonAllIdentifiersUrl,
    },
  );
  const mappings = await fetchMtgjsonIdentifierMappings(opts.mtgjsonAllIdentifiersUrl);
  const updated = await publishMtgjsonIdentifierMappings(
    client,
    opts.appDatabaseUrl,
    mappings,
    opts.importBatchSize,
  );
  await completeJob(client, runId, jobId, "SUCCEEDED", {
    processed: mappings.length,
    inserted: updated,
    skipped: mappings.length - updated,
  });
  log(
    opts.databaseUrl,
    runId,
    opts.workerId,
    "info",
    "MTGJSON identifiers mapped to app cards.",
    {
      jobId,
      processed: mappings.length,
      updated,
      skipped: mappings.length - updated,
    },
  );
  return { processed: mappings.length, updated };
}

async function runOnce(client: Client, opts: WorkerOptions) {
  const runId = randomUUID();
  await client.query("SELECT pg_advisory_lock(hashtextextended($1, 1103))", [runId]);
  await client.query(
    `
INSERT INTO price_worker_runs (id, worker_id, status, message, session_owned)
VALUES (${sqlString(runId)}, ${sqlString(opts.workerId)}, 'RUNNING', 'Pricing worker run started.', TRUE);
`,
  );

  try {
    heartbeat(
      opts.databaseUrl,
      opts.workerId,
      "RUNNING",
      "Pricing worker run active.",
    );
    log(
      opts.databaseUrl,
      runId,
      opts.workerId,
      "info",
      "Pricing worker run started.",
      {
        mtgjsonBaseUrl: process.env.MTGJSON_BASE_URL || null,
        redisUrlConfigured: Boolean(process.env.REDIS_URL),
        autoScheduleEnabled: opts.autoScheduleEnabled,
        dailyRefreshEnabled: opts.dailyRefreshEnabled,
        dailyIdentifierMappingEnabled: opts.dailyIdentifierMappingEnabled,
      },
    );
    const scheduledJobs = enqueueDueScheduledJobs(opts, runId);
    const jobs = await claimQueuedJobs(client, runId);
    let processedSnapshots = 0;
    let insertedSnapshots = 0;
    let projectedCards = 0;
    for (const job of jobs) {
      if (
        job.type !== "MTGJSON_REFRESH_ALL" &&
        job.type !== "MTGJSON_MAP_IDENTIFIERS"
      ) {
        await completeJob(
          client, runId,
          job.id,
          "FAILED",
          { processed: 0, inserted: 0, skipped: 0 },
          `Unsupported pricing job type: ${job.type}`,
        );
        continue;
      }
      try {
        if (job.type === "MTGJSON_MAP_IDENTIFIERS") {
          const result = await processMapIdentifiersJob(client, opts, runId, job.id);
          processedSnapshots += result.processed;
          projectedCards += result.updated;
        } else {
          const result = await processRefreshAllJob(client, opts, runId, job.id);
          processedSnapshots += result.processed;
          insertedSnapshots += result.inserted;
          projectedCards += result.projected;
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        // A failed snapshot batch can leave its explicit transaction aborted.
        await client.query("ROLLBACK");
        await completeJob(
          client, runId,
          job.id,
          "FAILED",
          { processed: 0, inserted: 0, skipped: 0 },
          message,
        );
        log(
          opts.databaseUrl,
          runId,
          opts.workerId,
          "error",
          "Pricing job failed.",
          { jobId: job.id, jobType: job.type, error: message },
        );
      }
    }

    await client.query(
      `
UPDATE price_worker_runs
SET status = 'SUCCEEDED',
    finished_at = now(),
    message = ${sqlString(
      jobs.length
        ? `Pricing worker processed ${jobs.length} queued job(s), ${processedSnapshots} snapshots, ${insertedSnapshots} inserted, ${projectedCards} cards projected.`
        : scheduledJobs.length
          ? `Pricing scheduler queued ${scheduledJobs.length} job(s).`
          : "Pricing worker is healthy. No queued jobs found.",
    )}
WHERE id = ${sqlString(runId)};
`,
    );
    heartbeat(
      opts.databaseUrl,
      opts.workerId,
      "IDLE",
      "Pricing worker is healthy.",
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await recoverInterruptedRuns(client, runId, message);
    heartbeat(opts.databaseUrl, opts.workerId, "ERROR", message);
    log(opts.databaseUrl, runId, opts.workerId, "error", message);
    throw error;
  }
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main() {
  const opts = options();
  console.log(
    `[pricing-worker] starting ${opts.workerId} with ${redactDatabaseUrl(opts.databaseUrl)}`,
  );
  await waitForPricingDatabase(opts.databaseUrl);
  initializeSchema(opts.databaseUrl);
  heartbeat(
    opts.databaseUrl,
    opts.workerId,
    "STARTING",
    "Worker initialized pricing schema.",
  );

  do {
    await waitForPricingDatabase(opts.databaseUrl);
    const client = new Client({ connectionString: psqlDatabaseUrl(opts.databaseUrl) });
    // This connection owns the claimed jobs. Never reconnect and continue a
    // previous import after another worker has proved its session ended.
    client.on("error", () => {
      console.error("[pricing-worker] Lost the connection that owns the pricing run.");
      process.exit(1);
    });
    await client.connect();
    try {
      await recoverInterruptedRuns(client);
      if (pricingArchiveCanPauseImports() && inPricingMaintenanceWindow(new Date())) {
        heartbeat(opts.databaseUrl, opts.workerId, "IDLE",
          "Pricing import paused for the raw retention maintenance window.");
      } else {
        await runOnce(client, opts);
      }
    } finally {
      await client.end();
    }
    if (opts.once) break;
    await sleep(opts.intervalMs);
  } while (true);
}

main().catch((error) => {
  console.error(
    "[pricing-worker]",
    error instanceof Error ? error.message : error,
  );
  process.exit(1);
});
