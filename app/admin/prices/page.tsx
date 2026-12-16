import { ViewerTime } from "@/components/ViewerTime";
import { PricingHistoryTotals } from "@/components/admin/PricingHistoryTotals";
import { AdminNav } from "@/components/admin/AdminNav";
export const dynamic = "force-dynamic";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireAdminMode } from "@/lib/auth";
import { Nav } from "@/components/Nav";
import { PricingDashboardAutoRefresh } from "@/components/admin/PricingDashboardAutoRefresh";
import { SubmitButton } from "@/components/feedback/SubmitButton";
import { ServerListPagination } from "@/components/ServerListPagination";
import { listPage, listPageInfo } from "@/lib/list-browse";
import { interruptLegacyPricingRefresh } from "@/lib/pricing-legacy-interruption";
import { prisma } from "@/lib/prisma";
import {
  enqueueMtgjsonMappingJob,
  enqueuePricingRefreshJob,
  listPricingWorkerStatus,
} from "@/lib/pricing-worker-store";

async function enqueueRefreshJob() {
  "use server";
  const user = await requireAdminMode();
  let jobId: string;
  try {
    jobId = await enqueuePricingRefreshJob(user.username);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unable to queue pricing job.";
    redirect(`/admin/prices?error=${encodeURIComponent(message)}`);
  }
  revalidatePath("/admin/prices");
  redirect(`/admin/prices?queued=${encodeURIComponent(jobId)}`);
}

async function enqueueMappingJob() {
  "use server";
  const user = await requireAdminMode();
  let jobId: string;
  try {
    jobId = await enqueueMtgjsonMappingJob(user.username);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unable to queue mapping job.";
    redirect(`/admin/prices?error=${encodeURIComponent(message)}`);
  }
  revalidatePath("/admin/prices");
  redirect(`/admin/prices?queued=${encodeURIComponent(jobId)}`);
}

async function markInterrupted(jobId: string, form: FormData) {
  "use server";
  const admin = await requireAdminMode();
  if (form.get("workerStopped") !== "verified") redirect("/admin/prices?resolution=unverified");
  let changed: boolean;
  try {
    changed = await interruptLegacyPricingRefresh(process.env.PRICING_DATABASE_URL ?? "", jobId, admin, true);
  } catch {
    redirect("/admin/prices?resolution=unavailable");
  }
  revalidatePath("/admin/prices");
  redirect("/admin/prices?resolution=" + (changed ? "saved" : "stale"));
}

function dateLabel(value: string | null) {
  if (!value) return "--";
  return <ViewerTime value={value} />;
}

function StatusPill({ status }: { status: string }) {
  const tone =
    status === "IDLE" || status === "SUCCEEDED" || status === "ACKNOWLEDGED"
      ? "border-emerald-700/60 bg-emerald-950/40 text-emerald-200"
      : status === "RUNNING" || status === "QUEUED"
        ? "border-sky-700/60 bg-sky-950/40 text-sky-200"
        : status === "FAILED" || status === "ERROR"
          ? "border-red-700/60 bg-red-950/40 text-red-200"
          : "border-zinc-700 bg-zinc-900 text-zinc-200";
  return (
    <span
      className={`rounded border px-2 py-0.5 text-xs font-semibold ${tone}`}
    >
      {status}
    </span>
  );
}

function numberLabel(value: number | bigint | null | undefined) {
  if (value == null) return "0";
  return Number(value).toLocaleString();
}

async function getCurrentPriceProjectionStats() {
  const [row] = await prisma.$queryRaw<
    Array<{
      total_count: bigint;
      projected_count: bigint;
      eligible_count: bigint;
      unmapped_count: bigint;
      latest_projected_at: Date | null;
    }>
  >`
    SELECT
      COUNT(*) AS total_count,
      COUNT(*) FILTER (WHERE prices ? 'mtgjson') AS projected_count,
      COUNT(*) FILTER (WHERE "mtgjsonUuid" IS NOT NULL) AS eligible_count,
      COUNT(*) FILTER (WHERE "mtgjsonUuid" IS NULL) AS unmapped_count,
      MAX("priceLastFetchedAt") FILTER (WHERE prices ? 'mtgjson') AS latest_projected_at
    FROM "Card"
  `;
  return {
    totalCount: row?.total_count ?? 0n,
    projectedCount: row?.projected_count ?? 0n,
    eligibleCount: row?.eligible_count ?? 0n,
    unmappedCount: row?.unmapped_count ?? 0n,
    latestProjectedAt: row?.latest_projected_at ?? null,
  };
}

function StatCard({
  label,
  value,
  detail,
}: {
  label: string;
  value: React.ReactNode;
  detail?: React.ReactNode;
}) {
  return (
    <div className="rounded border border-zinc-800 bg-zinc-900/60 p-3">
      <div className="text-xs font-semibold uppercase text-zinc-500">
        {label}
      </div>
      <div className="mt-2 text-2xl font-bold text-zinc-100">{value}</div>
      {detail ? (
        <div className="mt-1 text-xs text-zinc-500">{detail}</div>
      ) : null}
    </div>
  );
}

export default async function AdminPricesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  await requireAdminMode();
  const params = await searchParams;
  const legacyPage = listPage(params.legacyPage);
  const [status, projection] = await Promise.all([
    listPricingWorkerStatus(legacyPage),
    getCurrentPriceProjectionStats(),
  ]);
  const errorLogs = status.logs.filter((log) => log.level === "ERROR");
  const autoRefresh =
    Boolean(params.queued) ||
    status.stats.activeJobCount > status.stats.legacyRefreshCount;

  return (
    <main className="task-workspace min-w-0 space-y-4 p-4 sm:p-8">
      <Nav />
      <AdminNav active="prices" />
      <section className="space-y-4 rounded border border-zinc-800 bg-zinc-950/60 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="text-3xl font-bold">Pricing worker</h1>
            <p className="mt-1 text-sm text-zinc-400">
              {!status.available ? "Pricing database unavailable" : status.heartbeats[0]
                ? <>Worker reported {status.heartbeats[0].status.toLowerCase()} at {dateLabel(status.heartbeats[0].last_seen_at)}</>
                : "Waiting for the first worker update"}
            </p>
          </div>
          <details className="space-y-2"><summary className="cursor-pointer font-medium">Pricing maintenance</summary>
            <form action={enqueueMappingJob}>
              <SubmitButton
                pendingLabel="Queueing..."
                className="rounded border border-zinc-700 px-3 py-2 text-sm text-zinc-100 hover:bg-zinc-900"
                confirmMessage="Queue an MTGJSON identifier mapping job?"
              >
                Map MTGJSON IDs
              </SubmitButton>
            </form>
            <form action={enqueueRefreshJob}>
              <SubmitButton
                pendingLabel="Queueing..."
                className="rounded border border-sky-700 px-3 py-2 text-sm text-sky-100 hover:bg-sky-950"
                confirmMessage="Queue a pricing metadata refresh job?"
              >
                Queue refresh job
              </SubmitButton>
            </form>
</details>
        </div>

        {!status.available ? (
          <div className="rounded border border-red-800 bg-red-950/30 p-3 text-sm text-red-200">
            Pricing database is unavailable: {status.error}
          </div>
        ) : null}
        {params.resolution && (
          <p role="status" className="rounded border border-zinc-700 p-3 text-sm">
            {params.resolution === "saved" ? "Refresh marked interrupted. The job history records the administrator and time."
              : params.resolution === "stale" ? "This refresh has already changed. Review its current status."
              : params.resolution === "unverified" ? "Verify that the original worker stopped before marking this refresh interrupted."
              : "Unable to record the interruption. Check the pricing database and try again."}
          </p>
        )}
        {status.legacyRefreshes.length > 0 && (
          <section aria-label="Legacy refreshes" className="space-y-3 rounded border border-amber-800 p-4">
            <h2 className="text-lg font-semibold">Refreshes awaiting worker verification</h2>
            <p className="text-sm">These refreshes started before worker ownership was recorded. Verify the original worker stopped before marking its refresh interrupted.</p>
            {status.legacyRefreshes.map(job => (
              <form key={job.id} action={markInterrupted.bind(null, job.id)} className="space-y-2 border-t border-zinc-700 pt-3">
                <p className="break-all font-mono text-sm">{job.id}</p>
                <p className="text-xs text-zinc-400">Created {dateLabel(job.created_at)} · Started {dateLabel(job.started_at)}</p>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" required name="workerStopped" value="verified" />I verified this refresh’s worker stopped.</label>
                <SubmitButton pendingLabel="Recording interruption..." className="rounded border border-amber-700 px-3 py-2 text-sm">Mark interrupted</SubmitButton>
              </form>
            ))}
            {status.stats.legacyRefreshCount > 10 && <ServerListPagination path="/admin/prices" label="Legacy refreshes"
              query={{}} pageKey="legacyPage" page={listPageInfo(status.stats.legacyRefreshCount, legacyPage, 10)} />}
          </section>
        )}
        {params.queued ? (
          <div className="rounded border border-emerald-800 bg-emerald-950/30 p-3 text-sm text-emerald-100">
            Pricing refresh queued. Job ID:{" "}
            <span className="font-mono">{params.queued}</span>
          </div>
        ) : null}
        {params.error ? (
          <div className="rounded border border-red-800 bg-red-950/30 p-3 text-sm text-red-100">
            Pricing refresh could not be queued: {params.error}
          </div>
        ) : null}
        <PricingDashboardAutoRefresh enabled={autoRefresh} />
      </section>

      <section className="grid gap-3 md:grid-cols-2 xl:grid-cols-5">
        <StatCard
          label="MTGJSON identity coverage"
          value={`${numberLabel(projection.eligibleCount)} / ${numberLabel(
            projection.totalCount,
          )}`}
          detail={`${numberLabel(projection.unmappedCount)} cards unmapped`}
        />
        <StatCard
          label="Current price coverage"
          value={`${numberLabel(projection.projectedCount)} / ${numberLabel(
            projection.eligibleCount,
          )}`}
          detail={<>Last projected {dateLabel(
            projection.latestProjectedAt?.toISOString() ?? null,
          )}</>}
        />
        <StatCard
          label="Job queue"
          value={`${numberLabel(status.stats.activeJobCount - status.stats.legacyRefreshCount)} active`}
          detail={`${numberLabel(status.stats.failedJobCount)} failed jobs · ${numberLabel(status.stats.legacyRefreshCount)} awaiting worker verification`}
        />
      </section>

      <section className="grid min-w-0 gap-4 lg:grid-cols-2">
        <div className="min-w-0 rounded border border-zinc-800 bg-zinc-950/60 p-4">
          <h2 className="text-lg font-semibold">Worker heartbeat</h2>
          <div className="mt-3 max-h-96 space-y-2 overflow-auto text-sm">
            {status.heartbeats.length ? (
              status.heartbeats.map((heartbeat) => (
                <div
                  key={heartbeat.worker_id}
                  className="rounded border border-zinc-800 bg-zinc-900/70 p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <span className="font-mono text-xs text-zinc-400">
                      {heartbeat.worker_id}
                    </span>
                    <StatusPill status={heartbeat.status} />
                  </div>
                  <p className="mt-2 text-zinc-300">
                    {heartbeat.message || "No message"}
                  </p>
                  <p className="mt-1 text-xs text-zinc-500">
                    Last seen {dateLabel(heartbeat.last_seen_at)}
                  </p>
                </div>
              ))
            ) : (
              <p className="text-zinc-500">
                No worker heartbeat has been recorded.
              </p>
            )}
          </div>
        </div>

        <div className="min-w-0 rounded border border-zinc-800 bg-zinc-950/60 p-4">
          <h2 className="text-lg font-semibold">Recent jobs</h2>
          <div
            className="mt-3 max-h-[32rem] overflow-auto"
            role="region"
            aria-label="Pricing job history"
            tabIndex={0}
          >
            <table className="w-full text-left text-sm">
              <thead className="text-xs uppercase text-zinc-500">
                <tr>
                  <th className="py-2 pr-3">Type</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2 pr-3">Progress</th>
                  <th className="py-2 pr-3">Timing</th>
                </tr>
              </thead>
              <tbody>
                {status.jobs.map((job) => (
                  <tr key={job.id} className="border-t border-zinc-800">
                    <td className="py-2 pr-3 align-top">
                      <div>{job.type}</div>
                      <div className="mt-1 font-mono text-xs text-zinc-500">
                        {job.id.slice(0, 8)}
                      </div>
                      {job.requested_by ? (
                        <div className="mt-1 text-xs text-zinc-500">
                          Requested by {job.requested_by}
                        </div>
                      ) : null}
                    </td>
                    <td className="py-2 pr-3">
                      <StatusPill status={job.interrupted ? "INTERRUPTED" : job.status} />
                      {job.status === "QUEUED" || job.status === "RUNNING" ? (
                        <div className="mt-2 text-xs text-sky-300">
                          {job.status === "QUEUED"
                            ? "Waiting for worker pickup"
                            : job.legacy_unowned ? "Awaiting worker verification" : "Worker is processing this job"}
                        </div>
                      ) : null}
                      {job.error ? (
                        <details className="mt-2 max-w-sm text-xs text-red-200">
                          <summary className="cursor-pointer text-red-300">
                            Error
                          </summary>
                          <pre className="mt-2 whitespace-pre-wrap rounded border border-red-900/70 bg-red-950/30 p-2">
                            {job.error}
                          </pre>
                        </details>
                      ) : null}
                    </td>
                    <td className="py-2 pr-3 text-zinc-400">
                      <div>{numberLabel(job.processed_count)} processed</div>
                      <div className="text-xs text-zinc-500">
                        {numberLabel(job.inserted_count)} inserted /{" "}
                        {numberLabel(job.corrected_count)} corrected /{" "}
                        {numberLabel(job.skipped_count)} skipped
                      </div>
                    </td>
                    <td className="py-2 pr-3 text-zinc-400">
                      <div>Created {dateLabel(job.created_at)}</div>
                      <div className="text-xs text-zinc-500">
                        Started {dateLabel(job.started_at)}
                      </div>
                      <div className="text-xs text-zinc-500">
                        Finished {dateLabel(job.finished_at)}
                      </div>
                    </td>
                  </tr>
                ))}
                {!status.jobs.length ? (
                  <tr>
                    <td className="py-3 text-zinc-500" colSpan={4}>
                      No pricing jobs have been queued.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <PricingHistoryTotals />
      <details className="rounded border border-[var(--app-border)] p-4">
        <summary className="cursor-pointer font-semibold">
          Run history and detailed logs
        </summary>
        <div className="mt-3 space-y-4">
          <section className="grid min-w-0 gap-4 lg:grid-cols-2">
            <div className="min-w-0 rounded border border-zinc-800 bg-zinc-950/60 p-4">
              <h2 className="text-lg font-semibold">Recent runs</h2>
              <div className="mt-3 max-h-96 space-y-2 overflow-auto text-sm">
                {status.runs.map((run) => (
                  <div
                    key={run.id}
                    className="rounded border border-zinc-800 p-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <span className="font-mono text-xs text-zinc-500">
                        {run.id.slice(0, 8)}
                      </span>
                      <StatusPill status={run.status} />
                    </div>
                    <p className="mt-2 text-zinc-300">
                      {run.message || run.error || "--"}
                    </p>
                    <p className="mt-1 text-xs text-zinc-500">
                      Started {dateLabel(run.started_at)}
                    </p>
                  </div>
                ))}
                {!status.runs.length ? (
                  <p className="text-sm text-zinc-500">
                    No worker runs recorded.
                  </p>
                ) : null}
              </div>
            </div>

            <div className="min-w-0 rounded border border-zinc-800 bg-zinc-950/60 p-4">
              <h2 className="text-lg font-semibold">Worker error log</h2>
              <div className="mt-3 max-h-72 space-y-2 overflow-auto text-sm">
                {errorLogs.map((log) => (
                  <div
                    key={log.id}
                    className="rounded border border-red-900/70 bg-red-950/20 p-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <span className="uppercase text-red-300">
                        {log.level}
                      </span>
                      <span className="text-xs text-zinc-500">
                        {dateLabel(log.created_at)}
                      </span>
                    </div>
                    <p className="mt-2 text-red-100">{log.message}</p>
                  </div>
                ))}
                {!errorLogs.length ? (
                  <p className="text-sm text-zinc-500">
                    No worker errors have been recorded.
                  </p>
                ) : null}
              </div>
            </div>
          </section>

          <section className="min-w-0 rounded border border-zinc-800 bg-zinc-950/60 p-4">
            <h2 className="text-lg font-semibold">Worker logs</h2>
            <div className="mt-3 max-h-96 space-y-2 overflow-auto text-sm">
              {status.logs.map((log) => (
                <div
                  key={log.id}
                  className="rounded border border-zinc-800 p-3"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <span className="uppercase text-zinc-500">{log.level}</span>
                    <span className="text-xs text-zinc-500">
                      {dateLabel(log.created_at)}
                    </span>
                  </div>
                  <p className="mt-2 text-zinc-300">{log.message}</p>
                </div>
              ))}
              {!status.logs.length ? (
                <p className="text-sm text-zinc-500">
                  No worker logs recorded.
                </p>
              ) : null}
            </div>
          </section>
        </div>
      </details>
    </main>
  );
}
