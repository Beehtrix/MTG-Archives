import type { WishlistGroup } from "./wishlist";

const values = {
  cardName: (g: WishlistGroup) => g.card.name,
  wantedQty: (g: WishlistGroup) => g.needQuantity,
  manualQty: (g: WishlistGroup) => g.manualQuantity,
  deckNeededQty: (g: WishlistGroup) => g.deckQuantity,
  available: (g: WishlistGroup) => g.readyQuantity,
  missing: (g: WishlistGroup) => g.getQuantity,
  price: (g: WishlistGroup) => g.estimatedGetCost ?? -1,
  priority: (g: WishlistGroup) => g.sources.manual[0]?.priority || "zzz",
  source: (g: WishlistGroup) => g.sourceLabel,
  decks: (g: WishlistGroup) => g.sources.decks[0]?.deckName || "",
  rarity: (g: WishlistGroup) => g.card.rarity,
  set: (g: WishlistGroup) => g.card.setCode,
  manaCost: (g: WishlistGroup) => g.card.manaValue ?? 0,
  typeLine: (g: WishlistGroup) => g.card.typeLine,
  colorIdentity: (g: WishlistGroup) => String(g.card.colorIdentity ?? ""),
  notes: (g: WishlistGroup) => g.sources.manual.map(w => w.notes).filter(Boolean).join(" "),
};
type Field = keyof typeof values;
export const ownerWishSortFields = Object.keys(values);
const legacy: Record<string, Field | undefined> = {
  name: "cardName", need: "wantedQty", manual: "manualQty", deck: "deckNeededQty", deckName: "decks", mana: "manaCost",
};
const descending = new Set<Field>(["wantedQty", "manualQty", "deckNeededQty", "available", "missing", "price"]);

export function ownerWishOrder(sort?: string, direction?: string) {
  const field: Field = sort && Object.hasOwn(values, sort) ? sort as Field :
    sort && Object.hasOwn(legacy, sort) ? legacy[sort]! : "wantedQty";
  const dir = direction === "asc" || direction === "desc" ? direction : descending.has(field) ? "desc" : "asc";
  return { field, direction: dir } as const;
}

export function orderedWishes(groups: WishlistGroup[], sort?: string, direction?: string) {
  const order = ownerWishOrder(sort, direction);
  const get = values[order.field];
  return [...groups].sort((a, b) => {
    const left = get(a), right = get(b);
    const diff = typeof left === "number" && typeof right === "number" ? left - right : String(left).localeCompare(String(right));
    return (order.direction === "asc" ? diff : -diff) || a.card.name.localeCompare(b.card.name) || a.key.localeCompare(b.key);
  });
}

export function wishlistPagination(params: { page?: string; pageSize?: string }) {
  function positiveInteger(input: string | undefined, fallback: number) {
    const value = Math.trunc(Number(input));
    return Number.isSafeInteger(value) && value > 0 ? value : fallback;
  }
  return { page: positiveInteger(params.page, 1), pageSize: Math.min(250, positiveInteger(params.pageSize, 25)) };
}
