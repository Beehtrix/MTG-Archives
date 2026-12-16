import { Client } from "pg";

export async function interruptLegacyPricingRefresh(databaseUrl: string, jobId: string,
  actor: { id: string; username: string }, workerStopped: boolean) {
  if (!workerStopped) throw new Error("Confirm that you verified the original worker stopped.");
  if (!jobId || !databaseUrl) throw new Error("Unable to identify the pricing refresh.");
  const url = new URL(databaseUrl);
  url.searchParams.delete("schema");
  const db = new Client({ connectionString: url.href, connectionTimeoutMillis: 5000, statement_timeout: 10000 });
  try {
    await db.connect();
    const receipt = await db.query(`
      WITH interrupted_job AS (
        UPDATE price_import_jobs SET status = 'FAILED', interrupted = TRUE, finished_at = now(),
          error = concat_ws(E'\\n', NULLIF(error, ''), 'Marked interrupted by ' || $3::text || ' after verifying the original worker stopped.')
        WHERE id = $1 AND type = 'MTGJSON_REFRESH_ALL' AND status = 'RUNNING'
          AND worker_run_id IS NULL AND NOT interrupted
        RETURNING id
      )
      INSERT INTO price_worker_logs (worker_id, level, message, metadata_json)
      SELECT 'admin', 'WARN', 'Administrator marked a legacy refresh interrupted.',
        jsonb_build_object('jobId', id, 'actorUserId', $2::text, 'actorUsername', $3::text, 'workerStoppedVerified', true)
      FROM interrupted_job RETURNING id
    `, [jobId, actor.id, actor.username]);
    return receipt.rowCount === 1;
  } finally {
    await db.end();
  }
}
