import { Prisma } from "@prisma/client";
import { getImportReviewSummary, importableStatuses, type ImportReviewFilter } from "./import-review";

import { normalizeLocationName } from "./inventory-locations";

export const importReviewPageSize = 25;
const rowQuantity = Prisma.sql`CASE WHEN pg_input_is_valid(i."parsedRowJson"->>'quantity', 'double precision')
  THEN (i."parsedRowJson"->>'quantity')::float8 END`;
const bucket = Prisma.sql`CASE
  WHEN i.status = 'imported' THEN 'committed'
  WHEN i.status = 'skipped' THEN 'skipped'
  WHEN i.status = 'error' OR COALESCE(i."parsedRowJson"->>'error','') <> ''
    OR NOT COALESCE(${rowQuantity} > 0 AND ${rowQuantity} <= 2147483647 AND trunc(${rowQuantity}) = ${rowQuantity}, false) THEN 'failed'
  WHEN i.status IN ('ambiguous', 'suggested_match') THEN 'needs-review'
  WHEN i."cardPrintingId" IS NULL OR i.status = 'unmatched' THEN 'unresolved'
  WHEN i.status IN (${Prisma.join(importableStatuses)}) THEN 'resolved'
  ELSE 'failed' END`;

type Group = {
  status: string; bucket: Exclude<ImportReviewFilter, "all">; rows: number; copies: number;
  ready: number; readyCopies: number; warnings: number; legacy: number;
  deletes: number; reductions: number; cannotUndo: number;
};

export async function readImportReviewStats(db: Prisma.TransactionClient, batchId?: string) {
  const groups = batchId ? await db.$queryRaw<Group[]>`
    WITH input AS (
      SELECT i.*, ${bucket} AS bucket,
        CASE WHEN pg_input_is_valid(i."parsedRowJson"->>'quantity', 'double precision')
          THEN (i."parsedRowJson"->>'quantity')::float8 END AS q
      FROM "ImportBatchItem" i WHERE i."importBatchId" = ${batchId}
    ), rows AS (
      SELECT *, q > 0 AND q < 'Infinity'::float8 AS positive FROM input
    )
    SELECT status, bucket, count(*)::int AS rows,
      COALESCE(sum(q) FILTER (WHERE positive), 0) AS copies,
      count(*) FILTER (WHERE bucket = 'resolved' AND positive AND q <= 2147483647 AND trunc(q) = q)::int AS ready,
      COALESCE(sum(q) FILTER (WHERE bucket = 'resolved' AND positive AND q <= 2147483647 AND trunc(q) = q), 0) AS "readyCopies",
      count(*) FILTER (WHERE message ILIKE '%warning%' OR COALESCE("parsedRowJson"->>'warning','') <> '')::int AS warnings,
      count("pullId")::int AS legacy,
      count(*) FILTER (WHERE status = 'imported' AND "createdNewInventoryItem" AND "beforeQuantity" = 0 AND "inventoryItemId" IS NOT NULL)::int AS deletes,
      count(*) FILTER (WHERE status = 'imported' AND "updatedExistingInventoryItem" AND "inventoryItemId" IS NOT NULL)::int AS reductions,
      count(*) FILTER (WHERE status = 'imported' AND ("pullId" IS NOT NULL OR COALESCE("quantityImported",0) = 0
        OR "beforeQuantity" IS NULL OR "afterQuantity" IS NULL))::int AS "cannotUndo"
    FROM rows GROUP BY status, bucket` : [];
  const summary = getImportReviewSummary([]);
  const statusCounts = new Map<string, number>();
  const undoPreview = {totalItems: 0, legacySourceRecords: 0, inventoryDeletes: 0, quantityReductions: 0, cannotUndo: 0};
  let readyCopyCount = 0;
  for (const g of groups) {
    statusCounts.set(g.status, (statusCounts.get(g.status) ?? 0) + g.rows);
    summary.parsedLines += g.rows;
    summary.totalCards += g.copies;
    summary.readyToCommit += g.ready;
    summary.warnings += g.warnings;
    summary[g.bucket === "needs-review" ? "needsReview" : g.bucket] += g.rows;
    readyCopyCount += g.readyCopies;
    undoPreview.totalItems += g.rows;
    undoPreview.legacySourceRecords += g.legacy;
    undoPreview.inventoryDeletes += g.deletes;
    undoPreview.quantityReductions += g.reductions;
    undoPreview.cannotUndo += g.cannotUndo;
  }
  return {summary, statusCounts, undoPreview, readyCopyCount};
}

const reviewPrinting = { select: {name: true, setCode: true, collectorNumber: true, setName: true, imageUri: true, imageUris: true} } as const;
const reviewRow = {
  id: true, rowNumber: true, status: true, message: true, parsedRowJson: true, parsedFoilStatus: true,
  parsedCondition: true, cardPrintingId: true, cardPrinting: reviewPrinting,
} as const;

export async function readImportReviewPage(db: Prisma.TransactionClient, batchId: string, filter: ImportReviewFilter,
  search: string, requestedPage: number, resolveId?: string) {
  const {summary, statusCounts, readyCopyCount, undoPreview} = await readImportReviewStats(db, batchId);
  const filterCounts = {all: summary.parsedLines, resolved: summary.resolved, "needs-review": summary.needsReview,
    unresolved: summary.unresolved, failed: summary.failed, skipped: summary.skipped, committed: summary.committed};
  const cardJoin = search ? Prisma.sql`LEFT JOIN "Card" c ON c.id = i."cardPrintingId"` : Prisma.empty;
  const searchClause = search ? Prisma.sql`AND EXISTS (SELECT 1 FROM unnest(ARRAY[
    i."parsedRowJson"->>'name', c.name, i."parsedRowJson"->>'setCode', c."setCode",
    i."parsedRowJson"->>'collectorNumber', c."collectorNumber", i.message, i."parsedRowJson"->>'warning',
    i."parsedRowJson"->>'locationName',
    regexp_replace(i."rawRowJson"::text, '("(?:[^"\\\\]|\\\\.)*")|([,:]) ', '\\1\\2', 'g')
  ]) AS text_fields(v) WHERE strpos(lower(v),lower(${search})) > 0)` : Prisma.empty;
  const from = Prisma.sql`FROM "ImportBatchItem" i ${cardJoin} WHERE i."importBatchId" = ${batchId}
    ${filter === "all" ? Prisma.empty : Prisma.sql`AND ${bucket} = ${filter}`} ${searchClause}`;
  const total = search ? (await db.$queryRaw<{n:number}[]>`SELECT count(*)::int AS n ${from}`)[0].n : filterCounts[filter];
  const totalPages = Math.max(1, Math.ceil(total / importReviewPageSize));
  const page = Number.isSafeInteger(requestedPage) ? Math.max(1, Math.min(totalPages, requestedPage)) : 1;
  const skip = (page - 1) * importReviewPageSize;
  const ids = await db.$queryRaw<{id:string}[]>`SELECT i.id ${from} ORDER BY i."rowNumber", i.id LIMIT ${importReviewPageSize} OFFSET ${skip}`;
  const items = ids.length ? await db.importBatchItem.findMany({where: {importBatchId: batchId, id: {in: ids.map(row => row.id)}},
    select: reviewRow, orderBy: [{rowNumber:"asc"}, {id:"asc"}]}) : [];
  const firstProblemItem = summary.unresolved + summary.needsReview + summary.failed > 0
    ? (await db.$queryRaw<{id:string}[]>`SELECT i.id FROM "ImportBatchItem" i WHERE i."importBatchId" = ${batchId}
      AND ${bucket} IN ('needs-review','unresolved','failed') ORDER BY i."rowNumber", i.id LIMIT 1`)[0] : undefined;
  const resolverItem = resolveId ? await db.importBatchItem.findFirst({where:{id:resolveId,importBatchId:batchId},
    select:{...reviewRow, resolutionAttempts:{orderBy:{attemptedAt:"desc"},take:10,select:{id:true, mode:true, resolutionMethod:true, confidence:true, previousStatus:true, newStatus:true, queryUsed:true, message:true}}}}) : null;
  return {items, summary, statusCounts, undoPreview, readyCopyCount, filterCounts, resolverItem, firstProblemItem,
    pagination:{page,totalPages,total,from:total ? skip+1 : 0,to:skip+items.length}};
}

/** Read consent inputs only for ready rows whose CSV destination is unavailable. */
export async function readUnavailableImportLocations(
  db: Prisma.TransactionClient, batchId: string, locations: { normalizedName: string }[],
) {
  const namedReadyRows = Prisma.sql`FROM "ImportBatchItem" i
    WHERE i."importBatchId" = ${batchId} AND ${bucket} = 'resolved'
      AND i."parsedRowJson"->>'locationName' <> ''`;
  const names = await db.$queryRaw<{name: string}[]>`
    SELECT DISTINCT i."parsedRowJson"->>'locationName' AS name ${namedReadyRows}`;
  const available = new Set(locations.map(location => location.normalizedName));
  const missing = names.map(row => row.name).filter(name => name.trim() && !available.has(normalizeLocationName(name)));
  if (!missing.length) return [];
  return db.$queryRaw<{id: string; parsedRowJson: {locationName: string; quantity: number}}[]>`
    SELECT i.id, jsonb_build_object('locationName', i."parsedRowJson"->'locationName',
      'quantity', i."parsedRowJson"->'quantity') AS "parsedRowJson" ${namedReadyRows}
      AND i."parsedRowJson"->>'locationName' = ANY(${missing}::text[])
      AND CASE WHEN pg_input_is_valid(i."parsedRowJson"->>'quantity','double precision')
        THEN (i."parsedRowJson"->>'quantity')::float8 > 0 AND (i."parsedRowJson"->>'quantity')::float8 <= 2147483647
          AND trunc((i."parsedRowJson"->>'quantity')::float8) = (i."parsedRowJson"->>'quantity')::float8 ELSE false END`;
}
