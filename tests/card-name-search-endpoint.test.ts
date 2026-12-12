import test from "node:test";
import assert from "node:assert/strict";
import { inventoryNameSearchUrl } from "../components/CardNameSearch";

test("custom search providers retain their path, filters and response contract", () => {
  const result = new URL(inventoryNameSearchUrl("/api/wishlist/list?searchText=gift", " Bolt ",
    new URLSearchParams({ reason: "manual", q: "gift" })), "http://localhost");
  assert.equal(result.pathname, "/api/wishlist/list");
  assert.deepEqual(Object.fromEntries(result.searchParams),
    { reason: "manual", q: "Bolt", searchText: "gift", kind: "cardName", limit: "12" });
  for (const [path, scope] of [["/api/inventory/filter-suggestions", "inventory"],
    ["/api/public/wishlist/bob/filter-suggestions", "publicWishlist"]]) {
    const mapped = new URL(inventoryNameSearchUrl(path, "Bolt", new URLSearchParams()), "http://localhost");
    assert.equal(mapped.pathname, "/api/cards/search");
    assert.equal(mapped.searchParams.get("searchScope"), scope);
  }
});
