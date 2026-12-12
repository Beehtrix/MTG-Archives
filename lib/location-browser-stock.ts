import type { PrismaClient } from "@prisma/client";
import { withLocationPaths } from "./inventory-locations";
import { readStorageLayout, remainingStorageSpace, storageSectionName } from "./storage-layout";
import { storageSections } from "./storage-sections";

export async function readLocationStock(
  prisma: PrismaClient,
  ownerId: string | null,
) {
  const locations = await prisma.inventoryLocation.findMany({
    where: ownerId === null ? {} : { ownerPlayerId: ownerId },
    include: {
      ownerPlayer: true,
      deck: true,
      _count: { select: { inventoryItems: true } },
    },
    orderBy: [
      { ownerPlayer: { displayName: "asc" } },
      { active: "desc" },
      { name: "asc" },
    ],
  });
  const quantities = locations.length
    ? await prisma.inventoryItem.groupBy({
        by: ["locationId", "locationSection"],
        where: {
          locationId: { in: locations.map((l) => l.id) },
          quantity: { gt: 0 },
        },
        _sum: { quantity: true },
        _count: true,
      })
    : [];
  const quantityByLocation: Record<
    string,
    { quantity: number; entries: number }
  > = {};
  const sectionsByLocation = new Map<
    string,
    Array<{ name: string; quantity: number }>
  >();
  for (const row of quantities) {
    const locationId = row.locationId ?? "";
    const current = quantityByLocation[locationId] ?? {
      quantity: 0,
      entries: 0,
    };
    current.quantity += row._sum.quantity ?? 0;
    current.entries += row._count;
    quantityByLocation[locationId] = current;
    const name = storageSectionName(row.locationSection);
    if (name) {
      const sections = sectionsByLocation.get(locationId) ?? [];
      sections.push({
        name,
        quantity: row._sum.quantity ?? 0,
      });
      sectionsByLocation.set(locationId, sections);
    }
  }
  for (const [id, rows] of sectionsByLocation) {
    sectionsByLocation.set(id, storageSections(null, rows));
  }
  const locationsWithPaths = withLocationPaths(locations).map((location) => {
    const layout = readStorageLayout(location.storageLayout, location.type);
    const quantity = quantityByLocation[location.id]?.quantity ?? 0;
    return {
      ...location,
      quantity,
      remainingSpace: remainingStorageSpace(
        layout,
        quantity,
        storageSections(
          location.type,
          sectionsByLocation.get(location.id) ?? [],
          location.storageLayout,
        ),
      ),
    };
  });
  return {
    locations,
    locationsWithPaths,
    quantityByLocation,
    sectionsByLocation,
  };
}
