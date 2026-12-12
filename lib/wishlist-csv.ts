import { buildCsv } from "./list-csv";
import type { WishlistSelectionRow } from "./wishlist-selection";

export function wishlistCsv(rows: WishlistSelectionRow[]) {
  return buildCsv(
    [
      "Card",
      "Set",
      "Collector number",
      "Manual quantity",
      "Deck need",
      "Ready",
      "Missing",
    ],
    rows.map((row) => [
      row.name,
      row.set,
      row.collector,
      row.manual,
      row.decks,
      row.ready,
      row.missing,
    ]),
  );
}
