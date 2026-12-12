import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const inventoryBrowser = readFileSync(
  "components/InventoryBrowser.tsx",
  "utf8",
);
const quickSearch = readFileSync(
  "components/InventoryQuickCardNameSearch.tsx",
  "utf8",
);
const advancedSearch = readFileSync(
  "components/InventoryAdvancedSearch.tsx",
  "utf8",
);
const collapsiblePanel = readFileSync(
  "components/CollapsiblePanel.tsx",
  "utf8",
);

test("inventory control query updates preserve scroll position", () => {
  assert.match(inventoryBrowser, /INVENTORY_SCROLL_STORAGE_KEY/);
  assert.match(inventoryBrowser, /rememberScrollPosition/);
  assert.match(inventoryBrowser, /window\.sessionStorage\.setItem/);
  assert.match(inventoryBrowser, /window\.sessionStorage\.removeItem/);
  assert.match(
    inventoryBrowser,
    /window\.requestAnimationFrame\(\(\) => window\.scrollTo\(0, scrollY\)\)/,
  );
  assert.match(
    inventoryBrowser,
    /router\.replace\(`\$\{window\.location\.pathname\}\?\$\{params\.toString\(\)\}`, \{\s*scroll: false,\s*\}\)/,
  );
});

test("quick inventory search saves scroll and preserves workspace history on document navigation", () => {
  assert.match(quickSearch, /window\.sessionStorage\.setItem\(\s*INVENTORY_SCROLL_STORAGE_KEY/);
  assert.match(quickSearch, /const href = buildUrl\(nextCardName\)/);
  assert.match(quickSearch, /if \(workspace\) window\.location\.assign\(href\)/);
  assert.match(quickSearch, /else window\.location\.replace\(href\)/);
});

test("advanced inventory search preserves scroll and expanded state on submit", () => {
  assert.doesNotMatch(advancedSearch, /useRouter/);
  assert.match(advancedSearch, /ADVANCED_SEARCH_PANEL_STORAGE_KEY/);
  assert.match(advancedSearch, /INVENTORY_SCROLL_STORAGE_KEY/);
  assert.match(advancedSearch, /onSubmit=\{handleSubmit\}/);
  assert.match(advancedSearch, /event\.preventDefault\(\)/);
  assert.match(
    advancedSearch,
    /window\.location\.assign\(query \? `\$\{actionPath\}\?\$\{query\}` : actionPath\)/,
  );
  assert.match(collapsiblePanel, /storageKey\?: string/);
  assert.match(
    collapsiblePanel,
    /window\.sessionStorage\.getItem\(storageKey\)/,
  );
  assert.match(collapsiblePanel, /window\.sessionStorage\.setItem/);
});
