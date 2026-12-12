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
  getImportReviewSummary,
  isImportItemReadyToCommit,
} from "./import-review";
import {
  ensureDefaultLocation,
  normalizeLocationName,
  normalizeLocationSection,
} from "./inventory-locations";
import { normalizeInventoryCondition } from "./inventory-condition";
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

/** Commit all currently ready rows atomically; review/unresolved rows remain untouched. */
export async function commitImportBatch(
  db: PrismaClient,
  input: CommitImportInput,
) {
  return importTransaction(db, async (tx) => {
    const batch = await tx.importBatch.findUnique({
      where: { id: input.batchId },
      include: { items: { orderBy: { rowNumber: "asc" } } },
    });
    if (!batch) throw new Error("Import batch not found.");
    if (!input.isAdmin && batch.selectedPlayerId !== input.playerId)
      throw new Error("Not authorized for this import batch.");
    const duplicateBehavior = batch.importType.split(":")[1] || "add";
    if (duplicateBehavior === "preview")
      throw new Error(
        "This batch was created as preview only. Upload again with an import duplicate behavior to commit it.",
      );
    const readyItems = batch.items.filter(isImportItemReadyToCommit);
    if (!readyItems.length) {
      if (batch.items.some((item) => item.status === "imported"))
        return { committedRows: 0, fallbackRows: 0 };
      throw new Error("No resolved cards are ready to commit.");
    }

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
    if (review.confirmation && review.confirmation !== input.fallbackConfirmation)
      throw new ImportLocationReviewRequired("Review the unavailable CSV locations before committing.");
    const byName = new Map(namedLocations.map(location => [location.normalizedName, location]));
    let committedRows = 0;
    let fallbackRows = 0;
    for (const item of readyItems) {
      const currentItem = await tx.importBatchItem.findUnique({
        where: { id: item.id },
      });
      if (!currentItem || !isImportItemReadyToCommit(currentItem)) continue;
      const card = await tx.card.findUnique({
        where: { id: currentItem.cardPrintingId! },
      });
      if (!card) {
        await tx.importBatchItem.update({
          where: { id: currentItem.id },
          data: {
            status: "error",
            message: "Selected card printing no longer exists.",
          },
        });
        continue;
      }
      const parsedRow = currentItem.parsedRowJson as ParsedRow;
      const quantity = Number(parsedRow.quantity);
      if (!Number.isInteger(quantity) || quantity <= 0) {
        await tx.importBatchItem.update({
          where: { id: currentItem.id },
          data: {
            status: "error",
            message: "Quantity must be a positive integer.",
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
      const unavailable = review.missing.get(item.id);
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
    const remainingItems = await tx.importBatchItem.findMany({
      where: { importBatchId: batch.id },
    });
    const remainingSummary = getImportReviewSummary(remainingItems);
    await tx.importBatch.update({
      where: { id: batch.id },
      data: {
        status:
          remainingSummary.failed > 0
            ? "IMPORTED_WITH_ERRORS"
            : remainingSummary.readyToCommit > 0
              ? "PARTIALLY_IMPORTED"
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
  });
}
