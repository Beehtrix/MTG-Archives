import { normalizeInventoryLanguage } from "./inventory-language";
import { Prisma, PrismaClient } from "@prisma/client";
import { bulkReservations } from "./bulk-cleanup-service";
import { importTransaction } from "./import-commit";
import { recordInventoryAudit } from "./inventory-audit";

/** Called only by the admin-only undo action. Keep zero rows to retain lineage. */
export async function undoInventoryImport(
  db: PrismaClient,
  batchId: string,
  actingUserId: string,
) {
  return importTransaction(db, async (tx) => {
    // Serialize undos of the same batch. Lock its receipts before reading them.
    await tx.$queryRaw`SELECT id FROM "ImportBatch" WHERE id = ${batchId} FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM "ImportBatchItem" WHERE "importBatchId" = ${batchId}
      AND status = 'imported' ORDER BY id FOR UPDATE`;
    const batch = await tx.importBatch.findUnique({
      where: { id: batchId },
      include: { items: { orderBy: { rowNumber: "desc" } } },
    });
    if (!batch) throw new Error("Import batch not found.");
    // Trade proposals lock these same lots in ID order. Read their holds in a
    // fresh statement snapshot after the locks are ours, including proposals
    // that committed while we waited. Keep the locks through the undo writes.
    const lots = await tx.$queryRaw<{id: string}[]>`SELECT lot.id FROM "InventoryItem" lot
      WHERE EXISTS (SELECT 1 FROM "ImportBatchItem" i WHERE i."importBatchId" = ${batchId}
        AND i.status = 'imported' AND i."inventoryItemId" = lot.id)
      ORDER BY lot.id FOR UPDATE OF lot`;
    const reserved = await bulkReservations(tx, lots.map(lot => lot.id));
    // Rows can be resolved and committed in separate passes. Undo newest
    // receipts first, with reverse CSV order within a single commit.
    const receipts = await tx.inventoryAuditLog.findMany({
      where: {
        changeType: "import_committed",
        inventoryItemId: {
          in: batch.items.flatMap((item) =>
            item.inventoryItemId ? [item.inventoryItemId] : [],
          ),
        },
      },
      select: { afterJson: true, createdAt: true },
    });
    const committedAt = new Map(
      receipts.map((receipt) => [
        (receipt.afterJson as Prisma.JsonObject)?.importBatchItemId,
        receipt.createdAt.getTime(),
      ]),
    );
    batch.items.sort(
      (a, b) =>
        (committedAt.get(b.id) ?? 0) - (committedAt.get(a.id) ?? 0) ||
        b.rowNumber - a.rowNumber,
    );
    let blocked = 0;
    for (const item of batch.items) {
      if (item.status === "cannot_undo") {
        blocked++;
        continue;
      }
      if (item.status !== "imported") continue;
      const inventory = item.inventoryItemId
        ? await tx.inventoryItem.findUnique({
            where: { id: item.inventoryItemId },
            include: { auditLogs: true },
          })
        : null;
      const ownReceipt = inventory?.auditLogs.find(
        (log) =>
          log.changeType === "import_committed" &&
          (log.afterJson as Prisma.JsonObject)?.importBatchItemId === item.id,
      );
      // Older audits on an existing stack are fine. Any later unrelated change
      // (even one that restores the same quantity) requires manual review.
      const changed = inventory?.auditLogs.some((log) => {
        const metadata = log.afterJson as Prisma.JsonObject;
        if (
          ["import_committed", "import_undo"].includes(log.changeType) &&
          metadata?.importBatchId === batchId
        )
          return false;
        return !ownReceipt || log.createdAt >= ownReceipt.createdAt;
      });
      const receiptAfter = ownReceipt?.afterJson as
        Prisma.JsonObject | undefined;
      const receiptLanguage = receiptAfter?.language;
      const canonicalReceiptLanguage =
        typeof receiptLanguage === "string"
          ? normalizeInventoryLanguage(receiptLanguage)
          : receiptLanguage;
      const attributesChanged =
        inventory &&
        receiptAfter &&
        (normalizeInventoryLanguage(inventory.language) !== canonicalReceiptLanguage ||
          ([
            "currentOwnerId",
            "originalOpenerId",
            "cardId",
            "foil",
            "foilStatus",
            "condition",
            "locationId",
            "locationSection",
            "acquiredFromPullId",
            "roundId",
            "notes",
            "sourceType",
          ] as const).some((key) => inventory[key] !== receiptAfter[key]));
      const held = item.inventoryItemId ? reserved.get(item.inventoryItemId) ?? 0 : 0;
      const wouldConsumeHold = item.beforeQuantity != null && item.beforeQuantity < held;
      if (
        wouldConsumeHold ||
        !inventory ||
        item.pullId ||
        !item.quantityImported ||
        item.beforeQuantity == null ||
        item.afterQuantity == null ||
        inventory.quantity !== item.afterQuantity ||
        changed ||
        attributesChanged ||
        inventory.currentOwnerId !== batch.selectedPlayerId
      ) {
        blocked++;
        await tx.importBatchItem.update({
          where: { id: item.id },
          data: {
            status: "cannot_undo",
            message: wouldConsumeHold
              ? `Cannot undo this row: active trades hold ${held} ${held === 1 ? "copy" : "copies"} and undo would leave ${item.beforeQuantity}.`
              : "Cannot undo safely: inventory changed, is missing, or requires legacy source review. No inventory effects were reversed for this row.",
          },
        });
        continue;
      }
      const before = ownReceipt?.beforeJson as Prisma.JsonObject | undefined;
      const { auditLogs: _logs, ...snapshot } = inventory;
      const updated = await tx.inventoryItem.update({
        where: { id: inventory.id },
        data: {
          quantity: item.beforeQuantity,
          ...(before && !item.createdNewInventoryItem
            ? {
                notes: typeof before.notes === "string" ? before.notes : null,
                sourceType: before.sourceType as typeof inventory.sourceType,
              }
            : {}),
        },
      });
      await recordInventoryAudit({
        tx,
        action: "import_undo",
        actingUserId,
        inventoryItemId: inventory.id,
        before: JSON.parse(JSON.stringify(snapshot)),
        after: JSON.parse(JSON.stringify(updated)),
        metadata: { importBatchId: batchId, importBatchItemId: item.id },
        reason: `Undo CSV import ${batch.filename}, row ${item.rowNumber}`,
      });
      await tx.importBatchItem.update({
        where: { id: item.id },
        data: {
          status: "undone",
          message:
            "Import quantity reversed; inventory and audit history retained.",
        },
      });
    }
    await tx.importBatch.update({
      where: { id: batchId },
      data: { status: blocked ? "PARTIALLY_UNDONE" : "UNDONE" },
    });
    return { blocked };
  }, Prisma.TransactionIsolationLevel.ReadCommitted);
}
