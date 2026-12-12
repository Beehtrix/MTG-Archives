import { LocationValidationError } from "./location-validation";
import { storageSectionKey } from "./storage-layout";
import { rememberStorageMove } from "./storage-move-undo";
import { Prisma, PrismaClient } from "@prisma/client";
import { activeInventoryTradeStatuses, reservedInventoryStackIds } from "./inventory-reserved-stacks";
import { readScannerCapacity } from "./scanner-capacity";
import { normalizeLocationSection } from "./inventory-locations";
import { buildReservedInventoryQuantities } from "./trade-lines";

export type ExpectedStorageStack = {
  id: string;
  quantity: number;
  locationId: string | null;
  locationSection: string | null;
};
export function planStorageMove<T extends ExpectedStorageStack>(
  rows: T[],
  destinationId: string,
  section: string | null,
  limit?: number,
  selectedQuantities?: Record<string, number>,
) {
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1))
    throw new LocationValidationError("Maximum copies must be a positive whole number.");
  let remaining = limit ?? Infinity;
  return rows.flatMap((row) => {
    const requested = selectedQuantities ? selectedQuantities[row.id] : row.quantity;
    if (!Number.isSafeInteger(requested) || requested < 0 || requested > row.quantity)
      throw new LocationValidationError("Selected copy amounts changed or are invalid. Refresh and select again.");
    if (
      row.locationId === destinationId &&
      storageSectionKey(row.locationSection) === storageSectionKey(section)
    )
      return [];
    if (requested === 0) return [];
    const quantity = Math.min(remaining, requested);
    remaining -= quantity;
    return quantity > 0 ? [{ row, quantity }] : [];
  });
}

// Preserve row IDs on whole-stack moves. Do not merge away provenance, audit
// references, import links, or active trade reservations when reorganizing storage.
type StorageMoveInput = {
    actorUserId: string;
    destinationLocationId: string;
    destinationLocationSection?: string | null;
    itemIds?: string[];
    where?: Prisma.InventoryItemWhereInput;
    allowedOwnerId?: string;
    sourceLocationId?: string;
    skipProtectedStacks?: boolean;
    countOtherOwners?: boolean;
    quantityLimit?: number;
    fillRemaining?: boolean;
    selectedQuantities?: Record<string, number>;
    selectedGroups?: Array<{ itemIds: string[]; quantity: number }>;
    expectedStacks?: ExpectedStorageStack[];
    reason?: string;
    offerUndo?: boolean;
  };

export async function moveInventoryStorageBatch(
  prisma: PrismaClient,
  input: StorageMoveInput,
) {
  try {
    return await prisma.$transaction(
      tx => moveInventoryStorageInTransaction(tx, input),
      {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        timeout: 30_000,
        maxWait: 10_000,
      },
    );
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2034"
    )
      throw new LocationValidationError(
        "Inventory changed during this move. Nothing was moved; refresh and try again.",
      );
    throw error;
  }
}

export async function moveInventoryStorageInTransaction(tx: Prisma.TransactionClient, input: StorageMoveInput) {
  if (!input.itemIds?.length && !input.where)
    throw new LocationValidationError("Select inventory to move first.");
  const section = normalizeLocationSection(input.destinationLocationSection);
  const destination = await tx.inventoryLocation.findUnique({
    where: { id: input.destinationLocationId },
  });
  if (!destination || !destination.active)
    throw new LocationValidationError("Destination location is missing or inactive.");
  if (destination.kind !== "NORMAL" || destination.systemManaged)
    throw new LocationValidationError("Use the deck workflow for committed inventory.");
  if (
    input.allowedOwnerId &&
    destination.ownerPlayerId !== input.allowedOwnerId
  )
    throw new LocationValidationError("Destination does not belong to your inventory.");
  if (input.fillRemaining) {
    const capacity = await readScannerCapacity(tx, {
      locationId: destination.id, ownerPlayerId: destination.ownerPlayerId, section,
    });
    if (capacity.remaining === null || !input.quantityLimit || input.quantityLimit > capacity.remaining)
      throw new LocationValidationError("Available space has changed. Refresh the destination and choose Fill remaining space again.");
  }
  const ids = input.itemIds?.length
    ? [...new Set(input.itemIds)]
    : undefined;
  const rows = await tx.inventoryItem.findMany({
    where: {
      AND: [
        ids ? { id: { in: ids } } : (input.where ?? {}),
        {
          quantity: { gt: 0 },
          currentOwnerId: destination.ownerPlayerId,
        },
        ...(input.sourceLocationId
          ? [{ locationId: input.sourceLocationId }]
          : []),
      ],
    },
    include: {
      location: { select: { kind: true, systemManaged: true } },
    },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
  });
  if (ids && rows.length !== ids.length)
    throw new LocationValidationError(
      "Some selected inventory is unavailable or belongs to another owner. Refresh and select copies belonging to the destination owner.",
    );
  const skippedOwnerCopies = input.countOtherOwners && !ids && input.where
    ? (await tx.inventoryItem.aggregate({
        where: { AND: [
          input.where,
          { quantity: { gt: 0 }, currentOwnerId: { not: destination.ownerPlayerId } },
          ...(input.sourceLocationId ? [{ locationId: input.sourceLocationId }] : []),
        ] },
        _sum: { quantity: true },
      }))._sum.quantity ?? 0
    : 0;
  if (!rows.length && !skippedOwnerCopies) throw new LocationValidationError("No matching inventory was found.");
  if (input.selectedQuantities) {
    if (input.quantityLimit !== undefined || !ids ||
        Object.keys(input.selectedQuantities).length !== rows.length ||
        rows.some((row) => !Object.hasOwn(input.selectedQuantities!, row.id)))
      throw new LocationValidationError("Selected copy amounts do not match the selected inventory.");
  }
  if (input.selectedGroups && (input.selectedQuantities || input.quantityLimit !== undefined || !ids))
    throw new LocationValidationError("Selected copy amounts do not match the selected inventory.");
  const expected = new Map(
    (input.expectedStacks ?? []).map((row) => [row.id, row]),
  );
  const protectedIds = input.skipProtectedStacks
    ? await reservedInventoryStackIds(tx, rows.map(row => row.id))
    : new Set<string>();
  for (const row of rows) {
    if (row.location?.kind === "DECK" || row.location?.systemManaged) {
      if (!input.skipProtectedStacks) throw new LocationValidationError("Use the deck return workflow for committed inventory.");
      protectedIds.add(row.id);
    }
    const before = expected.get(row.id);
    if (
      expected.size &&
      (!before ||
        before.quantity !== row.quantity ||
        before.locationId !== row.locationId ||
        normalizeLocationSection(before.locationSection) !==
          normalizeLocationSection(row.locationSection))
    ) {
      throw new LocationValidationError(
        "Selected inventory changed since it was loaded. Refresh and select again.",
      );
    }
  }
  const movableRows = rows.filter(row => !protectedIds.has(row.id));
  let selectedQuantities = input.selectedQuantities;
  if (input.selectedGroups) {
    const rowsById = new Map(rows.map((row) => [row.id, row]));
    const assigned = new Set<string>();
    selectedQuantities = {};
    for (const group of input.selectedGroups) {
      if (!Array.isArray(group.itemIds) || !group.itemIds.length ||
          !Number.isSafeInteger(group.quantity) || group.quantity < 1)
        throw new LocationValidationError("Selected copy amounts are invalid. Refresh and select again.");
      const groupIds = new Set(group.itemIds);
      if (groupIds.size !== group.itemIds.length ||
          group.itemIds.some((id) => !rowsById.has(id) || assigned.has(id)))
        throw new LocationValidationError("Selected copy amounts do not match the selected inventory.");
      group.itemIds.forEach((id) => assigned.add(id));
      const groupRows = rows.filter((row) => groupIds.has(row.id));
      const groupTotal = groupRows.reduce((sum, row) => sum + row.quantity, 0);
      if (group.quantity > groupTotal)
        throw new LocationValidationError("Selected copy amount exceeds the available stack.");
      let remaining = group.quantity;
      for (const row of groupRows) {
        if (protectedIds.has(row.id)) continue;
        const atDestination = row.locationId === destination.id &&
          storageSectionKey(row.locationSection) === storageSectionKey(section);
        selectedQuantities[row.id] = atDestination ? 0 :
          Math.min(remaining, row.quantity);
        if (!atDestination) remaining -= selectedQuantities[row.id];
      }
    }
    if (assigned.size !== rows.length)
      throw new LocationValidationError("Selected copy amounts do not match the selected inventory.");
  }
  const plan = planStorageMove(
    movableRows,
    destination.id,
    section,
    input.quantityLimit,
    selectedQuantities,
  );
  const partials = plan.filter((entry) => entry.quantity < entry.row.quantity);
  if (partials.length && !input.skipProtectedStacks) {
    const partialIds = partials.map(({ row }) => row.id);
    const [lines, legacy] = await Promise.all([
      tx.tradeLine.findMany({
        where: {
          inventoryItemId: { in: partialIds },
          trade: { status: { in: activeInventoryTradeStatuses } },
        },
        select: { inventoryItemId: true, quantity: true },
      }),
      tx.trade.findMany({
        where: {
          status: { in: activeInventoryTradeStatuses },
          lines: { none: {} },
          OR: [
            { offeredInventoryItemId: { in: partialIds } },
            { requestedInventoryItemId: { in: partialIds } },
          ],
        },
        select: {
          offeredInventoryItemId: true,
          requestedInventoryItemId: true,
        },
      }),
    ]);
    const reservedById = buildReservedInventoryQuantities(lines, legacy);
    for (const partial of partials) {
      const reserved = reservedById.get(partial.row.id) ?? 0;
      if (partial.row.quantity - partial.quantity < reserved)
        throw new LocationValidationError(
          "This partial move would split reserved trade copies. Move the whole stack or choose fewer copies.",
        );
    }
  }
  const wholeIds = plan
    .filter((entry) => entry.quantity === entry.row.quantity)
    .map((entry) => entry.row.id);
  for (let offset = 0; offset < wholeIds.length; offset += 500) {
    await tx.inventoryItem.updateMany({
      where: { id: { in: wholeIds.slice(offset, offset + 500) } },
      data: { locationId: destination.id, locationSection: section },
    });
  }
  const partialDestinationIds = new Map<string, string>();
  for (const partial of partials) {
    const { id, createdAt, updatedAt, location, ...data } = partial.row;
    await tx.inventoryItem.update({
      where: { id },
      data: { quantity: { decrement: partial.quantity } },
    });
    const created = await tx.inventoryItem.create({
      data: {
        ...data,
        quantity: partial.quantity,
        locationId: destination.id,
        locationSection: section,
      },
    });
    partialDestinationIds.set(id, created.id);
  }
  const audits: Prisma.InventoryAuditLogCreateManyInput[] = plan.map(
    ({ row, quantity }) => ({
      inventoryItemId: row.id,
      changedByUserId: input.actorUserId,
      changeType: "storage_batch_move",
      beforeJson: {
        ...row,
        location: undefined,
      } as unknown as Prisma.InputJsonObject,
      afterJson: {
        sourceInventoryItemId: row.id,
        destinationInventoryItemId:
          quantity === row.quantity ? row.id : partialDestinationIds.get(row.id)!,
        locationId: destination.id,
        locationSection: section,
        quantityMoved: quantity,
        sourceRemaining:
          quantity === row.quantity ? 0 : row.quantity - quantity,
      },
      reason: input.reason || "Organize physical storage.",
    }),
  );
  const auditsBySource = new Map(audits.map(audit => [audit.inventoryItemId, audit]));
  for (const [sourceId, destinationId] of partialDestinationIds)
    audits.push({
      ...auditsBySource.get(sourceId)!,
      inventoryItemId: destinationId,
      changeType: "storage_batch_move_received",
    });
  for (let offset = 0; offset < audits.length; offset += 500)
    await tx.inventoryAuditLog.createMany({
      data: audits.slice(offset, offset + 500),
    });
  if (input.offerUndo && plan.length)
    await rememberStorageMove(tx, input.actorUserId, destination, plan, partialDestinationIds);
  return {
    ...(input.countOtherOwners ? { skippedOwnerCopies } : {}),
    movedEntries: plan.length,
    movedCards: plan.reduce((sum, entry) => sum + entry.quantity, 0),
    skippedEntries: rows.length - plan.length,
    protectedEntries: protectedIds.size,
    destinationLocationName: destination.name,
  };
}
