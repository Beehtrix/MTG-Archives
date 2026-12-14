import { FoilStatus } from "@prisma/client";

export type QuickAddEntry = {
  requestId: string;
  cardId: string;
  name: string;
  setCode: string;
  collectorNumber: string;
  imageUri: string | null;
  locationId: string;
  locationName: string;
  section: string;
  quantity: number;
  finish: FoilStatus;
  condition: string;
  language: string;
  status: "saving" | "added" | "failed" | "undoing" | "undone";
  error?: string;
  stackQuantity?: number;
};

const finishNames: Record<FoilStatus, string> = { NONFOIL: "Nonfoil", FOIL: "Foil", ETCHED: "Etched" };
const catalogFinish: Record<string, FoilStatus> = { nonfoil: FoilStatus.NONFOIL, foil: FoilStatus.FOIL, etched: FoilStatus.ETCHED };

export function finishLabel(finish: FoilStatus) {
  return finishNames[finish] ?? finish;
}

/**
 * The finishes a printing comes in, when the chosen one is not among them.
 * Returns null when the choice is fine or the catalog does not say.
 */
export function quickAddFinishMissing(finishes: string[], chosen: FoilStatus): FoilStatus[] | null {
  const known = [...new Set(finishes.map(value => catalogFinish[value.toLowerCase()]).filter(Boolean))];
  if (!known.length || known.includes(chosen)) return null;
  return known;
}

/** A typed language wins; otherwise English, or the printing's own language when it is not English. */
export function quickAddLanguage(typed: string, printingLang: string | null | undefined) {
  const chosen = typed.trim().toUpperCase();
  if (chosen) return chosen;
  const own = (printingLang ?? "").trim().toUpperCase();
  return own && own !== "EN" ? own : "EN";
}

/** The remembered location for this device, dropped if it no longer exists. */
export function readQuickAddLocation(stored: string | null, locations: { id: string }[]) {
  try {
    const value = JSON.parse(stored ?? "null") as { locationId?: unknown; section?: unknown } | null;
    if (value && typeof value.locationId === "string" && locations.some(location => location.id === value.locationId))
      return { locationId: value.locationId, section: typeof value.section === "string" ? value.section : "" };
  } catch { /* An unreadable saved choice just means choosing again. */ }
  return { locationId: "", section: "" };
}
