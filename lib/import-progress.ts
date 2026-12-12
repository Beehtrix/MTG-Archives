export type ImportProgressCounts = {
  total: number;
  processed: number;
  matched: number;
  needsReview: number;
  skipped: number;
  failed: number;
  percent: number;
  terminal: boolean;
  statusLabel: string;
};

const terminalBatchStatuses = new Set([
  "IMPORTED",
  "IMPORTED_WITH_ERRORS",
  "FAILED",
  "CANCELLED",
  "CANCELED",
  "UNDONE",
]);
const readyStatuses = new Set([
  "matched",
  "new",
  "resolved",
  "manually_resolved",
  "changed",
  "imported",
]);
const reviewStatuses = new Set([
  "unmatched",
  "ambiguous",
  "suggested_match",
  "not_found",
]);
const failedStatuses = new Set(["error", "cannot_undo"]);

export function calculateImportProgress(input: {batchStatus: string; itemStatuses: string[]}) {
  const counts = new Map<string, number>();
  for (const status of input.itemStatuses) counts.set(status, (counts.get(status) ?? 0) + 1);
  return importProgressFromCounts(input.batchStatus, counts);
}

export function importProgressFromCounts(batchStatus: string, counts: Map<string, number>): ImportProgressCounts {
  let total = 0, matched = 0, failed = 0, needsReview = 0;
  const skipped = counts.get("skipped") ?? 0;
  for (const [status, count] of counts) {
    total += count;
    if (readyStatuses.has(status)) matched += count;
    if (failedStatuses.has(status)) failed += count;
    if (reviewStatuses.has(status)) needsReview += count;
  }
  const processed = Math.min(total, matched + skipped + failed + needsReview);
  const percent = total > 0 ? Math.round((processed / total) * 100) : 0;
  const terminal =
    terminalBatchStatuses.has(batchStatus) ||
    (total > 0 && processed >= total && batchStatus !== "RUNNING");
  const statusLabel = terminal
    ? "Identification complete"
    : total > 0
      ? `Processing ${processed} of ${total}`
      : "Preparing card identification";
  return {
    total,
    processed,
    matched,
    needsReview,
    skipped,
    failed,
    percent,
    terminal,
    statusLabel,
  };
}
