import { readStorageLayout, storageSectionKey, storageSectionName } from "./storage-layout";

export const VAULT_SECTION_CAPACITY = 85;
export const VAULT_SECTIONS = Array.from({ length: 6 }, (_, i) => `Sect ${i}`);

export type StorageSection = {
  name: string;
  quantity: number;
  capacity: number | null;
  pendingQuantity?: number;
};
export type StorageLocation = {
  id: string;
  name: string;
  type?: string | null;
  ownerPlayerId?: string;
  capacity?: number | null;
  quantity?: number;
  pendingQuantity?: number;
  defaultSectionNames?: string[];
  sections: StorageSection[];
};

export function isVault(type?: string | null) {
  return type?.trim().toLowerCase() === "vault";
}

// Defaults are part of the Vault type, not placeholder inventory rows. Existing
// arbitrary names and unsectioned copies remain untouched.
export function storageSections(
  type: string | null | undefined,
  rows: { name: string; quantity: number }[],
  layoutValue?: unknown,
): StorageSection[] {
  const layout = readStorageLayout(layoutValue, type);
  const sections = new Map(layout.sections.map(section => [
    storageSectionKey(section.name), { ...section, quantity: 0 } as StorageSection,
  ]));
  for (const row of rows) {
    const key = storageSectionKey(row.name);
    const section = sections.get(key);
    if (section) section.quantity += row.quantity;
    else sections.set(key, { name: storageSectionName(row.name), quantity: row.quantity, capacity: null });
  }
  return [...sections.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

type Occupancy = { capacity?: number | null; quantity?: number; pendingQuantity?: number };

export function locationRoom(location: Occupancy) {
  return location.capacity == null ? null : location.capacity - (location.quantity ?? 0) - (location.pendingQuantity ?? 0);
}

export function remainingDestinationSpace(location: Occupancy, section?: Pick<StorageSection, "capacity" | "quantity" | "pendingQuantity">) {
  const parentRoom = locationRoom(location);
  const room = section ? sectionRoom(section, parentRoom) : parentRoom;
  return room === null ? null : Math.max(0, room);
}

export function sectionRoom<T extends Pick<StorageSection, "capacity" | "quantity" | "pendingQuantity">>(section: T, parentRoom?: number | null) {
  const own = section.capacity === null ? null : section.capacity - section.quantity - (section.pendingQuantity ?? 0);
  return own === null ? parentRoom ?? null : parentRoom == null ? own : Math.min(own, parentRoom);
}

export function spaceLabel(section: StorageSection, parentRoom?: number | null) {
  const held = section.pendingQuantity ? ` · ${section.pendingQuantity} held by batches` : "";
  const count = section.capacity === null ? `${section.quantity} cards` : `${section.quantity} / ${section.capacity} cards`;
  const room = sectionRoom(section, parentRoom);
  return count + held + (room === null ? "" : ` · ${room < 0 ? `${-room} over capacity` : room === 0 ? "full" : `${room} spaces left`}`);
}

export function projectedSectionQuantity(
  current: number,
  incoming: number,
  alreadyThere = 0,
) {
  return current + Math.max(0, incoming - alreadyThere);
}
