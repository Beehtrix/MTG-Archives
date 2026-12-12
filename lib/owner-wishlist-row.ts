import type { InventoryRow } from "../components/InventoryBrowser";
import { formatTradeMoney } from "./trade-value";
import type { WishlistGroup } from "./wishlist";

export type OwnerWish = WishlistGroup & {
  deckNamesLabel: string;
  deckNamesTitle: string;
  priorityLabel: string;
  notesLabel: string;
  colorIdentityLabel: string;
  priceLabel: string;
  setLabel: string;
};

export function ownerWishlistRow(group: WishlistGroup): InventoryRow {
  const {card} = group;
  const deckNames = [...new Set(group.sources.decks.map(deck => deck.deckName))];
  const shownDecks = deckNames.slice(0, 2).join(", ");
  const colors = Array.isArray(card.colorIdentity) ? card.colorIdentity.join("") :
    typeof card.colorIdentity === "string" ? card.colorIdentity : "";
  const price = group.estimatedPrice == null ? "\u2014" : formatTradeMoney(group.estimatedPrice);
  const ownerWish: OwnerWish = {
    ...group,
    deckNamesLabel: deckNames.length > 2 ? `${shownDecks} +${deckNames.length - 2} more` : shownDecks || "\u2014",
    deckNamesTitle: deckNames.join(", "),
    priorityLabel: group.sources.manual.map(item => item.priority).filter(Boolean).join(", ") || "\u2014",
    notesLabel: group.sources.manual.map(item => item.notes).filter(Boolean).join(" \u00b7 ") || "\u2014",
    colorIdentityLabel: colors || "Colorless",
    priceLabel: price, setLabel: `${card.setCode.toUpperCase()} #${card.collectorNumber}`,
  };
  return {
    id: group.key, cardId: card.id, cardName: card.name, quantity: group.needQuantity,
    currentOwnerId: "", currentOwner: "", foil: false, displayMode: "exact",
    setCode: card.setCode, setName: card.setName ?? undefined, collectorNumber: card.collectorNumber,
    rarity: card.rarity, manaCost: card.manaCost ?? undefined, manaValue: card.manaValue ?? undefined,
    typeLine: card.typeLine, colorIdentity: colors, imageUri: card.imageUri ?? undefined,
    oracleText: card.oracleText ?? undefined, preferredPriceLabel: price, ownerWish,
  };
}

export function ownerWishFromRow(row: InventoryRow): OwnerWish {
  if (!row.ownerWish) throw new Error("Missing owner Wishlist row.");
  return row.ownerWish;
}
