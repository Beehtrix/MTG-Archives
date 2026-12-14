import assert from "node:assert/strict";
import test from "node:test";
import { FoilStatus, InventoryLocationKind } from "@prisma/client";
import {
  ManualAddUndoRefused, manualAddReceiptId, manualAddUndoId, recordManualAdd, undoManualAdd,
} from "../lib/inventory-quick-add";
import {
  quickAddFinishMissing, quickAddLanguage, readQuickAddLocation,
} from "../lib/quick-add-client";
import { searchQuickAddNames, listQuickAddPrintings } from "../lib/quick-add-catalog";

const actor = { id: "user-1", playerId: "player-1" };
const requestId = "8b7f0c2e-3c1a-4b8e-9a51-1f2d3e4a5b6c";

function matches(item: any, where: any): boolean {
  return Object.entries(where).every(([key, value]: [string, any]) => {
    if (key === "AND") return value.every((part: any) => matches(item, part));
    if (value && typeof value === "object") {
      if (value.in) return value.in.includes(item[key]);
      if (value.gt !== undefined) return item[key] > value.gt;
    }
    return (item[key] ?? null) === value;
  });
}

function createDb(options: { items?: any[]; tradeLines?: any[] } = {}) {
  const locations = new Map<string, any>([
    ["box", { id: "box", ownerPlayerId: "player-1", name: "Box", kind: InventoryLocationKind.NORMAL, systemManaged: false, type: "Box", active: true }],
    ["shelf", { id: "shelf", ownerPlayerId: "player-1", name: "Shelf", kind: InventoryLocationKind.NORMAL, systemManaged: false, type: "Box", active: true }],
  ]);
  const items = new Map<string, any>((options.items ?? []).map(item => [item.id, {
    sourceType: "MANUAL", seasonCopy: null, notes: null, roundId: null, acquiredFromPullId: null, locationSection: null, ...item,
  }]));
  const audits = new Map<string, any>();
  let next = 1;
  const tx: any = {
    $executeRaw: async () => 0,
    $queryRaw: async () => [],
    card: { findUnique: async ({ where }: any) => where.id === "card-1" ? { id: "card-1", name: "Sol Ring", setCode: "ltc", collectorNumber: "314" } : null },
    inventoryLocation: {
      findFirst: async ({ where }: any) => {
        const location = locations.get(where.id);
        return location && location.ownerPlayerId === where.ownerPlayerId && location.active === where.active ? location : null;
      },
    },
    inventoryItem: {
      findFirst: async ({ where }: any) => {
        const found = [...items.values()].find(item => matches(item, where));
        return found ? { ...found } : null;
      },
      findUnique: async ({ where }: any) => {
        const item = items.get(where.id);
        return item ? { ...item, location: locations.get(item.locationId) ?? null } : null;
      },
      update: async ({ where, data }: any) => {
        const item = items.get(where.id);
        if (typeof data.quantity === "number") item.quantity = data.quantity;
        else if (data.quantity?.increment) item.quantity += data.quantity.increment;
        return { ...item };
      },
      create: async ({ data }: any) => {
        const item = { id: `new-${next++}`, seasonCopy: null, ...data };
        items.set(item.id, item);
        return { ...item };
      },
      delete: async ({ where }: any) => { items.delete(where.id); },
    },
    inventoryAuditLog: {
      findUnique: async ({ where }: any) => audits.get(where.id) ?? null,
      create: async ({ data }: any) => {
        const row = { id: data.id ?? `audit-${next++}`, ...data };
        audits.set(row.id, row);
        return row;
      },
    },
    tradeLine: { findMany: async () => options.tradeLines ?? [] },
    trade: { findMany: async () => [] },
  };
  const db: any = { $transaction: async (body: any) => body(tx) };
  return { db, items, audits };
}

const addInput = { requestId, cardId: "card-1", locationId: "box", quantity: 1, foilStatus: FoilStatus.NONFOIL, condition: "NM", language: "EN" };

test("a quick add saves one copy and a retried request is recorded once", async () => {
  const { db, items, audits } = createDb();
  const first = await recordManualAdd(db, actor, addInput);
  assert.equal(first.replay, false);
  assert.equal(first.afterQuantity, 1);
  const retry = await recordManualAdd(db, actor, addInput);
  assert.equal(retry.replay, true);
  assert.equal(retry.itemId, first.itemId);
  assert.equal(items.get(first.itemId!)!.quantity, 1);
  assert.equal(audits.get(manualAddReceiptId(actor.id, requestId)).changeType, "inventory_added");
});

test("undo removes only the copies that addition merged into an existing stack", async () => {
  const { db, items, audits } = createDb({ items: [{
    id: "stack", currentOwnerId: "player-1", originalOpenerId: "player-1", cardId: "card-1", quantity: 3,
    foil: false, foilStatus: FoilStatus.NONFOIL, condition: "NM", language: "EN", locationId: "box",
  }] });
  await recordManualAdd(db, actor, { ...addInput, quantity: 2 });
  assert.equal(items.get("stack").quantity, 5);
  const result = await undoManualAdd(db, actor, requestId);
  assert.deepEqual(result, { replay: false, remaining: 3 });
  assert.equal(items.get("stack").quantity, 3);
  const undoAudit = audits.get(manualAddUndoId(actor.id, requestId));
  assert.equal(undoAudit.changeType, "quantity_adjusted");
  assert.equal(undoAudit.afterJson.quantityRemoved, 2);
  assert.deepEqual(await undoManualAdd(db, actor, requestId), { replay: true, remaining: null });
  assert.equal(items.get("stack").quantity, 3);
});

test("undo deletes a stack that the addition created", async () => {
  const { db, items } = createDb();
  const added = await recordManualAdd(db, actor, addInput);
  assert.deepEqual(await undoManualAdd(db, actor, requestId), { replay: false, remaining: 0 });
  assert.equal(items.has(added.itemId!), false);
});

test("undo refuses after the copies were moved, reserved, or belong to someone else", async () => {
  const moved = createDb();
  const added = await recordManualAdd(moved.db, actor, addInput);
  moved.items.get(added.itemId!).locationId = "shelf";
  await assert.rejects(undoManualAdd(moved.db, actor, requestId), /moved/);
  assert.equal(moved.items.get(added.itemId!).quantity, 1);

  const reserved = createDb();
  const kept = await recordManualAdd(reserved.db, actor, addInput);
  const reservedDb = createDb({ tradeLines: [{ inventoryItemId: kept.itemId, quantity: 1 }] });
  reservedDb.items.set(kept.itemId!, reserved.items.get(kept.itemId!));
  for (const [id, row] of reserved.audits) reservedDb.audits.set(id, row);
  await assert.rejects(undoManualAdd(reservedDb.db, actor, requestId), /reserved in an active trade/);

  const other = createDb();
  await recordManualAdd(other.db, actor, addInput);
  await assert.rejects(undoManualAdd(other.db, { id: "user-2", playerId: "player-2" }, requestId), ManualAddUndoRefused);
});

test("finish, language and remembered-location helpers", () => {
  assert.equal(quickAddFinishMissing(["nonfoil", "foil"], FoilStatus.FOIL), null);
  assert.deepEqual(quickAddFinishMissing(["nonfoil"], FoilStatus.FOIL), [FoilStatus.NONFOIL]);
  assert.equal(quickAddFinishMissing([], FoilStatus.ETCHED), null);
  assert.equal(quickAddLanguage("", "en"), "EN");
  assert.equal(quickAddLanguage("", "ja"), "JA");
  assert.equal(quickAddLanguage("de", "ja"), "DE");
  const locations = [{ id: "box" }];
  assert.deepEqual(readQuickAddLocation('{"locationId":"box","section":"A"}', locations), { locationId: "box", section: "A" });
  assert.deepEqual(readQuickAddLocation('{"locationId":"gone"}', locations), { locationId: "", section: "" });
  assert.deepEqual(readQuickAddLocation("not json", locations), { locationId: "", section: "" });
});

test("name search needs two characters, escapes wildcards and returns paper printings newest first", async () => {
  const queries: any[] = [];
  const db: any = {
    $queryRaw: async (sql: any) => { queries.push(sql); return [{ name: "Sol Ring", printings: 40 }]; },
    card: { findMany: async (args: any) => { queries.push(args); return [{
      id: "c", name: "Sol Ring", setCode: "ltc", setName: "LotR Commander", collectorNumber: "314", rarity: "uncommon",
      lang: "en", imageUri: null, finishes: ["nonfoil", 7], releasedAt: new Date("2023-06-23"),
    }]; } },
  };
  assert.deepEqual(await searchQuickAddNames(db, " s "), []);
  assert.deepEqual(await searchQuickAddNames(db, "50%_ring"), [{ name: "Sol Ring", printings: 40 }]);
  assert.ok(queries[0].values.includes("%50\\%\\_ring%"));
  const printings = await listQuickAddPrintings(db, "Sol Ring");
  assert.deepEqual(queries[1].where.OR, [{ digital: false }, { digital: null }]);
  assert.equal(queries[1].orderBy[0].releasedAt, "desc");
  assert.deepEqual(printings[0].finishes, ["nonfoil"]);
  assert.equal(printings[0].releasedAt, "2023-06-23");
});
