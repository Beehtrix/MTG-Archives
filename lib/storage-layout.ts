import { LocationValidationError } from "./location-validation";
export type StorageLayout = {
  capacity: number | null;
  sections: { name: string; capacity: number | null }[];
};
export function storageSectionName(value: string | null | undefined) {
  return (value ?? "").trim().replace(/\s+/g, " ");
}

export function storageSectionKey(value: string | null | undefined) {
  return storageSectionName(value).toLowerCase();
}

/** Resolve physical section positions once per location for a complete pull list. */
export function pullSectionRanks(locations: { id: string; storageLayout: unknown; type?: string | null }[]) {
  const ranks = new Map<string, Map<string, number>>();
  for (const location of locations) {
    try {
      const layout = readStorageLayout(location.storageLayout, location.type);
      ranks.set(location.id, new Map(layout.sections.map((section, index) => [storageSectionKey(section.name), index])));
    } catch (error) {
      // An unreadable legacy layout has no reliable order for this box.
      if (!(error instanceof LocationValidationError)) throw error;
    }
  }
  return (locationId: string | null, section: string | null) =>
    locationId ? ranks.get(locationId)?.get(storageSectionKey(section)) : undefined;
}

type PullSection = { section: string | null; sectionRank?: number };
const natural = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

export function comparePullSection(a: PullSection, b: PullSection) {
  return (a.sectionRank ?? MAX_STORAGE_SECTIONS) - (b.sectionRank ?? MAX_STORAGE_SECTIONS) ||
    natural.compare(storageSectionKey(a.section), storageSectionKey(b.section));
}

export function comparePullLocation(
  a: { location: string; locationId?: string }, b: { location: string; locationId?: string },
) {
  return natural.compare(a.location, b.location) || (a.locationId ?? "").localeCompare(b.locationId ?? "");
}

export const MAX_STORAGE_SECTIONS = 100;
export function defaultStorageLayout(type?: string | null): StorageLayout {
  return {
    capacity: null,
    sections:
      type?.trim().toLowerCase() === "vault"
        ? Array.from({ length: 6 }, (_, i) => ({
            name: `Sect ${i}`,
            capacity: 85,
          }))
        : [],
  };
}

// Strict write boundary: no coercion, duplicate/empty names or nonfinite counts.
export function validateStorageLayout(value: unknown): StorageLayout {
  return parseStorageLayout(value, false);
}

function parseStorageLayout(value: unknown, mergeLegacySections: boolean): StorageLayout {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new LocationValidationError("Choose a storage layout.");
  const input = value as Record<string, unknown>;
  function capacity(value: unknown) {
    if (value === null) return null;
    if (
      typeof value !== "number" ||
      !Number.isSafeInteger(value) ||
      value < 1 ||
      value > 2147483647
    )
      throw new LocationValidationError(
        "Capacity must be a whole number from 1 to 2,147,483,647, or left unset.",
      );
    return value;
  }
  if (
    !Array.isArray(input.sections) ||
    input.sections.length > MAX_STORAGE_SECTIONS
  )
    throw new LocationValidationError(`Use at most ${MAX_STORAGE_SECTIONS} default sections.`);
  const sections = new Map<string, StorageLayout["sections"][number]>();
  for (const row of input.sections) {
    if (!row || typeof row !== "object") throw new LocationValidationError("Invalid section.");
    const section = row as Record<string, unknown>;
    const name = typeof section.name === "string" ? storageSectionName(section.name) : "";
    if (!name || name.length > 100)
      throw new LocationValidationError("Each section needs a name of 1–100 characters.");
    const key = storageSectionKey(name);
    const limit = capacity(section.capacity);
    const existing = sections.get(key);
    if (existing) {
      if (!mergeLegacySections) throw new LocationValidationError("Section names must be unique.");
      // Both labels now identify one section. Honor the tighter configured limit.
      if (limit !== null && (existing.capacity === null || limit < existing.capacity))
        existing.capacity = limit;
    } else {
      sections.set(key, { name, capacity: limit });
    }
  }
  return { capacity: capacity(input.capacity), sections: [...sections.values()] };
}
export function readStorageLayout(
  value: unknown,
  type?: string | null,
): StorageLayout {
  return value == null
    ? defaultStorageLayout(type)
    : parseStorageLayout(value, true);
}
export function storageLayoutFromForm(fd: FormData): StorageLayout | undefined {
  const raw = fd.get("storageLayout");
  if (raw === null) return undefined;
  if (typeof raw !== "string" || raw.length > 25000)
    throw new LocationValidationError("Invalid storage layout.");
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new LocationValidationError("Invalid storage layout.");
  }
  const layout = validateStorageLayout(value);
  if (fd.get("storageMode") === "sections" && !layout.sections.length)
    throw new LocationValidationError(
      "Generate at least one section, or choose no capacity tracking.",
    );
  if (fd.get("storageMode") === "single" && layout.capacity === null)
    throw new LocationValidationError(
      "Enter a location capacity, or choose no capacity tracking.",
    );
  return layout;
}

export function remainingStorageSpace(
  layout: StorageLayout,
  total: number,
  sections: { name: string; quantity: number; capacity: number | null }[],
) {
  const bounded = sections.filter((section) => section.capacity !== null);
  const sectionRoom = bounded.length
    ? bounded.reduce(
        (sum, section) =>
          sum + Math.max(0, section.capacity! - section.quantity),
        0,
      )
    : null;
  const totalRoom =
    layout.capacity === null ? null : Math.max(0, layout.capacity - total);
  return totalRoom === null
    ? sectionRoom
    : sectionRoom === null
      ? totalRoom
      : Math.min(totalRoom, sectionRoom);
}
