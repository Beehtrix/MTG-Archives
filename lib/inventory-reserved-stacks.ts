import { type Prisma, TradeStatus } from "@prisma/client";

export const activeInventoryTradeStatuses = [
  TradeStatus.PROPOSED, TradeStatus.ACCEPTED_PENDING_EXCHANGE, TradeStatus.PARTIALLY_COMMITTED,
];

// Check both line-based trades and the original offered/requested references.
// A protected stack keeps its identity and all its copies during a bulk action.
export async function reservedInventoryStackIds(tx: Prisma.TransactionClient, ids: string[]) {
  const result = new Set<string>();
  const activeTrade = { status: { in: activeInventoryTradeStatuses } };
  for (let offset = 0; offset < ids.length; offset += 500) {
    const rows = await tx.inventoryItem.findMany({
      where: {
        id: { in: ids.slice(offset, offset + 500) },
        OR: [
          { offeredTrades: { some: activeTrade } },
          { requestedTrades: { some: activeTrade } },
          { tradeLines: { some: { trade: activeTrade } } },
        ],
      },
      select: { id: true },
    });
    for (const row of rows) result.add(row.id);
  }
  return result;
}
