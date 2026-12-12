import { Prisma, TradeStatus } from "@prisma/client";
import {
  lockInventoryDeckSources,
  assertInventoryDeckWritable,
} from "./deck-write-fence";

import { prepareDeletedLotUndo } from "./inventory-delete-undo";

const activeTradeStatuses: TradeStatus[] = [
  TradeStatus.PROPOSED,
  TradeStatus.ACCEPTED_PENDING_EXCHANGE,
  TradeStatus.PARTIALLY_COMMITTED,
];

async function assertNotReserved(
  tx: Prisma.TransactionClient,
  inventoryItemId: string,
) {
  const activeTrade = await tx.trade.findFirst({
    where: {
      status: { in: activeTradeStatuses },
      OR: [
        { offeredInventoryItemId: inventoryItemId },
        { requestedInventoryItemId: inventoryItemId },
        { lines: { some: { inventoryItemId } } },
      ],
    },
    select: { id: true, status: true },
  });
  if (activeTrade)
    throw new Error(
      "This inventory item is reserved in an active trade and cannot be deleted.",
    );
}

export async function deleteInventoryStack(
  tx: Prisma.TransactionClient,
  actor: { id: string; playerId: string | null },
  actionIsAdmin: boolean,
  inventoryItemId: string,
  reason: string,
  options: { offerUndo?: boolean } = {},
) {
  if (!reason.trim()) throw new Error("A delete reason is required.");
  const lockedDeckIds = await lockInventoryDeckSources(tx, [inventoryItemId]);
  await tx.$queryRaw`SELECT "id" FROM "InventoryItem" WHERE "id" = ${inventoryItemId} FOR UPDATE`;
  await assertNotReserved(tx, inventoryItemId);
  const item = await tx.inventoryItem.findUnique({
    where: { id: inventoryItemId },
    include: { card: true, currentOwner: true },
  });
  if (!item) throw new Error("Inventory item not found.");
  await assertInventoryDeckWritable(tx, item.locationId, lockedDeckIds);
  if (!actionIsAdmin) {
    if (!actor.playerId)
      throw new Error("Your account is not linked to an inventory owner.");
    if (item.currentOwnerId !== actor.playerId)
      throw new Error("You can only delete inventory you own.");
  }
  const beforeJson = { ...item } as any;
  await tx.inventoryAuditLog.create({
    data: {
      inventoryItemId: item.id,
      changedByUserId: actor.id,
      changeType: actionIsAdmin
        ? "admin_delete_inventory"
        : "user_delete_inventory",
      reason,
      beforeJson,
      afterJson: { ...beforeJson, deleted: true },
    },
  });
  const { card, currentOwner: _owner, ...lot } = item;
  const saveUndo = options.offerUndo ? await prepareDeletedLotUndo(tx, actor.id, lot, card.name) : undefined;
  await tx.inventoryItem.delete({ where: { id: item.id } });
  await saveUndo?.();
}
