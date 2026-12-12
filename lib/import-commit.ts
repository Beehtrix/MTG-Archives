import { createHash } from "node:crypto";
import { normalizeInventoryLanguage } from "./inventory-language";
import {
  FoilStatus,
  InventoryLocationKind,
  InventorySourceType,
  Prisma,
  PrismaClient,
} from "@prisma/client";
import {
  importableStatuses,
  importRowParseError,
} from "./import-review";
import {
  ensureDefaultLocation,
  normalizeLocationName,
  normalizeLocationSection,
} from "./inventory-locations";
import { normalizeInventoryCondition } from "./inventory-condition";
import { readImportReviewStats, readUnavailableImportLocations } from "./import-review-page";
import { inventoryAuditAction } from "./inventory-audit";
import { writeInventoryReceipt } from "./inventory-receipt";

type ParsedRow = {
  quantity: number;
  foilStatus?: FoilStatus;
  condition?: string;
  language?: string;
  notes?: string;
  locationName?: string;
  locationSection?: string;
};
export type CommitImportInput = {
  batchId: string;
  actingUserId: string;
  playerId?: string | null;
  isAdmin: boolean;
  destinationLocationId?: string;
  destinationLocationSection?: string;
  fallbackConfirmation?: string;
  reviewedCommittedRows?: number;
};

export class ImportLocationReviewRequired extends Error {}

export function reviewImportLocations(
  items: { id: string; parsedRowJson: unknown }[],
  locations: { normalizedName: string }[],
) {
  const available = new Set(locations.map(location => location.normalizedName));
  const missing = new Map<string, string>();
  const signatureRows: [string, string, number][] = [];
  for (const item of items) {
    const parsed = item.parsedRowJson as ParsedRow;
    const name = parsed.locationName?.trim();
    if (name && !available.has(normalizeLocationName(name))) {
      missing.set(item.id, name);
      signatureRows.push([item.id, normalizeLocationName(name), parsed.quantity]);
    }
  }
  signatureRows.sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0);
  const confirmation = signatureRows.length
    ? createHash("sha256").update(JSON.stringify(signatureRows)).digest("hex")
    : null;
  return { missing, confirmation };
}

// A serialization conflict rolls back every effect. Re-read eligibility on retry,
// so a competing confirmation can commit each row only once.
export async function importTransaction<T>(
  db: PrismaClient,
  work: (tx: Prisma.TransactionClient) => Promise<T>,
  isolationLevel: Prisma.TransactionIsolationLevel = Prisma.TransactionIsolationLevel.Serializable,
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await db.$transaction(work, {
        isolationLevel,
        maxWait: 10_000,
        timeout: 60_000,
      });
    } catch (error) {
      if (
        !(error instanceof Prisma.PrismaClientKnownRequestError) ||
        !(
          error.code === "P2034" ||
          (error.code === "P2010" &&
            ["40001", "40P01"].includes(String(error.meta?.code)))
        ) ||
        attempt >= 7
      )
        throw error;
      // Let the competing serializable transaction finish before re-reading
      // eligibility. Immediate retries can repeatedly hit the same pivot.
      const delayMs =
        Math.min(250, 15 * 2 ** attempt) + Math.floor(Math.random() * 25);
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
  }
}

// Keep each receipt, audit entry and row status in the same transaction.
const rowsPerTransaction = 100;

export class ImportCommitInterrupted extends Error {}

async function readCommitBatch(tx: Prisma.TransactionClient, input: CommitImportInput) {
  const batch = await tx.importBatch.findUnique({where: {id: input.batchId}});
  if (!batch) throw new Error("Import batch not found.");
  if (!input.isAdmin && batch.selectedPlayerId !== input.playerId)
    throw new Error("Not authorized for this import batch.");
  if (batch.importType.split(":")[1] === "preview")
    throw new Error("This batch was created as preview only. Upload again with an import duplicate behavior to commit it.");
  return batch;
}

export async function commitImportBatch(db: PrismaClient, input: CommitImportInput) {
  // Freeze the original selection. Newly resolved rows need another confirmation.
  const plan = await importTransaction(db, async tx => {
    const batch = await readCommitBatch(tx, input);
    const where = {importBatchId: batch.id, status: {in: importableStatuses}, cardPrintingId: {not: null}};
    const rows = await tx.importBatchItem.findMany({where, select: {id: true}, orderBy: [{rowNumber: "asc"}, {id: "asc"}]});
    const committed = await tx.importBatchItem.count({where: {importBatchId: batch.id, status: "imported"}});
    if (!rows.length && !committed) throw new Error("No resolved cards are ready to commit.");
    if (input.reviewedCommittedRows !== undefined && input.reviewedCommittedRows !== committed)
      throw new ImportCommitInterrupted("The batch changed after this review.");
    const locations = await tx.inventoryLocation.findMany({
      where: {ownerPlayerId: batch.selectedPlayerId, active: true, kind: InventoryLocationKind.NORMAL, systemManaged: false},
      select: {normalizedName: true},
    });
    const missing = await readUnavailableImportLocations(tx, batch.id, locations);
    const consent = reviewImportLocations(missing, []);
    if (consent.confirmation && consent.confirmation !== input.fallbackConfirmation)
      throw new ImportLocationReviewRequired("Review the unavailable CSV locations before committing.");
    return {rows, committed, approved: new Map(missing.map(row => [row.id, row.parsedRowJson]))};
  });

  let committedRows = 0;
  let fallbackRows = 0;
  for (let start = 0; start < plan.rows.length; start += rowsPerTransaction) {
    const ids = plan.rows.slice(start, start + rowsPerTransaction).map(row => row.id);
    try {
      const result = await importTransaction(db, tx =>
        commitImportChunk(tx, input, ids, plan.committed + committedRows, plan.approved),
      );
      if (!result) break;
      committedRows += result.committedRows;
      fallbackRows += result.fallbackRows;
    } catch (error) {
      if (!committedRows || error instanceof ImportLocationReviewRequired) throw error;
      throw new ImportCommitInterrupted("Import stopped after saving part of the batch.", {cause: error});
    }
  }
  return {committedRows, fallbackRows};
}

async function commitImportChunk(
  tx: Prisma.TransactionClient,
  input: CommitImportInput,
  ids: string[],
  expectedCommitted: number,
  approvedLocations: Map<string, {locationName: string; quantity: number}>,
) {
  const batch = await readCommitBatch(tx, input);
  const committed = await tx.importBatchItem.count({where: {importBatchId: batch.id, status: "imported"}});
  if (batch.status.endsWith("UNDONE") || committed !== expectedCommitted)
    return null;
  const duplicateBehavior = batch.importType.split(":")[1] || "add";
  const readyItems = await tx.importBatchItem.findMany({
    where: {importBatchId: batch.id, id: {in: ids}, status: {in: importableStatuses}, cardPrintingId: {not: null}},
    orderBy: [{rowNumber: "asc"}, {id: "asc"}],
  });
  const defaultLocationIdRaw = input.destinationLocationId || "";
  const defaultLocationSection = normalizeLocationSection(
    input.destinationLocationSection,
  );
  const defaultLocation = defaultLocationIdRaw
    ? await tx.inventoryLocation.findFirst({
        where: {
          id: defaultLocationIdRaw,
          ownerPlayerId: batch.selectedPlayerId,
          active: true,
          kind: InventoryLocationKind.NORMAL,
          systemManaged: false,
        },
      })
    : await ensureDefaultLocation(tx, batch.selectedPlayerId);
  if (
    !defaultLocation ||
    !defaultLocation.active ||
    defaultLocation.kind !== InventoryLocationKind.NORMAL ||
    defaultLocation.systemManaged
  )
    throw new Error("Choose a destination location before committing.");

  const requestedNames = new Set<string>();
  for (const item of readyItems) {
    const name = (item.parsedRowJson as ParsedRow).locationName;
    if (name?.trim()) requestedNames.add(normalizeLocationName(name));
  }
  const namedLocations = requestedNames.size ? await tx.inventoryLocation.findMany({
    where: {
      ownerPlayerId: batch.selectedPlayerId,
      normalizedName: { in: [...requestedNames] },
      active: true, kind: InventoryLocationKind.NORMAL, systemManaged: false,
    },
    select: { id: true, normalizedName: true },
  }) : [];
  const review = reviewImportLocations(readyItems, namedLocations);
  for (const item of readyItems) {
    const name = review.missing.get(item.id);
    const parsed = item.parsedRowJson as ParsedRow;
    if (!name || importRowParseError(parsed)) continue;
    const approved = approvedLocations.get(item.id);
    if (!approved || normalizeLocationName(approved.locationName) !== normalizeLocationName(name) ||
      Number(approved.quantity) !== Number(parsed.quantity))
      throw new ImportLocationReviewRequired("A CSV destination changed. Review the remaining rows.");
  }
  const byName = new Map(namedLocations.map(location => [location.normalizedName, location]));
  let committedRows = 0;
  let fallbackRows = 0;
  for (const currentItem of readyItems) {
    const parsedRow = currentItem.parsedRowJson as ParsedRow;
    const quantity = Number(parsedRow.quantity);
    const error = importRowParseError(parsedRow);
    if (error) {
      await tx.importBatchItem.update({
        where: { id: currentItem.id },
        data: {
          status: "error",
          message: error,
        },
      });
      continue;
    }
    const foilStatus = (currentItem.parsedFoilStatus ||
      parsedRow.foilStatus ||
      "NONFOIL") as FoilStatus;
    const condition = normalizeInventoryCondition(
      currentItem.parsedCondition || parsedRow.condition,
    );
    const rowLocation = parsedRow.locationName ? byName.get(normalizeLocationName(parsedRow.locationName)) : null;
    const unavailable = review.missing.get(currentItem.id);
    const locationId = rowLocation?.id ?? defaultLocation.id;
    const locationSection = normalizeLocationSection(
      parsedRow.locationSection ?? defaultLocationSection,
    );
    const language = normalizeInventoryLanguage(parsedRow.language || "EN");
    const matchingWhere = {
      currentOwnerId: batch.selectedPlayerId,
      originalOpenerId: batch.selectedOriginalOpenerId,
      cardId: currentItem.cardPrintingId!,
      foil: foilStatus !== FoilStatus.NONFOIL,
      foilStatus,
      condition,
      language,
      locationId,
      locationSection,
      quantity: { gt: 0 },
    };
    const createData = {
      currentOwnerId: batch.selectedPlayerId,
      originalOpenerId: batch.selectedOriginalOpenerId,
      cardId: currentItem.cardPrintingId!,
      quantity,
      foil: foilStatus !== FoilStatus.NONFOIL,
      foilStatus,
      condition,
      acquiredFromPullId: null,
      roundId: null,
      notes: parsedRow.notes || null,
      sourceType: InventorySourceType.CSV_PULL_IMPORT,
      language,
      locationId,
      locationSection,
    };
    const receipt = await writeInventoryReceipt(tx, {
      lot: createData,
      merge:
        duplicateBehavior === "separate"
          ? null
          : {
              where: matchingWhere,
              update: {
                notes: parsedRow.notes || undefined,
                sourceType: InventorySourceType.CSV_PULL_IMPORT,
              },
            },
      audit: {
        action: inventoryAuditAction.importCommitted,
        actingUserId: input.actingUserId,
        metadata: {
          importBatchId: batch.id,
          importBatchItemId: currentItem.id,
          quantityImported: quantity,
          duplicateBehavior,
        },
        reason: `CSV import ${batch.filename}, row ${currentItem.rowNumber}`,
      },
    });
    const {
      inventory,
      previous: existingInventory,
      beforeQuantity,
    } = receipt;
    await tx.importBatchItem.update({
      where: { id: currentItem.id },
      data: {
        status: "imported",
        inventoryItemId: inventory.id,
        pullId: null,
        quantityImported: quantity,
        duplicateBehaviorUsed: duplicateBehavior,
        createdNewInventoryItem: !existingInventory,
        updatedExistingInventoryItem: Boolean(existingInventory),
        beforeQuantity,
        afterQuantity: inventory.quantity,
        message: unavailable
          ? `Committed ${quantity} to ${defaultLocation.name}. CSV location "${unavailable}" was unavailable. Used the confirmed fallback.`
          : `Committed ${quantity} card${quantity === 1 ? "" : "s"} to inventory.`,
      },
    });
    committedRows++;
    if (unavailable) fallbackRows++;
  }
  const {summary: remainingSummary} = await readImportReviewStats(tx, batch.id);
  await tx.importBatch.update({
    where: { id: batch.id },
    data: {
      status:
        remainingSummary.readyToCommit > 0
          ? "PARTIALLY_IMPORTED"
          : remainingSummary.failed > 0
            ? "IMPORTED_WITH_ERRORS"
            : remainingSummary.needsReview + remainingSummary.unresolved > 0
              ? "IMPORTED_WITH_REVIEW"
              : "IMPORTED",
      skippedRows: remainingSummary.skipped,
      matchedRows: remainingSummary.committed,
      warningRows: remainingSummary.warnings,
      errorRows:
        remainingSummary.failed +
        remainingSummary.needsReview +
        remainingSummary.unresolved,
    },
  });
  return { committedRows, fallbackRows };
}
