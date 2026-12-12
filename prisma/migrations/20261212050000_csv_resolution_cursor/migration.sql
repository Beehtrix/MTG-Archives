ALTER TABLE "ImportResolutionJob" ADD COLUMN "lastRowNumber" INTEGER, ADD COLUMN "lastRowId" TEXT;
CREATE INDEX "ImportBatchItem_importBatchId_rowNumber_id_idx" ON "ImportBatchItem" ("importBatchId", "rowNumber", "id");

-- Old row edits could fix a quantity while leaving its parser message in JSON.
UPDATE "ImportBatchItem" AS item
SET "parsedRowJson" = item."parsedRowJson" - 'error'
FROM "ImportBatch" AS batch
WHERE batch.id = item."importBatchId" AND batch."importType" LIKE 'inventory_csv:%'
  AND item."parsedRowJson"->>'error' LIKE '%Quantity must be a positive integer.%'
  AND trim(coalesce(item."parsedRowJson"->>'name', '')) <> ''
  AND CASE WHEN jsonb_typeof(item."parsedRowJson"->'quantity') = 'number'
      THEN (item."parsedRowJson"->>'quantity')::numeric > 0
        AND trunc((item."parsedRowJson"->>'quantity')::numeric) = (item."parsedRowJson"->>'quantity')::numeric
      ELSE false END;

-- Correct historical preview and completed-batch counts. Preserve stock, skips,
-- completed rows and attempts, including the original printing selection.
WITH changed AS (
  UPDATE "ImportBatchItem" AS item
  SET status = 'error', message = item."parsedRowJson"->>'error'
  FROM "ImportBatch" AS batch
  WHERE batch.id = item."importBatchId" AND batch."importType" LIKE 'inventory_csv:%'
    AND batch.status IN ('PREVIEW', 'IMPORTED', 'PARTIALLY_IMPORTED', 'IMPORTED_WITH_REVIEW', 'IMPORTED_WITH_ERRORS')
    AND item.status IN ('matched','new','resolved','manually_resolved','changed')
    AND coalesce(item."parsedRowJson"->>'error', '') <> ''
  RETURNING item.id, item."importBatchId"
), counts AS (
  SELECT item."importBatchId",
    count(*) FILTER (WHERE c.id IS NULL AND item.status IN ('matched','new','resolved','manually_resolved','changed','imported'))::int AS matched,
    count(*) FILTER (WHERE c.id IS NOT NULL OR item.status NOT IN ('matched','new','resolved','manually_resolved','changed','imported','skipped'))::int AS errors
  FROM "ImportBatchItem" AS item LEFT JOIN changed AS c ON c.id = item.id
  WHERE item."importBatchId" IN (SELECT "importBatchId" FROM changed)
  GROUP BY item."importBatchId"
)
UPDATE "ImportBatch" AS batch
SET "matchedRows" = counts.matched, "errorRows" = counts.errors,
  status = CASE WHEN batch.status IN ('IMPORTED', 'IMPORTED_WITH_REVIEW') THEN 'IMPORTED_WITH_ERRORS' ELSE batch.status END
FROM counts WHERE counts."importBatchId" = batch.id;
