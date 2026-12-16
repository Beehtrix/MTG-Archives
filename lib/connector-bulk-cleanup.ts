import { HandoffError } from "./card-handoffs";
import { rejectedStockWrite, stockRejectionMessage } from "./stock-write-rejection";
import { z } from "zod";
import { Prisma } from "@prisma/client";
import { bulkBoxName, bulkActionInput } from "./bulk-cleanup-policy";
import { performBulkActionInTransaction, previewBulkDestination, rejectBulkActionInTransaction } from "./bulk-cleanup-actions";
import { bulkOwner, bulkSettings, bulkStock } from "./bulk-cleanup-service";
import { handoffHash, handoffInput } from "./card-handoff-policy";
import { MemberInputError } from "./connector-input-error";
import { bulkScopeInput } from "./pull-scope";

const id = z.string().min(1).max(200);
const action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("REMOVE") }).strict(),
  z.object({
    action: z.literal("MOVE"), destinationId: id.optional(), boxName: bulkBoxName.optional(),
    destinationSection: z.string().max(120).optional(),
  }).strict(),
  z.object({ action: z.literal("GIVE"), kind: handoffInput.shape.kind, recipient: handoffInput.shape.recipient }).strict(),
]);
export const bulkCleanupChange = z.object({
  kind: z.literal("record_bulk_cleanup"), operation: action, scope: bulkScopeInput.optional(),
  selected: z.array(z.object({ id, quantity: z.number().int().min(1).max(2147483647) }).strict()).min(1).max(500),
}).strict();

export async function describeBulkCleanup(tx: Prisma.TransactionClient, userId: string, change: z.infer<typeof bulkCleanupChange>) {
  const owner = await bulkOwner(tx, userId), settings = bulkSettings(owner);
  if (!settings.enabled) throw new MemberInputError("Enable personal Bulk Cleanup first.");
  const ids = change.selected.map(row => row.id);
  if (new Set(ids).size !== ids.length) throw new MemberInputError("Select each stack once.");
  const globalPlan = change.scope?.strategy === "FEWER_SECTIONS" || change.scope?.held?.length;
  const cardIds = globalPlan ? undefined : (await tx.inventoryItem.findMany({
    where: { currentOwnerId: owner.playerId, id: { in: ids } }, select: { cardId: true },
  })).map(row => row.cardId);
  const plan = await bulkStock(tx, owner, cardIds, change.scope);
  const byId = new Map(plan.items.map(row => [row.id, row]));
  const rows = change.selected.map(({ id, quantity }) => {
    const row = byId.get(id);
    if (!row || quantity > row.quantity) throw new MemberInputError("The selected copies are no longer available in your Bulk Cleanup plan.");
    return {
      id, quantity, name: row.name, setCode: row.setCode, collectorNumber: row.collectorNumber,
      finish: row.finish, language: row.language, condition: row.condition, location: row.location, section: row.section,
      stamp: row.stamp, group: row.group, groupStamp: row.groupStamp,
    };
  });
  const quantity = rows.reduce((sum, row) => sum + row.quantity, 0);
  const operation = change.operation;
  let destination;
  if (operation.action === "MOVE") {
    if (Boolean(operation.destinationId) === Boolean(operation.boxName)) throw new MemberInputError("Choose one existing bulk destination or one box name.");
    destination = await previewBulkDestination(tx, owner.playerId, operation, quantity);
  } else if (operation.action === "GIVE" && operation.recipient.type === "ARCHIVE") {
    const person = await tx.player.findFirst({
      where: { id: operation.recipient.playerId, active: true, users: { some: { isActive: true } } },
      select: { id: true, displayName: true },
    });
    if (!person || person.id === owner.playerId) throw new MemberInputError("Choose another active Archive recipient.");
    destination = person;
  }
  return { action: change.kind, operation, destination, quantity, rows, policyStamp: settings.stamp };
}

export async function confirmBulkCleanup(
  tx: Prisma.TransactionClient, userId: string, change: z.infer<typeof bulkCleanupChange>, requestId: string, digest: string,
) {
  // The grant check, reviewed state, stock changes and receipt share one transaction.
  // Roll back *all* writes made by the site action before recording a business rejection.
  await tx.$executeRaw`SAVEPOINT connector_bulk_cleanup`;
  try {
    const summary = await describeBulkCleanup(tx, userId, change);
    if (handoffHash(summary) !== digest) throw new MemberInputError("The selection changed. Request a new cleanup preview.");
    const input = bulkActionInput.parse({
      ...change.operation, requestId, scope: change.scope, policyStamp: summary.policyStamp,
      selected: summary.rows.map(({ id, quantity, group, stamp, groupStamp }) => ({ id, quantity, group, stamp, groupStamp })),
    });
    const result = await performBulkActionInTransaction(tx, userId, input, digest);
    await tx.$executeRaw`RELEASE SAVEPOINT connector_bulk_cleanup`;
    return result;
  } catch (error) {
    // Let the caller retry serialization conflicts with the same signed confirmation.
    if (error instanceof Prisma.PrismaClientKnownRequestError &&
        (error.code === "P2034" || ["40001", "40P01"].includes(String(error.meta?.code)))) throw error;
    if (error instanceof HandoffError && (error.status === 401 || error.status === 403)) throw new MemberInputError(error.message);
    const message = error instanceof MemberInputError || error instanceof HandoffError
      ? error.message : rejectedStockWrite(error) ? stockRejectionMessage : null;
    if (!message) throw error;
    await tx.$executeRaw`ROLLBACK TO SAVEPOINT connector_bulk_cleanup`;
    await tx.$executeRaw`RELEASE SAVEPOINT connector_bulk_cleanup`;
    return rejectBulkActionInTransaction(tx, userId, { action: change.operation.action, requestId }, digest, message);
  }
}
