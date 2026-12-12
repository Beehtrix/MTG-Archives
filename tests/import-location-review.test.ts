import assert from "node:assert/strict";
import test from "node:test";
import { reviewImportLocations } from "../lib/import-commit";

const row = (id: string, locationName: string, quantity = 1) => ({
  id, parsedRowJson: { locationName, quantity },
});

test("blank CSV destinations and normalized location matches use the ordinary path", () => {
  const review = reviewImportLocations(
    [row("a", " "), row("b", "  trade   BINDER ")],
    [{ normalizedName: "trade binder" }],
  );
  assert.equal(review.missing.size, 0);
  assert.equal(review.confirmation, null);
});

test("fallback confirmation covers the reviewed rows, missing names and quantities", () => {
  const a = row("a", "Unknown");
  const b = row("b", "Other", 2);
  const review = reviewImportLocations([a, b], []);
  assert.deepEqual([...review.missing], [["a", "Unknown"], ["b", "Other"]]);
  assert.equal(review.confirmation, reviewImportLocations([b, a], []).confirmation);
  for (const changed of [[a], [a, row("b", "Different", 2)], [a, row("b", "Other", 3)]])
    assert.notEqual(review.confirmation, reviewImportLocations(changed, []).confirmation);
  assert.notEqual(review.confirmation, reviewImportLocations([a, b], [{ normalizedName: "other" }]).confirmation);
});
