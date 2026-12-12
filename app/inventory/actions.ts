"use server";

import { getAccessScope, requireLogin } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { Prisma } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { deleteInventoryStack } from "@/lib/inventory-delete";
import { lockInventoryDeckSources, activeDeckTradeStatuses } from "@/lib/deck-write-fence";

export async function deleteInventoryItem(fd: FormData) {
  const actionUser = await requireLogin();
  const actionScope = await getAccessScope(actionUser);
  const actionIsAdmin = actionScope?.mode === "admin";
  const inventoryItemId = String(fd.get("inventoryItemId") || "");
  const reason = String(
    fd.get("deleteReason") || fd.get("reason") || "",
  ).trim();
  if (!inventoryItemId) throw new Error("Missing inventory item id.");
  if (!reason) throw new Error("A delete reason is required.");
  await prisma.$transaction(async (tx) => {
    await deleteInventoryStack(tx, actionUser, actionIsAdmin, inventoryItemId, reason, { offerUndo: true });
  });
  revalidatePath("/inventory");
}

export async function cleanupZeroQuantityInventory(fd?: FormData) {
  const admin = await requireLogin();
  const adminScope = await getAccessScope(admin);
  if (adminScope?.mode !== "admin") throw new Error("Admin mode is required.");
  const reason = String(
    fd?.get("reason") || "Admin cleanup of zero-quantity inventory items.",
  );
  const last = await prisma.inventoryItem.findFirst({
    where: { quantity: { lte: 0 } }, orderBy: { id: "desc" }, select: { id: true },
  });
  if (!last) return 0;
  let cursor: string | undefined;
  let removed = 0;
  while (true) {
    const candidates: { id: string }[] = await prisma.inventoryItem.findMany({
      where: { quantity: { lte: 0 }, id: { gt: cursor, lte: last.id } },
      orderBy: { id: "asc" }, take: 250, select: { id: true },
    });
    if (!candidates.length) break;
    const ids = candidates.map(item => item.id);
    removed += await prisma.$transaction(async tx => {
      const lockedDeckIds = await lockInventoryDeckSources(tx, ids);
      await tx.$queryRaw`SELECT "id" FROM "InventoryItem"
        WHERE "id" IN (${Prisma.join(ids)}) ORDER BY "id" FOR UPDATE`;
      const reservedDecks = await tx.tradeDeckBundle.findMany({ where: {
        deckId: { in: [...lockedDeckIds] }, trade: { status: { in: activeDeckTradeStatuses } },
      }, select: { deckId: true } });
      for (const { deckId } of reservedDecks) {
        if (deckId !== null) lockedDeckIds.delete(deckId);
      }
      const activeTrade = { status: { in: activeDeckTradeStatuses } };
      const items = await tx.inventoryItem.findMany({
        where: {
          id: { in: ids }, quantity: { lte: 0 },
          offeredTrades: { none: activeTrade }, requestedTrades: { none: activeTrade },
          tradeLines: { none: { trade: activeTrade } },
          OR: [
            { locationId: null }, { location: { deckId: null } },
            { location: { deckId: { in: [...lockedDeckIds] } } },
          ],
        },
        include: { card: true, currentOwner: true },
      });
      if (!items.length) return 0;
      await tx.inventoryAuditLog.createMany({ data: items.map(item => {
        const beforeJson: Prisma.InputJsonObject = JSON.parse(JSON.stringify(item));
        return {
          inventoryItemId: item.id, changedByUserId: admin.id,
          changeType: "admin_cleanup_zero_quantity", reason, beforeJson,
          afterJson: { ...beforeJson, deleted: true },
        };
      }) });
      const deleted = await tx.inventoryItem.deleteMany({ where: { id: { in: items.map(item => item.id) }, quantity: { lte: 0 } } });
      if (deleted.count !== items.length) throw new Error("The inventory changed during cleanup.");
      return deleted.count;
    }, { timeout: 30_000 });
    cursor = ids[ids.length - 1];
  }
  revalidatePath("/inventory");
  return removed;
}
