import { storageSectionKey, storageSectionName } from "./storage-layout";
import type { StorageLocation } from "./storage-sections";

// Preserve Inventory counts. Pending cards and the remaining logical target
// occupy separate held space, including cards in the unsectioned parent.
export function scannerCapacityDestination(destination: StorageLocation,
  pending: readonly { section: string | null; quantity: number }[], total: number): StorageLocation {
  const holds = new Map<string, { name: string; quantity: number }>();
  for (const value of pending) {
    const key = storageSectionKey(value.section);
    const previous = holds.get(key);
    if (previous) previous.quantity += value.quantity;
    else holds.set(key, { name: storageSectionName(value.section), quantity: value.quantity });
  }
  const sections = destination.sections.map(section => {
    const key = storageSectionKey(section.name);
    const pendingQuantity = holds.get(key)?.quantity ?? 0;
    holds.delete(key);
    return { ...section, pendingQuantity };
  });
  for (const hold of holds.values()) {
    if (hold.name && hold.quantity > 0)
      sections.push({ name: hold.name, quantity: 0, capacity: null, pendingQuantity: hold.quantity });
  }
  return { ...destination, pendingQuantity: total, sections };
}
