import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync("components/DeckListEditor.tsx", "utf8");
const deckPage = readFileSync("app/decks/[deckId]/page.tsx", "utf8");

test("individual and bulk commitment sources carry section and finish to their labels", () => {
  assert.match(deckPage, /locationSection: true/);
  assert.match(deckPage, /foilStatus: true/);
  assert.match(deckPage, /locationSection: item\.locationSection/);
  assert.match(deckPage, /foilStatus: item\.foilStatus/);
  assert.match(source, /source: deckCommitSourceLabel\(option\)/);
  assert.match(
    source,
    /\{deckCommitSourceLabel\(option\)\} — \{option\.cardName\}/,
  );
  assert.match(
    source,
    /Selected source: \{deckCommitSourceLabel\(selectedOption\)\}/,
  );
  assert.match(source, /break-words[^"]*sm:col-span-2/);
});

test("deck row editor renders an individual commit form wired to the server action", () => {
  assert.match(
    source,
    /import[\s\S]*movePhysicalDeckCopy[\s\S]*from "@\/app\/decks\/actions"/,
  );
  assert.match(
    source,
    /<CommitInventoryToDeck deckId=\{deckId\} row=\{row\} onSubmit=\{submit\} \/>/,
  );
  assert.match(source, /action=\{onSubmit\}/);
  assert.match(source, /name="deckId" value=\{deckId\}/);
  assert.match(source, /name="deckCardId" value=\{row\.id\}/);
  assert.match(source, /name="inventoryItemId"/);
  assert.match(source, /name="quantity"/);
  assert.match(source, /Commit to deck/);
});

test("deck row commit controls are editable-only and explain unavailable states", () => {
  assert.match(source, /canEdit && moveRow && <DeckMoveWorkspace/);
  assert.match(source, /physical=\{showPrivateInventory\}/);
  assert.match(source, /physical \? \["pull", "return"\]/);
  assert.match(source, /Commit inventory to deck/);
  assert.match(source, /This deck row is fully committed\./);
  assert.match(
    source,
    /No available inventory copies to commit for this row\./,
  );
});

test("basic-land rows render as covered without disabling physical commit controls", () => {
  assert.match(source, /Basic land covered/);
  assert.match(
    source,
    /Boolean\(row\.isBasicLand\)[\s\S]*row\.commitmentMissing <= 0/,
  );
  assert.match(
    source,
    /const remainingNeeded = Math\.max\([\s\S]*row\.commitmentMissing/,
  );
});

test("deck health cards distinguish effective coverage from physical inventory", () => {
  assert.match(deckPage, /editorRows\.filter\(row => isDeckTotalSection\(row\.section\)\)/);
  assert.match(deckPage, /summarizeEffectiveDeckCoverage\(countedRows\)/);
  assert.match(deckPage, /label="Effective commitment"/);
  assert.match(deckPage, /basic lands assumed/);
  assert.match(deckPage, /coverageTotals\.physicallyCommitted/);
  assert.match(deckPage, /coverageTotals\.assumedBasicLandCommitted/);
});

test("deck row commit options are sorted and labeled for exact and other-printing matches", () => {
  assert.match(source, /function sortedCommitOptions/);
  assert.match(source, /a\.matchType !== b\.matchType/);
  assert.match(source, /a\.matchType === "exact" \? -1 : 1/);
  assert.match(source, /a\.locationName\.localeCompare\(b\.locationName\)/);
  assert.match(source, /a\.setCode\.localeCompare\(b\.setCode\)/);
  assert.match(
    source,
    /a\.collectorNumber\.localeCompare\(b\.collectorNumber\)/,
  );
  assert.match(
    source,
    /option\.matchType === "other" \? " — other printing" : ""/,
  );
});

test("deck row commit quantity defaults and caps to the selected source and remaining need", () => {
  assert.match(source, /const remainingNeeded = Math\.max/);
  assert.match(
    source,
    /Math\.min\(selectedOption\.quantity, remainingNeeded\)/,
  );
  assert.match(source, /max=\{quantityMax\}/);
  assert.match(source, /defaultValue=\{quantityMax\}/);
});

test("deck row editor renders individual return controls wired to returnDeckCardToInventory", () => {
  assert.match(
    source,
    /import[\s\S]*movePhysicalDeckCopy[\s\S]*from "@\/app\/decks\/actions"/,
  );
  assert.match(
    source,
    /<ReturnCommittedCopies[\s\S]*returnLocations=\{locations\}/,
  );
  assert.match(source, /action=\{onSubmit\}/);
  assert.match(source, /name="deckId" value=\{deckId\}/);
  assert.match(source, /name="deckCardId" value=\{row\.id\}/);
  assert.match(source, /name="inventoryItemId"/);
  assert.match(source, /<DeckStorageDestination locations=\{returnLocations\}/);
  assert.match(source, /name="quantity"/);
  assert.match(source, /Return to inventory/);
});

test("deck bulk tools include selected committed inventory return workflow", () => {
  assert.match(source, /function returnSelectedCommitted/);
  assert.match(source, /\/api\/decks\/\$\{deckId\}\/return-committed/);
  assert.match(source, /actionControls\?: ReactNode/);
  assert.match(
    source,
    /<DeckWorkspaceDialog workspace\s+title="Selection & printing tools"/,
  );
  assert.match(source, /Return selected committed cards/);
  assert.match(source, /destinationLocationId: returnDestinationId/);
  assert.match(
    source,
    /Skipped \$\{result\.skippedRows\} selected rows with no committed copies/,
  );
});

test("deck list rows stay compact and delegate details to a responsive drawer", () => {
  assert.match(source, /function DeckEntryDrawer/);
  assert.match(
    source,
    /<CardDetailDrawer label=\{row.cardName\} onClose=\{closeDrawer\}/,
  );
  assert.match(source, /useFormDiscardGuard\(\s*drawerRef,\s*editVersion,?\s*\)/);
  const dialog = readFileSync("components/DeckWorkspaceDialog.tsx", "utf8");
  assert.match(dialog, /<dialog/);
  assert.match(dialog, /showModal\(\)/);
  assert.match(dialog, /w-full max-w-2xl/);
  assert.match(source, /Deck entry details/);
  assert.match(source, /<RowEditor[\s\S]*returnLocations=\{returnLocations\}/);
  assert.match(source, /<th className="px-2 py-1\.5">Qty<\/th>/);
  assert.match(source, /<th className="px-2 py-1\.5">Mana<\/th>/);
  assert.match(source, /<th className="px-2 py-1\.5">Type<\/th>/);
  assert.match(source, /<th className="px-2 py-1\.5">Owned<\/th>/);
  assert.match(source, /<th className="px-2 py-1\.5">Commit<\/th>/);
  assert.match(source, /<th className="px-2 py-1\.5">Price<\/th>/);
  assert.match(source, /function ownedStatusBadge/);
  assert.match(source, /<th className="px-2 py-1\.5">Section<\/th>/);
  const textRow = source.slice(
    source.indexOf("function TextDeckRow"),
    source.indexOf("function VisualDeckView"),
  );
  assert.doesNotMatch(textRow, /Use owned printing/);
  assert.doesNotMatch(textRow, /Use cheapest printing/);
});

test("deck builder resolves explicit and account views and retains compact multi-column rendering", () => {
  assert.match(source, /mode\.value === browseParams\.get\("deckView"\)/);
  assert.match(source, /explicitView \?\? savedView \?\? fallbackView/);
  assert.match(source, /function CompactDeckView/);
  assert.match(source, /md:columns-2/);
  assert.match(source, /xl:columns-3/);
  assert.match(source, /2xl:columns-4/);
  assert.match(source, /label: "Compact text"/);
  assert.match(source, /label: "Detailed table"/);
});

test("deck row drawer separates inventory and commit details into tabs", () => {
  assert.match(source, /function commitmentBadge/);
  assert.match(source, /function isFullyCommitted/);
  assert.match(source, /function listStatusBadges/);
  assert.match(source, /function listOwnershipBadge/);
  assert.match(source, /role="tablist"/);
  assert.match(source, /Overview/);
  assert.match(source, /Inventory/);
  assert.match(source, /Commit/);
  assert.match(source, /<InventoryBreakdown/);
  assert.match(source, /activeTab === "commit"/);
  assert.match(source, /Ready to commit/);
});

test("deck moves open a dedicated workspace with one task at a time", () => {
  const workspace = source.slice(source.indexOf("function DeckMoveWorkspace"), source.indexOf("function sortedCommitOptions"));
  assert.match(workspace, /DeckWorkspaceDialog workspace/);
  for (const label of ["Change deck section", "Pull from storage", "Return to storage"]) assert.ok(workspace.includes(label));
  assert.match(workspace, /task === "pull" && <CommitInventoryToDeck/);
  assert.match(workspace, /task === "return" &&/);
  assert.match(workspace, /destinationLocationSection: fd.get/);
  assert.match(workspace, /expectedSection: row.section/);
  assert.match(source, /<AddRealCopyToDeck/);
  assert.match(source, /<PrintingPicker/);
});
