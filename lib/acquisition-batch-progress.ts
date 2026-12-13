import { acquisitionReviewComplete, acquisitionSlotReviewState } from "./acquisition-review-display";

type Slot = Parameters<typeof acquisitionSlotReviewState>[0] & { position: number };

export type AcquisitionBatchStage = "capture" | "review" | "inventory" | "done";

/** What the person should do next. The page maps each kind to one button. */
export type AcquisitionNextStep =
  | { kind: "capture"; label: string; detail: string }
  | { kind: "paused"; label: string; detail: string }
  | { kind: "count"; label: string; detail: string }
  | { kind: "review"; label: string; detail: string }
  | { kind: "inventory"; label: string; detail: string }
  | { kind: "bulk"; label: string; detail: string }
  | { kind: "waiting"; label: string; detail: string }
  | { kind: "new-batch"; label: string; detail: string };

export type AcquisitionBatchCounts = {
  /** Not yet confirmed, or holding an unsaved correction. */
  toReview: number;
  /** Confirmed, but held by the batch (still capturing, count or allocation). */
  waiting: number;
  ready: number;
  added: number;
  ignored: number;
  /** Waiting cards whose physical count must be confirmed first. */
  countUncertain: number;
};

const plural = (count: number, one: string, many = one + "s") => `${count.toLocaleString("en-US")} ${count === 1 ? one : many}`;

export function acquisitionBatchCounts<T extends Slot>(slots: T[], hasDraft: (slot: T) => boolean = () => false): AcquisitionBatchCounts {
  const counts = { toReview: 0, waiting: 0, ready: 0, added: 0, ignored: 0, countUncertain: 0 };
  for (const slot of slots) {
    const draft = hasDraft(slot);
    const state = acquisitionSlotReviewState(slot, draft);
    if (state === "added") counts.added++;
    else if (state === "ignored") counts.ignored++;
    else if (state === "ready") counts.ready++;
    else if (draft || !acquisitionReviewComplete(slot)) counts.toReview++;
    else {
      counts.waiting++;
      if (slot.physicalReadiness?.reasons.includes("COUNT_UNCERTAIN")) counts.countUncertain++;
    }
  }
  return counts;
}

/** One stage and one recommended next step for a scan batch. Pure; the page
 * renders it and binds each step kind to an existing control. */
export function acquisitionBatchProgress(input: {
  phase: string;
  scanner: boolean;
  counts: AcquisitionBatchCounts;
  /** Confirmed scans beyond the keep limit, from the batch's Excess scans plan. */
  excess?: number;
}): { stage: AcquisitionBatchStage; paused: boolean; next: AcquisitionNextStep } {
  const { phase, scanner, counts } = input;
  const excess = input.excess ?? 0;
  if (phase === "PAUSED") return { stage: "capture", paused: true, next: { kind: "paused", label: "Refill or end the batch",
    detail: "The hopper emptied before the batch finished. Refill and resume, or end the batch to add its saved cards." } };
  if (phase === "DRAFT" || phase === "CAPTURING") {
    if (counts.toReview) return { stage: "capture", paused: false, next: { kind: "review", label: "Review next card",
      detail: `${plural(counts.toReview, "card")} to review. ${scanner ? "Scanning continues while you review." : "Stop capture when every card is photographed."}` } };
    return { stage: "capture", paused: false, next: { kind: "capture", label: scanner ? "Show scanner status" : "Open capture controls",
      detail: scanner ? "Cards appear here as they are scanned." : "Add card photos, then stop capture to add them to Inventory." } };
  }
  if (counts.toReview) return { stage: "review", paused: false, next: { kind: "review", label: "Review next card",
    detail: `${plural(counts.toReview, "card")} left to review${counts.ready ? `, ${counts.ready.toLocaleString("en-US")} ready to add` : ""}.` } };
  if (counts.countUncertain) return { stage: "review", paused: false, next: { kind: "count", label: "Confirm the physical count",
    detail: `${plural(counts.countUncertain, "card is", "cards are")} waiting for the physical count.` } };
  if (counts.ready && excess) return { stage: "inventory", paused: false, next: { kind: "bulk",
    label: `Pull ${plural(excess, "excess card")} for bulk`,
    detail: `${excess === 1 ? "This confirmed card is" : "These confirmed cards are"} beyond your keep limit. Pull them into a Bulk Box first, or add everything to Inventory to keep them.` } };
  if (counts.ready) return { stage: "inventory", paused: false, next: { kind: "inventory",
    label: `Add ${plural(counts.ready, "confirmed card")} to Inventory`,
    detail: "You will see the box, section and space before anything is saved." } };
  if (counts.waiting) return { stage: "inventory", paused: false, next: { kind: "waiting", label: "See why cards are waiting",
    detail: `${plural(counts.waiting, "confirmed card is", "confirmed cards are")} held by the batch. Open Inventory to see what is needed.` } };
  return { stage: "done", paused: false, next: { kind: "new-batch", label: "Start a new batch",
    detail: counts.added || counts.ignored ? `This batch is finished: ${counts.added.toLocaleString("en-US")} added, ${counts.ignored.toLocaleString("en-US")} ignored.` : "No cards were saved in this batch." } };
}
