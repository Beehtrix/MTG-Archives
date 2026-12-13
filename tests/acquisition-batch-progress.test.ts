import test from "node:test";
import assert from "node:assert/strict";
import { acquisitionBatchCounts, acquisitionBatchProgress } from "../lib/acquisition-batch-progress";

const review = { cardId: "printing", finish: "NONFOIL", condition: "NM", language: "en" };
const slot = (position: number, extra: Record<string, unknown> = {}) =>
  ({ position, committed: false, ignored: false, review: null, physicalReadiness: { reasons: [] as string[] }, ...extra });

test("counts separate cards to review from confirmed cards held by the batch", () => {
  const slots = [
    slot(0),
    slot(1, { review }),
    slot(2, { review, physicalReadiness: { reasons: ["ACQUISITION_NOT_SETTLED"] } }),
    slot(3, { review, physicalReadiness: { reasons: ["COUNT_UNCERTAIN"] } }),
    slot(4, { review, committed: true }),
    slot(5, { review, ignored: true }),
    slot(6, { review }),
  ];
  assert.deepEqual(acquisitionBatchCounts(slots, s => s.position === 6),
    { toReview: 2, waiting: 2, ready: 1, added: 1, ignored: 1, countUncertain: 1 });
});

const counts = (over: Partial<ReturnType<typeof acquisitionBatchCounts>> = {}) =>
  ({ toReview: 0, waiting: 0, ready: 0, added: 0, ignored: 0, countUncertain: 0, ...over });

test("next step follows the batch from capture to Inventory to done", () => {
  assert.equal(acquisitionBatchProgress({ phase: "PAUSED", scanner: true, counts: counts({ ready: 3 }) }).next.kind, "paused");
  assert.equal(acquisitionBatchProgress({ phase: "CAPTURING", scanner: true, counts: counts() }).next.kind, "capture");
  const capturing = acquisitionBatchProgress({ phase: "CAPTURING", scanner: false, counts: counts({ toReview: 2 }) });
  assert.deepEqual([capturing.stage, capturing.next.kind], ["capture", "review"]);
  assert.equal(acquisitionBatchProgress({ phase: "COMPLETE", scanner: true, counts: counts({ toReview: 1, ready: 4 }) }).next.kind, "review");
  assert.equal(acquisitionBatchProgress({ phase: "COMPLETE", scanner: true, counts: counts({ waiting: 1, countUncertain: 1, ready: 2 }) }).next.kind, "count");
  const ready = acquisitionBatchProgress({ phase: "STOPPING", scanner: false, counts: counts({ ready: 1 }) });
  assert.deepEqual([ready.stage, ready.next.label], ["inventory", "Add 1 confirmed card to Inventory"]);
  assert.equal(acquisitionBatchProgress({ phase: "COMPLETE", scanner: true, counts: counts({ waiting: 2 }) }).next.kind, "waiting");
  const done = acquisitionBatchProgress({ phase: "COMPLETE", scanner: true, counts: counts({ added: 5, ignored: 1 }) });
  assert.deepEqual([done.stage, done.next.kind], ["done", "new-batch"]);
  assert.match(done.next.detail, /5 added, 1 ignored/);
});

test("excess scans are pulled for bulk before the rest goes to Inventory", () => {
  const ready = counts({ ready: 5 });
  const bulk = acquisitionBatchProgress({ phase: "COMPLETE", scanner: true, counts: ready, excess: 2 });
  assert.deepEqual([bulk.stage, bulk.next.kind, bulk.next.label], ["inventory", "bulk", "Pull 2 excess cards for bulk"]);
  assert.equal(acquisitionBatchProgress({ phase: "COMPLETE", scanner: true, counts: ready, excess: 0 }).next.kind, "inventory");
  // Review still comes first; excess never interrupts capture or review.
  assert.equal(acquisitionBatchProgress({ phase: "COMPLETE", scanner: true, counts: counts({ toReview: 1, ready: 5 }), excess: 2 }).next.kind, "review");
});
