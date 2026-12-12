import { ViewerTime } from "@/components/ViewerTime";
import { AdminNav } from "@/components/admin/AdminNav";
export const dynamic = "force-dynamic";

import { randomUUID } from "node:crypto";
import { NotificationDeliveryStatus } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { Nav } from "@/components/Nav";
import { SubmitButton } from "@/components/feedback/SubmitButton";
import { requireAdminMode } from "@/lib/auth";
import { getNotificationDeliveryHealth } from "@/lib/notification-delivery";
import { createNotification } from "@/lib/notifications";
import { prisma } from "@/lib/prisma";

async function queueDiagnostic(formData: FormData) {
  "use server";
  const user = await requireAdminMode();
  const mode = formData.get("mode") === "fail" ? "fail" : "success";
  const sourceId = `diagnostic:${randomUUID()}`;
  const notification = await prisma.$transaction((tx) =>
    createNotification(
      {
        recipientUserId: user.id,
        type: "system.delivery_diagnostic",
        category: "system",
        title:
          mode === "fail"
            ? "Failure delivery diagnostic queued"
            : "Delivery diagnostic queued",
        message:
          mode === "fail"
            ? "This local diagnostic intentionally fails to demonstrate retry and failure visibility."
            : "This local diagnostic confirms that the asynchronous delivery queue is processing jobs.",
        href: "/admin/notifications",
        sourceType: "delivery_diagnostic",
        sourceId,
        deliveries: [
          {
            transport: "diagnostic",
            destinationKey: `admin:${user.id}`,
            payload: { mode, sourceId },
          },
        ],
      },
      tx,
    ),
  );
  revalidatePath("/admin/notifications");
  revalidatePath("/notifications");
  redirect(
    `/admin/notifications?queued=${encodeURIComponent(notification.id)}`,
  );
}

async function retryDelivery(formData: FormData) {
  "use server";
  await requireAdminMode();
  const jobId = String(formData.get("jobId") || "");
  const job = await prisma.notificationDeliveryJob.findUnique({
    where: { id: jobId },
    select: { id: true, status: true, attemptCount: true, maxAttempts: true },
  });
  if (!job || job.status !== NotificationDeliveryStatus.FAILED) {
    redirect("/admin/notifications?error=Delivery+job+is+not+retryable");
  }
  const retried = await prisma.notificationDeliveryJob.updateMany({
    where: { id: job.id, status: NotificationDeliveryStatus.FAILED, attemptCount: job.attemptCount },
    data: {
      status: NotificationDeliveryStatus.PENDING,
      nextAttemptAt: new Date(),
      claimToken: null,
      claimedAt: null,
      claimExpiresAt: null,
      maxAttempts: Math.max(job.maxAttempts, job.attemptCount + 1),
    },
  });
  if (!retried.count) redirect("/admin/notifications?error=Delivery+job+has+already+changed");
  revalidatePath("/admin/notifications");
  redirect(`/admin/notifications?retried=${encodeURIComponent(job.id)}`);
}

function dateLabel(value: Date | null) {
  return value ? <ViewerTime value={value} /> : "—";
}

function StatusPill({ status }: { status: NotificationDeliveryStatus }) {
  const tone =
    status === NotificationDeliveryStatus.SENT
      ? "border-emerald-700/60 bg-emerald-950/40 text-emerald-200"
      : status === NotificationDeliveryStatus.SENDING
        ? "border-sky-700/60 bg-sky-950/40 text-sky-200"
        : status === NotificationDeliveryStatus.FAILED
          ? "border-red-700/60 bg-red-950/40 text-red-200"
          : "border-amber-700/60 bg-amber-950/40 text-amber-200";
  return (
    <span
      className={`rounded border px-2 py-0.5 text-xs font-semibold ${tone}`}
    >
      {status}
    </span>
  );
}

export default async function AdminNotificationsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  await requireAdminMode();
  const params = await searchParams;
  const health = await getNotificationDeliveryHealth();
  const query = (params.q ?? "").trim().toLowerCase();
  const status =
    Object.values(NotificationDeliveryStatus).find(
      (value) => value === params.status,
    ) ?? "";
  const jobs = health.recentJobs.filter(
    (job) =>
      (!status || job.status === status) &&
      (!query ||
        [
          job.id,
          job.sourceType,
          job.destinationKey,
          job.transport,
          job.notification?.title,
          job.notification?.recipientUser.displayName,
          job.notification?.recipientUser.username,
        ].some((value) => value?.toLowerCase().includes(query))),
  );

  return (
    <main className="task-workspace min-w-0 space-y-4 p-4 sm:p-8">
      <Nav />
      <AdminNav active="notifications" />
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-amber-200">
            System console
          </p>
          <h1 className="text-3xl font-bold text-stone-50">
            Notification delivery
          </h1>
          <p className="mt-1 max-w-3xl text-sm text-stone-400">
            Transport-neutral outbound jobs run independently from web requests.
            Claims expire safely, failures retain every attempt, and local
            notifications continue working if this worker is stopped.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <a
            href="/admin/notifications/trade-announcements"
            className="rounded border border-purple-800 px-3 py-2 text-sm text-purple-100 hover:bg-purple-950/40"
          >
            Trade announcements
          </a>
          <a
            href="/admin"
            className="rounded border border-stone-700 px-3 py-2 text-sm text-stone-200 hover:bg-stone-900"
          >
            Back to admin
          </a>
          <a
            href="/admin/notifications"
            className="rounded border border-cyan-800 px-3 py-2 text-sm text-cyan-100 hover:bg-cyan-950/40"
          >
            Refresh
          </a>
        </div>
      </header>

      {params.queued ? (
        <p className="rounded border border-sky-800 bg-sky-950/30 p-3 text-sm text-sky-100">
          Diagnostic queued. The notification worker will claim it on its next
          poll.
        </p>
      ) : null}
      {params.retried ? (
        <p className="rounded border border-amber-800 bg-amber-950/30 p-3 text-sm text-amber-100">
          Failed delivery released back to the queue.
        </p>
      ) : null}
      {params.error ? (
        <p className="rounded border border-red-800 bg-red-950/30 p-3 text-sm text-red-100">
          {params.error}
        </p>
      ) : null}

      <section className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {Object.values(NotificationDeliveryStatus).map((status) => (
          <div
            key={status}
            className="rounded-lg border border-[var(--app-border)] bg-[var(--app-surface)] p-4"
          >
            <p className="text-xs uppercase tracking-wide text-stone-500">
              {status}
            </p>
            <p className="mt-1 text-2xl font-semibold text-stone-50">
              {health.byStatus[status].toLocaleString()}
            </p>
          </div>
        ))}
      </section>

      <section className="overflow-hidden rounded-lg border border-[var(--app-border)] bg-[var(--app-surface)]">
        <div className="border-b border-[var(--app-border)] p-4">
          <h2 className="text-lg font-semibold text-stone-100">Recent jobs</h2>
          <p className="text-sm text-stone-400">
            Destination keys are identifiers only; secrets and credentials do
            not belong in this queue.
          </p>
        </div>
        <form
          method="get"
          className="flex flex-wrap items-end gap-3 border-b border-[var(--app-border)] p-4 text-sm"
        >
          <label className="flex min-w-0 flex-1 flex-col gap-1">
            Find a recent job
            <input
              name="q"
              type="search"
              defaultValue={params.q ?? ""}
              className="min-w-0 rounded border border-stone-700 bg-stone-950 p-2"
            />
          </label>
          <label className="flex flex-col gap-1">
            Status
            <select
              name="status"
              defaultValue={status}
              className="rounded border border-stone-700 bg-stone-950 p-2"
            >
              <option value="">All statuses</option>
              {Object.values(NotificationDeliveryStatus).map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
          </label>
          <button className="rounded border border-stone-700 px-3 py-2">
            Filter jobs
          </button>
          {query || status ? (
            <a href="/admin/notifications" className="px-3 py-2 underline">
              Clear filters
            </a>
          ) : null}
          <p className="w-full text-stone-400">
            Showing {jobs.length} of the latest {health.recentJobs.length} jobs.
            Status totals above cover the entire queue.
          </p>
        </form>
        {jobs.length ? (
          <div
            role="region"
            aria-label="Recent delivery jobs"
            tabIndex={0}
            className="max-h-[36rem] overflow-auto divide-y divide-[#2a332d]"
          >
            {jobs.map((job) => (
              <article
                key={job.id}
                className="min-w-0 break-words space-y-3 p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusPill status={job.status} />
                      <span className="font-medium text-stone-100">
                        {job.notification?.title ??
                          (job.sourceType === "trade.completed"
                            ? "Trade completed announcement"
                            : job.sourceType)}
                      </span>
                      <span className="rounded border border-stone-700 px-2 py-0.5 text-xs text-stone-400">
                        {job.transport}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-stone-500">
                      {job.notification
                        ? job.notification.recipientUser.displayName ||
                          job.notification.recipientUser.username
                        : "System event"}{" "}
                      · {job.destinationKey} · {job.attemptCount}/
                      {job.maxAttempts} attempts
                    </p>
                  </div>
                  {job.status === NotificationDeliveryStatus.FAILED ? (
                    <form action={retryDelivery}>
                      <input type="hidden" name="jobId" value={job.id} />
                      <SubmitButton
                        pendingLabel="Releasing…"
                        className="rounded border border-amber-800 px-3 py-1.5 text-xs text-amber-100 hover:bg-amber-950/40"
                      >
                        Retry now
                      </SubmitButton>
                    </form>
                  ) : null}
                </div>
                <dl className="grid gap-2 text-xs text-stone-400 md:grid-cols-4">
                  <div>
                    <dt className="text-stone-600">Created</dt>
                    <dd>{dateLabel(job.createdAt)}</dd>
                  </div>
                  <div>
                    <dt className="text-stone-600">Next attempt</dt>
                    <dd>{dateLabel(job.nextAttemptAt)}</dd>
                  </div>
                  <div>
                    <dt className="text-stone-600">Lease expires</dt>
                    <dd>{dateLabel(job.claimExpiresAt)}</dd>
                  </div>
                  <div>
                    <dt className="text-stone-600">Sent</dt>
                    <dd>{dateLabel(job.sentAt)}</dd>
                  </div>
                </dl>
                {job.lastError ? (
                  <p className="rounded border border-red-950 bg-red-950/20 p-2 text-xs text-red-200">
                    {job.lastError}
                  </p>
                ) : null}
                {job.attempts.length ? (
                  <details className="text-xs">
                    <summary className="cursor-pointer text-stone-400">
                      Recent attempt history
                    </summary>
                    <ul className="mt-2 space-y-1 text-stone-500">
                      {job.attempts.map((attempt) => (
                        <li key={attempt.id}>
                          #{attempt.attemptNumber} {attempt.status} ·{" "}
                          {dateLabel(attempt.finishedAt)}
                          {attempt.errorMessage
                            ? ` · ${attempt.errorMessage}`
                            : ""}
                        </li>
                      ))}
                    </ul>
                  </details>
                ) : null}
              </article>
            ))}
          </div>
        ) : (
          <p className="p-6 text-sm text-stone-500">
            {health.recentJobs.length
              ? "No recent jobs match these filters."
              : "No outbound delivery jobs have been queued."}
          </p>
        )}
      </section>
      <details className="rounded-lg border border-[var(--app-border)] bg-[var(--app-surface)]">
        <summary className="cursor-pointer p-4 font-medium">
          Queue diagnostics
        </summary>
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-[var(--app-border)] p-4">
          <div>
            <h2 className="text-lg font-semibold text-stone-100">
              Queue diagnostics
            </h2>
            <p className="text-sm text-stone-400">
              These local-only jobs exercise success and bounded retry paths
              without contacting an external service.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <form action={queueDiagnostic}>
              <input type="hidden" name="mode" value="success" />
              <SubmitButton
                pendingLabel="Queueing…"
                className="rounded border border-emerald-700 px-3 py-2 text-sm text-emerald-100 hover:bg-emerald-950/40"
              >
                Queue success test
              </SubmitButton>
            </form>
            <form action={queueDiagnostic}>
              <input type="hidden" name="mode" value="fail" />
              <SubmitButton
                pendingLabel="Queueing…"
                className="rounded border border-red-800 px-3 py-2 text-sm text-red-100 hover:bg-red-950/40"
                confirmMessage="Queue an intentional failure to review retry visibility?"
              >
                Queue failure test
              </SubmitButton>
            </form>
          </div>
        </div>
      </details>
    </main>
  );
}
