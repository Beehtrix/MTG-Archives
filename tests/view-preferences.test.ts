import assert from "node:assert/strict";
import test from "node:test";
import { browserPreference, defaultDeckView, readViewPreferences } from "../lib/view-preferences";

test("valid preferences survive missing, invalid and unrelated stored fields", () => {
  assert.deepEqual(readViewPreferences(null), {});
  assert.deepEqual(readViewPreferences({ deckView: "spoiler", inventoryColumns: { priceUsd: false },
    wishlistCardSize: "invalid", huntLayout: "boxes", username: "other" }),
    { deckView: "spoiler", inventoryColumns: { priceUsd: false }, huntLayout: "boxes" });
  assert.deepEqual(readViewPreferences({ inventoryColumns: { cardName: "yes" } }), {});
  assert.deepEqual(readViewPreferences({ wishlistColumns: Object.fromEntries(Array.from({ length: 101 },
    (_, i) => ["col" + i, true])) }), {});
});

test("legacy browser sizes and column sets are decoded independently", () => {
  assert.equal(browserPreference("wishlistCardSize", "large"), "large");
  assert.deepEqual(browserPreference("wishlistColumns", '{"cardName":true}'), { cardName: true });
  assert.equal(browserPreference("wishlistColumns", "broken"), undefined);
  assert.equal(browserPreference("huntLayout", null), undefined);
});

test("deck defaults map to the equivalent existing presentation", () => {
  assert.deepEqual([defaultDeckView(null), defaultDeckView("compact"), defaultDeckView("table"), defaultDeckView("binder")],
    ["compact", "compact", "text", "grid"]);
});
