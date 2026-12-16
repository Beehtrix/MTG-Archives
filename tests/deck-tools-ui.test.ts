import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const snapshotSource = readFileSync("lib/deck-snapshot.ts", "utf8");
const analysisPage = readFileSync(
  "app/decks/[deckId]/analysis/page.tsx",
  "utf8",
);
const handsPage = readFileSync("app/decks/[deckId]/hands/page.tsx", "utf8");
const playtestPage = readFileSync(
  "app/decks/[deckId]/playtest/page.tsx",
  "utf8",
);
const builderPage = readFileSync("app/decks/[deckId]/page.tsx", "utf8");
const navigation = readFileSync("components/DeckToolsNav.tsx", "utf8");
const chart = readFileSync("components/ManaCurveAnalysis.tsx", "utf8");
const sampleHands = readFileSync("components/SampleHands.tsx", "utf8");
const playtest = readFileSync("components/PlaytestSandbox.tsx", "utf8");
const playtestReducer = readFileSync("lib/playtest.ts", "utf8");

test("deck snapshot applies existing visibility policy and selects presentation-safe data", () => {
  assert.match(snapshotSource, /ownerUserId: user.id/);
  assert.match(snapshotSource, /publicDeckWhere\(\)/);
  assert.match(snapshotSource, /\.\.\.visibilityFilter/);
  assert.match(snapshotSource, /loadVisibleDeckSnapshot/);
  assert.match(snapshotSource, /isActive: true/);
  assert.doesNotMatch(snapshotSource, /publicProfileEnabled/);
  assert.match(snapshotSource, /deckDefaultVisibility: true/);
  assert.match(snapshotSource, /manaValue: true/);
  assert.match(snapshotSource, /cardFaces: true/);
  assert.doesNotMatch(snapshotSource, /inventoryItems/);
  assert.doesNotMatch(snapshotSource, /locationId/);
  assert.doesNotMatch(snapshotSource, /committed/);
});

test("builder, analysis, sample hands, and playtest share coherent navigation", () => {
  assert.match(
    builderPage,
    /<DeckToolsNav deckId=\{deck\.id\} active="builder"/,
  );
  assert.match(
    analysisPage,
    /<DeckToolsNav deckId=\{deck\.id\} active="analysis"/,
  );
  assert.match(handsPage, /<DeckToolsNav deckId=\{deck\.id\} active="hands"/);
  assert.match(
    playtestPage,
    /<DeckToolsNav deckId=\{deck\.id\} active="playtest"/,
  );
  assert.match(navigation, /Builder/);
  assert.match(navigation, /Analysis/);
  assert.match(navigation, /Sample Hands/);
  assert.match(navigation, /Playtest/);
  assert.match(
    navigation,
    /\{ id: "hands", label: "Sample Hands", path: "\/hands", available: true \}/,
  );
  assert.match(
    navigation,
    /\{ id: "playtest", label: "Playtest", path: "\/playtest", available: true \}/,
  );
  assert.match(navigation, /aria-disabled="true"/);
  assert.match(navigation, /aria-current=/);
});

test("playtest route is visibility-safe, client-only, and reducer driven", () => {
  assert.match(playtestPage, /loadVisibleDeckSnapshot/);
  assert.match(playtestPage, /notFound\(\)/);
  assert.match(playtestPage, /<PlaytestSandbox\s+cards=\{deck\.cards\}/);
  assert.doesNotMatch(playtestPage, /prisma\./);
  assert.doesNotMatch(playtest, /fetch\(|action=|\/api\//);
  assert.match(playtest, /useReducer/);
  assert.match(playtest, /draggable/);
  assert.match(playtest, /onDragStart/);
  assert.match(playtest, /Card actions for/);
  assert.match(playtest, /Search library/);
  assert.match(playtest, /Next turn/);
  assert.match(playtest, /Undo/);
  assert.match(playtest, /Redo/);
  assert.match(playtestReducer, /type: "MOVE_CARD"/);
  assert.match(playtestReducer, /type: "SEARCH_LIBRARY"/);
  assert.match(playtestReducer, /type: "RESTART"/);
  assert.match(playtestReducer, /playtestHistoryReducer/);
});

test("analysis screen has interactive SVG and accessible table views", () => {
  assert.match(chart, /<svg/);
  assert.match(chart, /role="img"/);
  assert.match(chart, /role="button"/);
  assert.match(chart, /tabIndex=\{0\}/);
  assert.match(chart, /event\.key === "Enter"/);
  assert.match(chart, /Accessible curve table/);
  assert.match(chart, /aria-pressed=/);
  assert.match(chart, /Include commander/);
  assert.match(chart, /Select a chart bar or table row/);
  assert.match(analysisPage, /Sideboard and maybeboard/);
});

test("selected curve cards support compact, detailed, grid, and spoiler views", () => {
  assert.match(chart, /Compact text/);
  assert.match(chart, /Detailed table/);
  assert.match(chart, /Visual grid/);
  assert.match(chart, /Visual spoiler/);
  assert.match(chart, /Card view/);
  assert.match(chart, /getInventoryCardImagePair/);
  assert.match(chart, /function AnalysisCardImage/);
  assert.match(chart, /Show back face/);
  assert.match(chart, /CardManaCost/);
  assert.match(chart, /Compact curve cards/);
  assert.match(chart, /Preview \$\{curveCard\.cardName\}/);
  assert.match(chart, /onMouseEnter=/);
  assert.match(chart, /aria-label="Card preview"/);
});

test("mana value summary wording is consistent and visually compact", () => {
  assert.match(chart, /Average mana value/);
  assert.match(chart, /Median mana value/);
  assert.match(chart, /Total mana value/);
  assert.doesNotMatch(chart, /Average MV|Median MV/);
  assert.match(chart, /text-lg font-semibold text-stone-50/);
  assert.doesNotMatch(chart, /text-2xl font-semibold text-stone-50/);
});

test("sample hands route reuses the visibility-safe snapshot without writes", () => {
  assert.match(handsPage, /loadVisibleDeckSnapshot/);
  assert.match(handsPage, /notFound\(\)/);
  assert.match(handsPage, /<SampleHands cards=\{deck\.cards\}/);
  assert.match(handsPage, /Sideboard and/);
  assert.match(handsPage, /maybeboard\s+cards are excluded/);
  assert.doesNotMatch(handsPage, /prisma\./);
  assert.doesNotMatch(sampleHands, /fetch\(|action=|\/api\//);
});

test("sample hands expose seeded deals, London mulligans, drawing, and card faces", () => {
  assert.match(sampleHands, /createSampleHandState/);
  assert.match(sampleHands, /mulliganSampleHand/);
  assert.match(sampleHands, /keepSampleHand/);
  assert.match(sampleHands, /requiredMulliganBottomCount/);
  assert.match(sampleHands, /Draw another hand/);
  assert.match(sampleHands, /Draw card/);
  assert.match(sampleHands, /Deal seeded hand/);
  assert.match(sampleHands, /Select for bottom/);
  assert.match(sampleHands, /aria-pressed=/);
  assert.match(sampleHands, /Show back face/);
  assert.doesNotMatch(sampleHands, /Command zone/);
  assert.match(sampleHands, /Average spell mana value/);
  assert.match(sampleHands, /Expected lands/);
});
