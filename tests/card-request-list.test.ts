import assert from "node:assert/strict";
import test from "node:test";
import {
  addToRequestList,
  issuesByKey,
  parseStoredRequestList,
  requestListStorageKey,
  requestListText,
  requestListTotals,
  requestPayload,
  requestTargetForRow,
  resolveIssue,
  serializeRequestList,
  setRequestQuantity,
} from "../lib/card-request-list";
import { mergeCardRequestLines } from "../lib/card-requests";

const bolt = { cardId: "bolt-m10", cardName: "Lightning Bolt", quantity: 3, setCode: "m10", collectorNumber: "146", foilStatus: "NONFOIL", displayMode: "exact" as const, imageSmall: "https://img/bolt.jpg" };
const foilBolt = { ...bolt, foilStatus: "FOIL", quantity: 1 };
const groupedBolt = { ...bolt, displayMode: "grouped" as const, printingCount: 4, quantity: 9 };

test("rows become exact printing, finish-specific or any-printing entries", () => {
  assert.deepEqual(requestTargetForRow(bolt), {
    key: "exact:bolt-m10:NONFOIL", cardId: "bolt-m10", finish: "NONFOIL", anyPrinting: false, max: 3,
    cardName: "Lightning Bolt", printing: "M10 #146 · Nonfoil", imageSmall: "https://img/bolt.jpg",
  });
  assert.equal(requestTargetForRow(foilBolt).key, "exact:bolt-m10:FOIL");
  const grouped = requestTargetForRow(groupedBolt);
  assert.deepEqual([grouped.key, grouped.finish, grouped.anyPrinting, grouped.printing], ["any:bolt-m10:", null, true, "Any printing (4 listed)"]);
  const mixed = requestTargetForRow({ ...bolt, rollupPrinting: true, locationBreakdown: [{ foilStatus: "NONFOIL" }, { foilStatus: "FOIL" }] });
  assert.deepEqual([mixed.finish, mixed.printing], [null, "M10 #146 · Any finish"]);
});

test("list keys match how the server merges lines, so problem positions line up", () => {
  for (const row of [bolt, foilBolt, groupedBolt]) {
    const items = addToRequestList([], row);
    const payload = requestPayload(items, "Alex", "", "", 0);
    assert.equal(mergeCardRequestLines(payload.lines as any).length, 1);
  }
  const items = [bolt, foilBolt, groupedBolt].reduce((list, row) => addToRequestList(list, row), [] as ReturnType<typeof addToRequestList>);
  assert.equal(mergeCardRequestLines(requestPayload(items, "Alex", "", "", 0).lines as any).length, 3);
});

test("adding again raises the quantity but never past the listed copies", () => {
  let items = addToRequestList([], bolt);
  items = addToRequestList(items, bolt);
  items = addToRequestList(items, bolt, 5);
  assert.deepEqual(items.map((item) => [item.key, item.quantity]), [["exact:bolt-m10:NONFOIL", 3]]);
  assert.deepEqual(addToRequestList([], { ...bolt, quantity: 0 }), []);
});

test("quantities step within 1 and the listed copies; zero removes the card", () => {
  let items = addToRequestList([], bolt);
  items = setRequestQuantity(items, items[0].key, 99);
  assert.equal(items[0].quantity, 3);
  items = setRequestQuantity(items, items[0].key, 0);
  assert.deepEqual(items, []);
});

test("totals count lines and copies", () => {
  const items = addToRequestList(addToRequestList([], bolt, 2), foilBolt);
  assert.deepEqual(requestListTotals(items), { lines: 2, cards: 3 });
});

test("saved lists survive a round trip and drop damaged entries", () => {
  const items = addToRequestList(addToRequestList([], bolt, 2), groupedBolt);
  assert.deepEqual(parseStoredRequestList(serializeRequestList(items)), items);
  assert.deepEqual(parseStoredRequestList("not json"), []);
  assert.deepEqual(parseStoredRequestList(null), []);
  const damaged = JSON.stringify({ items: [items[0], items[0], { key: "x" }, { ...items[1], quantity: 5000 }] });
  assert.deepEqual(parseStoredRequestList(damaged).map((item) => [item.key, item.quantity]), [
    ["exact:bolt-m10:NONFOIL", 2], ["any:bolt-m10:", 9],
  ]);
  assert.notEqual(requestListStorageKey("store"), requestListStorageKey("other"));
});

test("the payload sends only card choices and the guest's own words", () => {
  const items = addToRequestList(addToRequestList([], bolt, 2), groupedBolt);
  assert.deepEqual(requestPayload(items, "Alex", "Saturday", "", 42), {
    name: "Alex", note: "Saturday", website: "", startedAt: 42,
    lines: [
      { cardId: "bolt-m10", finish: "NONFOIL", anyPrinting: false, quantity: 2 },
      { cardId: "bolt-m10", finish: null, anyPrinting: true, quantity: 1 },
    ],
  });
});

test("server problems map to entries and their fixes lower or remove them", () => {
  let items = addToRequestList(addToRequestList([], bolt, 3), foilBolt);
  const issues = issuesByKey(items, [
    { position: 0, requested: 3, available: 1, reason: "not_enough" },
    { position: 1, requested: 1, available: 0, reason: "not_listed" },
    { position: 7, requested: 1, available: 0, reason: "not_listed" },
  ]);
  assert.deepEqual([...issues.keys()], ["exact:bolt-m10:NONFOIL", "exact:bolt-m10:FOIL"]);
  items = resolveIssue(items, "exact:bolt-m10:NONFOIL", issues.get("exact:bolt-m10:NONFOIL")!);
  assert.deepEqual([items[0].quantity, items[0].max], [1, 1]);
  items = resolveIssue(items, "exact:bolt-m10:FOIL", issues.get("exact:bolt-m10:FOIL")!);
  assert.equal(items.length, 1);
});

test("the copied list reads plainly", () => {
  const items = addToRequestList(addToRequestList([], bolt, 2), groupedBolt);
  assert.equal(requestListText(items), "2 Lightning Bolt — M10 #146 · Nonfoil\n1 Lightning Bolt — Any printing (4 listed)");
});

test("public rows request the catalog printing, not their display key", () => {
  const target = requestTargetForRow({ ...bolt, cardId: "public-global-exact-row|NONFOIL|NM|EN", requestCardId: "bolt-m10" });
  assert.deepEqual([target.key, target.cardId], ["exact:bolt-m10:NONFOIL", "bolt-m10"]);
  // A second row of the same printing in another condition joins the same entry.
  let items = addToRequestList([], { ...bolt, cardId: "row-nm", requestCardId: "bolt-m10", quantity: 1 });
  items = addToRequestList(items, { ...bolt, cardId: "row-lp", requestCardId: "bolt-m10", quantity: 2 });
  assert.deepEqual(items.map((item) => [item.cardId, item.quantity, item.max]), [["bolt-m10", 2, 2]]);
});
