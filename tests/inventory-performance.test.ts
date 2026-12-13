import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { inventorySortHref } from "../components/inventorySortNavigation";

const inventoryPage = fs.readFileSync("app/inventory/page.tsx", "utf8");
const publicInventoryQueries = fs.readFileSync(
  "lib/public-collection.ts",
  "utf8",
);
const inventoryBrowser = fs.readFileSync(
  "components/InventoryBrowser.tsx",
  "utf8",
);
const cardSymbols = fs.readFileSync("components/mtg/CardSymbols.tsx", "utf8");
const manaCostComponent = fs.readFileSync(
  "components/mtg/ManaCost.tsx",
  "utf8",
);
const colorIdentityComponent = fs.readFileSync(
  "components/mtg/ColorIdentitySymbols.tsx",
  "utf8",
);
const schema = fs.readFileSync("prisma/schema.prisma", "utf8");
const inventoryLocations = fs.readFileSync(
  "lib/inventory-locations.ts",
  "utf8",
);
const inventoryListApi = fs.readFileSync(
  "lib/inventory-list.ts",
  "utf8",
);
const publicInventoryListApi = fs.readFileSync(
  "lib/public-inventory-response.ts",
  "utf8",
);

test("authenticated inventory list uses one server-side page source of truth", () => {
  assert.match(inventoryPage, /queryPageSize = initialPageSize/);
  assert.match(
    inventoryPage,
    /readInventoryGroupPage\(prisma/,
  );
  assert.match(
    inventoryPage,
    /skip: querySkip, take: queryPageSize/,
  );
  assert.match(
    inventoryPage,
    /totalPages = Math\.max\(1, Math\.ceil\(totalMatchingCount \/ queryPageSize\)\)/,
  );
  assert.match(inventoryPage, /server-side page query diagnostics/);
  assert.doesNotMatch(
    inventoryPage,
    /rawPageSize|rawSkip|rawRowsLoaded|Server page|Previous server page|Next server page/,
  );
  assert.doesNotMatch(inventoryPage, /auditLogs:\s*{/);
});

test("global public inventory query is bounded by real server page size", () => {
  assert.match(
    publicInventoryQueries,
    /readInventoryGroupPage\(prisma/,
  );
  assert.match(
    publicInventoryQueries,
    /skip: \(page - 1\) \* pageSize, take: pageSize/,
  );
  assert.match(
    publicInventoryQueries,
    /totalMatchingCount: pageData\.totalGroups/,
  );
  assert.match(publicInventoryQueries, /server-side page query diagnostics/);
  assert.match(
    publicInventoryQueries,
    /hasNextPage: page \* pageSize < pageData\.totalGroups/,
  );
  assert.doesNotMatch(
    publicInventoryQueries,
    /rawPageSize|rawRowsLoaded|server chunk/,
  );
});

test("inventory browser exposes real server pagination and infinite-scroll counts", () => {
  assert.match(inventoryBrowser, /<ListPagination[\s\S]*?Page \$\{currentPage\} of \$\{totalPages \|\| 1\}/);
  assert.match(inventoryBrowser, /links=\{\{ previous: pageHref\(currentPage - 1\), next: pageHref\(currentPage \+ 1\)/);
  assert.match(
    inventoryBrowser,
    /Loaded \$\{loadedRows\.length\} of \$\{totalMatchingCount\}/,
  );
  assert.match(
    inventoryBrowser,
    /fetch\(`\$\{infiniteApiPath\}\?\$\{params\.toString\(\)\}`/,
  );
  assert.match(inventoryBrowser, /setLoadedRows\(\(current\) =>/);
  assert.match(inventoryBrowser, /const appended = payload\.rows\.filter/);
  assert.match(inventoryBrowser, /rootMargin: "600px 0px"/);
  assert.match(inventoryBrowser, /Retry/);
  assert.match(inventoryBrowser, />\s*Actions\s*<\/span>/);
  assert.doesNotMatch(inventoryBrowser, /Select loaded/);
  assert.doesNotMatch(inventoryBrowser, /Select visible/);
  assert.doesNotMatch(
    inventoryBrowser,
    /getPaginationRowModel|table\.nextPage\(|table\.previousPage\(/,
  );
});

test("infinite-scroll APIs use the same bounded server page model", () => {
  assert.match(inventoryPage, /infiniteApiPath="\/api\/inventory\/list"/);
  assert.match(
    inventoryListApi,
    /readInventoryGroupPage\(prisma/,
  );
  assert.match(
    inventoryListApi,
    /skip: \(page - 1\) \* pageSize, take: pageSize/,
  );
  assert.match(inventoryListApi, /hasNextPage: page < totalPages/);
  assert.match(
    inventoryListApi,
    /nextPage: page < totalPages \? page \+ 1 : null/,
  );
  const listRoute = fs.readFileSync("app/api/inventory/list/route.ts", "utf8");
  assert.match(listRoute, /getCurrentUser\(\)/);
  assert.match(listRoute, /getAccessScope\(user\)/);
  assert.match(inventoryListApi, /rowsFromDisplayItems/);
  assert.match(inventoryPage, /initialBrowsingMode === "infinite"/);
});

test("public infinite-scroll API preserves public-only server paging", () => {
  assert.match(
    inventoryPage + publicInventoryQueries,
    /initialBrowsingMode === "infinite"/,
  );
  assert.match(publicInventoryListApi, /getGlobalPublicInventory/);
  assert.match(publicInventoryListApi, /hasNextPage: result\.hasNextPage/);
  assert.match(
    publicInventoryListApi,
    /nextPage: result\.hasNextPage \? result\.page \+ 1 : null/,
  );
  assert.match(publicInventoryListApi, /toInventoryBrowserRows/);
});

test("sorted page order is preserved after row hydration", () => {
  assert.match(inventoryLocations, /orderInventoryItemsByPageGroups/);
  assert.match(inventoryPage, /orderInventoryItemsByPageGroups\(/);
  assert.match(inventoryListApi, /orderInventoryItemsByPageGroups\(/);
  assert.match(publicInventoryQueries, /orderInventoryItemsByPageGroups\(/);
  assert.match(inventoryLocations, /inventoryPageGroupKey/);
});

test("sorting is server-authoritative and resets page state", () => {
  const destination = new URL(
    inventorySortHref(
      "/inventory",
      "page=4&cardName=Forest",
      "quantity",
      "desc",
    ),
    "https://example.invalid",
  );
  assert.equal(destination.searchParams.get("sort"), "quantity");
  assert.equal(destination.searchParams.get("sortDir"), "desc");
  assert.equal(destination.searchParams.get("cardName"), "Forest");
  assert.equal(destination.searchParams.has("page"), false);
  assert.doesNotMatch(inventoryBrowser, /getSortedRowModel/);
  assert.match(inventoryPage, /const sortField = p\.sort \|\| "cardName"/);
  assert.match(inventoryPage, /readInventoryGroupPage/);
  assert.match(
    fs.readFileSync("lib/inventory-page-groups.ts", "utf8"),
    /compareInventoryGroups/,
  );
  assert.doesNotMatch(inventoryPage, /pricing-analytics|priceSnapshots/);
  assert.match(inventoryListApi, /const sortField = p\.sort \|\| "cardName"/);
  assert.match(
    publicInventoryQueries,
    /const sortField = filters\.sort \|\| "cardName"/,
  );
});

test("metadata filters run on the complete selection before fallback paging", () => {
  const reader = fs.readFileSync("lib/read-inventory-group-page.ts", "utf8");
  for (const source of [inventoryPage, inventoryListApi, publicInventoryQueries]) {
    assert.match(source, /readInventoryGroupPage\(prisma/);
    assert.match(source, /inventoryPageScopeWhere\(pageGroups/);
  }
  assert.match(reader, /inventoryCardMatchesPostFilters[\s\S]*prepareInventoryPageGroups\(matching[\s\S]*sortedGroups\.slice\(skip, skip \+ take\)/);
  assert.match(reader, /enrichInventoryGroupsForLocationSort\(db/);
  assert.match(reader, /enrichInventoryGroupsForFactSort\(db/);
  assert.match(inventoryPage, /totalMatchingCount = pageData\.totalGroups/);
  assert.match(publicInventoryQueries, /totalMatchingCount: pageData\.totalGroups/);
});

test("inventory renders reusable mana and set symbol components", () => {
  assert.match(inventoryBrowser, /<CardManaCost card=\{row\.original\}/);
  assert.match(
    inventoryBrowser,
    /<ColorIdentityIcons value=\{row\.original\.colorIdentity\}/,
  );
  assert.match(
    inventoryBrowser,
    /<SetSymbol[\s\S]*setCode=\{row\.original\.setCode\}/,
  );
  assert.match(inventoryBrowser, /<SetLabel[\s\S]*setCode=\{row\.setCode\}/);
  assert.match(cardSymbols, /getKeyruneSetClassName/);
  assert.match(cardSymbols, /"ss mtg-set-symbol"/);
  assert.doesNotMatch(cardSymbols, /getScryfallSetIconUrl/);
  assert.match(manaCostComponent, /parseManaCost/);
  assert.match(manaCostComponent, /mtg-symbol-group/);
  assert.match(manaCostComponent, /<ManaSymbol/);
  assert.match(colorIdentityComponent, /parseColorIdentity/);
  assert.match(colorIdentityComponent, /mtg-symbol-group/);
  assert.match(colorIdentityComponent, /<ManaSymbol/);
});

test("inventory card images use lazy asynchronous loading with dimensions", () => {
  assert.match(inventoryBrowser, /loading="lazy"/);
  assert.match(inventoryBrowser, /decoding="async"/);
  assert.match(inventoryBrowser, /width=\{240\}/);
  assert.match(inventoryBrowser, /height=\{336\}/);
  assert.match(inventoryBrowser, /width=\{265\}/);
  assert.match(inventoryBrowser, /height=\{370\}/);
});

test("schema includes indexes for paged inventory and public visibility queries", () => {
  assert.match(schema, /@@index\(\[currentOwnerId, quantity, createdAt\]\)/);
  assert.match(schema, /@@index\(\[locationId, quantity\]\)/);
  assert.match(schema, /@@index\(\[cardId, quantity\]\)/);
  assert.match(schema, /@@index\(\[ownerPlayerId, visibility, active\]\)/);
  assert.match(schema, /@@index\(\[isActive, inventoryDefaultVisibility\]\)/);
});
