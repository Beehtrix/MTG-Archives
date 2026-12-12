import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import {
  filterImportReviewItems,
  getImportReviewSummary,
  isImportItemReadyToCommit,
} from "../lib/import-review";

const rows = [
  {
    id: "resolved-1",
    status: "matched",
    cardPrintingId: "card-1",
    parsedRowJson: { quantity: 2, name: "Sol Ring", setCode: "cmm" },
    rawRowJson: { Name: "Sol Ring" },
    cardPrinting: {
      name: "Sol Ring",
      setCode: "cmm",
      collectorNumber: "1",
    },
  },
  {
    id: "review-1",
    status: "ambiguous",
    cardPrintingId: null,
    parsedRowJson: {
      quantity: 1,
      name: "Island",
      setCode: "und",
      locationName: "Box-0001",
    },
    rawRowJson: { Name: "Island" },
    message: "Multiple possible printings need review.",
  },
  {
    id: "failed-1",
    status: "error",
    cardPrintingId: null,
    parsedRowJson: { quantity: 3, name: "Bad Card" },
    rawRowJson: { Name: "Bad Card" },
    message: "Quantity must be a positive integer.",
  },
  {
    id: "committed-1",
    status: "imported",
    cardPrintingId: "card-2",
    quantityImported: 4,
    parsedRowJson: { quantity: 4, name: "Command Tower" },
  },
];

test("import review summary exposes useful counts", () => {
  const summary = getImportReviewSummary(rows);

  assert.equal(summary.parsedLines, 4);
  assert.equal(summary.totalCards, 10);
  assert.equal(summary.resolved, 1);
  assert.equal(summary.needsReview, 1);
  assert.equal(summary.failed, 1);
  assert.equal(summary.committed, 1);
  assert.equal(summary.readyToCommit, 1);
});

test("status filters isolate problem rows without rerunning resolution", () => {
  assert.deepEqual(
    filterImportReviewItems(rows, "resolved").map((row) => row.id),
    ["resolved-1"],
  );
  assert.deepEqual(
    filterImportReviewItems(rows, "needs-review").map((row) => row.id),
    ["review-1"],
  );
  assert.deepEqual(
    filterImportReviewItems(rows, "failed").map((row) => row.id),
    ["failed-1"],
  );
});

test("search matches imported names, messages, set codes, and locations", () => {
  assert.deepEqual(
    filterImportReviewItems(rows, "all", "box-0001").map((row) => row.id),
    ["review-1"],
  );
  assert.deepEqual(
    filterImportReviewItems(rows, "all", "positive integer").map(
      (row) => row.id,
    ),
    ["failed-1"],
  );
  assert.deepEqual(
    filterImportReviewItems(rows, "all", "cmm").map((row) => row.id),
    ["resolved-1"],
  );
});

test("commit eligibility excludes already committed and unresolved rows", () => {
  assert.equal(isImportItemReadyToCommit(rows[0]), true);
  for (const [quantity, eligible] of [[2_147_483_647, true], [2_147_483_648, false], [1.5, false], [0, false]] as const) {
    assert.equal(isImportItemReadyToCommit({...rows[0], parsedRowJson: {quantity}}), eligible);
  }
  assert.equal(isImportItemReadyToCommit(rows[1]), false);
  assert.equal(isImportItemReadyToCommit(rows[3]), false);
});

test("inventory imports only offer normal active non-system destinations", async () => {
  const source = await readFile("app/imports/page.tsx", "utf8");

  assert.match(source, /InventoryLocationKind\.NORMAL/);
  assert.match(source, /systemManaged: false/);
  assert.match(source, /!location\.systemManaged/);
  assert.match(source, /location\.active/);
});

test("CSV upload queues background resolution instead of resolving every row inline", async () => {
  const previewImport = await readFile("lib/import-csv-preview.ts", "utf8");

  assert.match(previewImport, /createOrReuseImportResolutionJob/);
  assert.match(previewImport, /processImportResolutionJob/);
  assert.match(previewImport, /Queued for automatic resolution/);
  assert.doesNotMatch(previewImport, /await findOrImportCard/);
});

test("legacy matches with invalid CSV quantities stay failed until corrected or explicitly skipped", () => {
  for (const quantity of [0, null, "1,000", "2x", ""]) {
    const row = { ...rows[0], status: "resolved", parsedRowJson: { quantity, error: "Quantity must be a positive integer." } };
    const counts = getImportReviewSummary([rows[0], row]);
    assert.equal(counts.readyToCommit, 1);
    assert.equal(counts.resolved, 1);
    assert.equal(counts.failed, 1);
    assert.equal(getImportReviewSummary([{ ...row, status: "skipped" }]).skipped, 1);
  }
});
