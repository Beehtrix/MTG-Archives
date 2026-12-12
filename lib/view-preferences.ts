import { z } from "zod";
import type { CardView } from "./card-view";

const cardSize = z.enum(["small", "medium", "large"]);
const columns = z.record(z.string().regex(/^[a-z][a-zA-Z0-9]{0,63}$/), z.boolean())
  .refine(value => Object.keys(value).length <= 100);
export const preferenceSchemas = {
  inventoryColumns: columns,
  wishlistColumns: columns,
  inventoryCardSize: cardSize,
  wishlistCardSize: cardSize,
  huntLayout: z.enum(["inventory", "boxes"]),
  deckView: z.enum(["compact", "text", "grid", "spoiler"]),
};
export type PreferenceKey = keyof typeof preferenceSchemas;
export type ViewPreferences = { [K in PreferenceKey]?: z.infer<(typeof preferenceSchemas)[K]> };

export function readViewPreferences(raw: unknown): ViewPreferences {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw).flatMap(([key, value]) => {
    if (!Object.hasOwn(preferenceSchemas, key)) return [];
    const valid = preferenceSchemas[key as PreferenceKey].safeParse(value);
    return valid.success ? [[key, valid.data]] : [];
  }));
}

export function defaultDeckView(view: CardView | null) {
  if (view === "binder") return "grid";
  if (view === "table") return "text";
  return "compact";
}

export function browserPreference(key: PreferenceKey, raw: string | null) {
  if (!raw) return undefined;
  try {
    const value: unknown = key.endsWith("Columns") ? JSON.parse(raw) : raw;
    return readViewPreferences({ [key]: value })[key];
  } catch { return undefined; }
}
