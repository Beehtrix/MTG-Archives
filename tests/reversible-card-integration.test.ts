import assert from "node:assert/strict";
import test from "node:test";
import { cardWriteData, scryfallFingerprint } from "../lib/card-import";
import { collectorCardSchema, collectorDetail, collectorProgress } from "../lib/collector";
import { matchesDeckCardPrinting } from "../lib/deck-commitments";
import type { ScryfallCard } from "../lib/scryfall";

const oracle = "00000000-0000-0000-0000-000000000001";
const reversible: ScryfallCard = {
  id: "00000000-0000-0000-0000-000000000002",
  name: "Sol Ring // Sol Ring",
  layout: "reversible_card",
  cmc: 1,
  color_identity: [],
  set: "sld",
  set_name: "Secret Lair Drop",
  collector_number: "123",
  rarity: "rare",
  lang: "en",
  digital: false,
  oversized: false,
  games: ["paper"],
  finishes: ["nonfoil"],
  card_faces: [
    { name: "Sol Ring", oracle_id: oracle, type_line: "Artifact", image_uris: { normal: "front" } },
    { name: "Sol Ring", oracle_id: oracle, type_line: "Artifact", image_uris: { normal: "back" } },
  ],
};

test("catalog writes keep exact printing and raw data while matching ordinary deck rows", () => {
  const data = cardWriteData(reversible);
  assert.equal(data.name, "Sol Ring");
  assert.equal(data.oracleId, oracle);
  assert.deepEqual(data.cardFaces, reversible.card_faces);
  assert.deepEqual(data.rawScryfallJson, reversible);
  assert.equal(data.scryfallFingerprint, scryfallFingerprint(reversible));
  assert.equal(matchesDeckCardPrinting(
    { cardId: "regular", cardName: "Sol Ring", oracleId: oracle, quantity: 1 },
    { cardId: "reversible", card: { id: "reversible", name: data.name, oracleId: data.oracleId }, quantity: 1 },
  ), "other");
});

test("Collector groups reversible and ordinary printings together but keeps finish variants distinct", () => {
  const alternate = collectorCardSchema.parse(reversible);
  const regular = collectorCardSchema.parse({
    ...reversible, id: "regular", layout: "normal", name: "Sol Ring",
    oracle_id: oracle, card_faces: undefined, type_line: "Artifact",
    collector_number: "124",
  });
  const owned = [{ currentOwnerId: "me", quantity: 1, language: "EN",
    foilStatus: "NONFOIL", card: { scryfallId: alternate.id } }];
  const cards = [alternate, regular];
  assert.deepEqual(collectorProgress(cards, owned, "me"), {
    grouped: { owned: 1, total: 1, percent: 100 },
    variants: { owned: 1, total: 2, percent: 50 },
  });
  const detail = collectorDetail(cards, owned, "me", { mode: "grouped", page: 1, missingOnly: false });
  assert.deepEqual(detail.rows, [{
    id: oracle, name: "Sol Ring", quantity: 1,
    catalogPrintings: ["SLD #123 Nonfoil Price unavailable", "SLD #124 Nonfoil Price unavailable"],
  }]);
  assert.equal(collectorDetail(cards, owned, "me", { mode: "variants", page: 1, missingOnly: false }).rows[0].name, "Sol Ring");
});
