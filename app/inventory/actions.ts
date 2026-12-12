"use server";

import { getAccessScope, requireLogin } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { Prisma, TradeStatus } from "@prisma/client";
import { revalidatePath } from "next/cache";
import { deleteInventoryStack } from "@/lib/inventory-delete";
import { lockInventoryDeckSources, activeDeckTradeStatuses } from "@/lib/deck-write-fence";

const activeTradeStatuses: TradeStatus[] = [
  TradeStatus.PROPOSED,
  TradeStatus.ACCEPTED_PENDING_EXCHANGE,
  TradeStatus.PARTIALLY_COMMITTED,
];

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
  const candidates = await prisma.inventoryItem.findMany({
    where: { quantity: { lte: 0 } }, select: { id: true },
  });
  const candidateIds = candidates.map(item => item.id).sort();
  await prisma.$transaction(async (tx) => {
    if (!candidateIds.length) return;
    const lockedDeckIds = await lockInventoryDeckSources(tx, candidateIds);
    for (let offset = 0; offset < candidateIds.length; offset += 500) {
      const ids = candidateIds.slice(offset, offset + 500);
      await tx.$queryRaw`SELECT "id" FROM "InventoryItem"
        WHERE "id" IN (${Prisma.join(ids)}) ORDER BY "id" FOR UPDATE`;
    }
    const activeTrades = await tx.trade.findMany({
      where: { status: { in: activeTradeStatuses } },
      select: {
        offeredInventoryItemId: true,
        requestedInventoryItemId: true,
        lines: { select: { inventoryItemId: true } },
      },
    });
    const reserved = new Set(
      activeTrades
        .flatMap((trade) => [
          trade.offeredInventoryItemId,
          trade.requestedInventoryItemId,
          ...trade.lines.map((line) => line.inventoryItemId),
        ])
        .filter((id): id is string => Boolean(id)),
    );
    const reservedDecks = await tx.tradeDeckBundle.findMany({ where: {
      deckId: { in: [...lockedDeckIds] }, trade: { status: { in: activeDeckTradeStatuses } },
    }, select: { deckId: true } });
    const reservedDeckIds = new Set(reservedDecks.map(bundle => bundle.deckId));
    const writableDeckIds = [...lockedDeckIds].filter(id => !reservedDeckIds.has(id));
    const zeroItems = await tx.inventoryItem.findMany({
      where: { quantity: { lte: 0 }, id: { in: candidateIds, notIn: [...reserved] }, OR: [
        { locationId: null }, { location: { deckId: null } }, { location: { deckId: { in: writableDeckIds } } },
      ] },
      include: {
        card: true,
        currentOwner: true,
      },
    });
    for (const item of zeroItems) {
      const beforeJson = { ...item } as any;
      await tx.inventoryAuditLog.create({
        data: {
          inventoryItemId: item.id,
          changedByUserId: admin.id,
          changeType: "admin_cleanup_zero_quantity",
          reason,
          beforeJson,
          afterJson: { ...beforeJson, deleted: true },
        },
      });
      await tx.inventoryItem.delete({ where: { id: item.id } });
    }
  });
  revalidatePath("/inventory");
}
