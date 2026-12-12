import type { WishlistGroup } from "./wishlist";

export function wishlistRevision(value: Date | string | undefined) {
  return typeof value === "string" ? value : value?.toISOString();
}

export function wishlistSelectionRow(group: WishlistGroup) {
  return {
    key: group.key,
    name: group.card.name,
    set: group.card.setCode,
    collector: group.card.collectorNumber,
    manual: group.manualQuantity,
    decks: group.deckQuantity,
    ready: group.readyQuantity,
    missing: group.getQuantity,
    wishes: group.sources.manual.map((item) => ({
      id: item.id,
      revision: wishlistRevision(item.updatedAt),
    })),
  };
}

export type WishlistSelectionRow = ReturnType<typeof wishlistSelectionRow>;
export type WishlistTarget = WishlistSelectionRow["wishes"][number];
export type WishlistChange =
  | { action: "priority"; priority: string }
  | { action: "quantity"; quantity: number }
  | { action: "remove" };
