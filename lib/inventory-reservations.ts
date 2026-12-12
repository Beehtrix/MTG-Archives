import type { Prisma } from "@prisma/client";
import { buildReservedInventoryQuantities } from "./trade-lines";

const statuses = [
  "PROPOSED",
  "ACCEPTED_PENDING_EXCHANGE",
  "PARTIALLY_COMMITTED",
] as const;
export async function bulkReservations(tx: Prisma.TransactionClient, ids: string[]) {
  if (!ids.length) return new Map<string, number>();
  if (ids.length > 2000) {
    const result = new Map<string, number>();
    for (let offset = 0; offset < ids.length; offset += 2000) {
      const slice = ids.slice(offset, offset + 2000),
        part = await bulkReservations(tx, slice);
      // A legacy trade can mention both sides in different chunks. Only take
      // this chunk's IDs; its other-side count must not overwrite modern holds
      // already accumulated for an earlier chunk.
      for (const id of slice) if (part.has(id)) result.set(id, part.get(id)!);
    }
    return result;
  }
  const [lines, legacy] = await Promise.all([
    tx.tradeLine.findMany({
      where: {
        inventoryItemId: { in: ids },
        trade: { status: { in: [...statuses] } },
      },
      select: { inventoryItemId: true, quantity: true },
    }),
    tx.trade.findMany({
      where: {
        status: { in: [...statuses] },
        lines: { none: {} },
        OR: [
          { offeredInventoryItemId: { in: ids } },
          { requestedInventoryItemId: { in: ids } },
        ],
      },
      select: { offeredInventoryItemId: true, requestedInventoryItemId: true },
    }),
  ]);
  return buildReservedInventoryQuantities(lines, legacy);
}
