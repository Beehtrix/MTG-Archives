import assert from "node:assert/strict";
import test from "node:test";
import { Prisma } from "@prisma/client";
import {
  CARD_REQUEST_LIMITS,
  cardRequestClientAddress,
  evaluateCardRequestLines,
  mergeCardRequestLines,
  newCardRequestReference,
  purgeExpiredCardRequestData,
  submitCardRequest,
  throttleKey,
} from "../lib/card-requests";

const NOW = Date.UTC(2026, 11, 13, 18, 30);
const bolt = { id: "bolt-m10", name: "Lightning Bolt", oracleId: "bolt", setCode: "m10", collectorNumber: "146" };
const boltOther = { id: "bolt-2x2", name: "Lightning Bolt", oracleId: "bolt", setCode: "2x2", collectorNumber: "117" };
const ring = { id: "ring-c21", name: "Sol Ring", oracleId: "ring", setCode: "c21", collectorNumber: "263" };

function stockRow(card: typeof bolt, foilStatus: "NONFOIL" | "FOIL" | "ETCHED", quantity: number) {
  return { cardId: card.id, foilStatus, quantity, card: { name: card.name, oracleId: card.oracleId } } as const;
}

type Options = {
  owner?: Record<string, unknown> | null;
  stock?: ReturnType<typeof stockRow>[];
  openNew?: number;
  throttleCounts?: number[];
  duplicateReferences?: number;
};

function database(options: Options = {}) {
  const calls: Array<{ model: string; method: string; query: any }> = [];
  const throttleCounts = [...(options.throttleCounts ?? [])];
  let duplicates = options.duplicateReferences ?? 0;
  const created: any[] = [];
  const record = (model: string, method: string, result: (query: any) => any) => async (query: any) => {
    calls.push({ model, method, query });
    return result(query);
  };
  const db: any = {
    $transaction: async (fn: (tx: unknown) => unknown) => fn(db),
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      calls.push({ model: "throttle", method: "upsert", query: { sql: strings.join("?"), values } });
      return [{ count: throttleCounts.length ? throttleCounts.shift()! : 1 }];
    },
    user: {
      findUnique: record("user", "findUnique", () =>
        options.owner === null
          ? null
          : { id: "owner-user", isActive: true, playerId: "owner-player", publicCardRequestsEnabled: true, ...options.owner },
      ),
    },
    card: {
      findMany: record("card", "findMany", (query) =>
        [bolt, boltOther, ring].filter((card) => query.where.id.in.includes(card.id)),
      ),
    },
    inventoryItem: { findMany: record("inventoryItem", "findMany", () => options.stock ?? []) },
    cardRequest: {
      count: record("cardRequest", "count", () => options.openNew ?? 0),
      create: record("cardRequest", "create", (query) => {
        if (duplicates > 0) {
          duplicates -= 1;
          throw new Prisma.PrismaClientKnownRequestError("duplicate", { code: "P2002", clientVersion: "test" });
        }
        created.push(query.data);
        return { id: "request-1" };
      }),
      updateMany: record("cardRequest", "updateMany", () => ({ count: 0 })),
    },
    publicSubmissionThrottle: { deleteMany: record("throttle", "deleteMany", () => ({ count: 0 })) },
  };
  return { db: db as any, calls, created };
}

function body(overrides: Record<string, unknown> = {}) {
  return {
    name: "  Alex  ",
    note: "Pickup Saturday",
    startedAt: NOW - 60_000,
    lines: [{ cardId: bolt.id, finish: "NONFOIL", quantity: 2 }],
    ...overrides,
  };
}

test("a valid request is saved with the snapshot the guest saw and no hold", async () => {
  const { db, created, calls } = database({ stock: [stockRow(bolt, "NONFOIL", 3), stockRow(bolt, "FOIL", 1)] });
  const outcome = await submitCardRequest(db, { username: "store", body: body(), clientAddress: "203.0.113.9", now: NOW });
  assert.equal(outcome.ok, true);
  assert.match((outcome as any).reference, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(created.length, 1);
  assert.equal(created[0].guestName, "Alex");
  assert.equal(created[0].note, "Pickup Saturday");
  assert.equal(created[0].cardCount, 2);
  assert.deepEqual(created[0].lines.create, [{
    position: 0, cardId: bolt.id, anyPrinting: false, finish: "NONFOIL", quantity: 2,
    cardName: "Lightning Bolt", setCode: "m10", collectorNumber: "146", availableAtSubmit: 3,
  }]);
  // Nothing touches inventory rows beyond reading public stock.
  assert.deepEqual(calls.filter((call) => call.model === "inventoryItem").map((call) => call.method), ["findMany"]);
});

test("the owner is notified inside the same transaction as the saved request", async () => {
  const { db, created } = database({ stock: [stockRow(bolt, "NONFOIL", 3)] });
  const notified: unknown[] = [];
  const outcome = await submitCardRequest(db, {
    username: "store", body: body(), clientAddress: null, now: NOW,
    notify: async (tx, request) => { assert.equal(tx, db); notified.push(request); },
  });
  assert.equal(outcome.ok, true);
  assert.deepEqual(notified, [{ id: "request-1", ownerUserId: "owner-user", reference: (outcome as any).reference, guestName: "Alex", cardCount: 2 }]);
  assert.equal(created.length, 1);

  const failing = database({ stock: [stockRow(bolt, "NONFOIL", 3)] });
  await assert.rejects(submitCardRequest(failing.db, {
    username: "store", body: body(), clientAddress: null, now: NOW,
    notify: async () => { throw new Error("notification failed"); },
  }), /notification failed/);
});

test("stock is read only from the owner's public cards", async () => {
  const { db, calls } = database({ stock: [stockRow(bolt, "NONFOIL", 3)] });
  await submitCardRequest(db, { username: "store", body: body(), clientAddress: null, now: NOW });
  const where = calls.find((call) => call.model === "inventoryItem")!.query.where;
  const serialized = JSON.stringify(where);
  assert.match(serialized, /"owner-player"/);
  assert.match(serialized, /"visibility"/);
  assert.match(serialized, /"quantity":\{"gt":0\}/);
});

test("requests are refused when the owner has not turned them on, or the link is unknown", async () => {
  const off = database({ owner: { publicCardRequestsEnabled: false } });
  const result = await submitCardRequest(off.db, { username: "store", body: body(), clientAddress: "203.0.113.9", now: NOW });
  assert.deepEqual([result.ok, (result as any).status, (result as any).code], [false, 403, "not_accepting"]);
  assert.equal(off.calls.some((call) => call.model === "throttle" || call.model === "inventoryItem"), false);

  for (const owner of [null, { isActive: false }, { playerId: null }]) {
    const missing = database({ owner });
    const outcome = await submitCardRequest(missing.db, { username: "nobody", body: body(), clientAddress: null, now: NOW });
    assert.equal((outcome as any).status, 404);
  }
});

test("quantities beyond public stock and unlisted cards are explained per line", async () => {
  const { db, created } = database({ stock: [stockRow(bolt, "NONFOIL", 1)] });
  const outcome = await submitCardRequest(db, {
    username: "store",
    body: body({ lines: [
      { cardId: bolt.id, finish: "NONFOIL", quantity: 2 },
      { cardId: ring.id, finish: null, quantity: 1 },
      { cardId: "missing-card", quantity: 1 },
    ] }),
    clientAddress: null,
    now: NOW,
  });
  assert.equal(outcome.ok, false);
  assert.equal((outcome as any).status, 409);
  assert.equal((outcome as any).error, "3 cards in your request are no longer available in those quantities.");
  assert.deepEqual((outcome as any).issues.map((issue: any) => [issue.position, issue.reason, issue.available]), [
    [0, "not_enough", 1], [1, "not_listed", 0], [2, "not_listed", 0],
  ]);
  assert.equal(created.length, 0);
});

test("any-printing lines count every public printing of the card", () => {
  const lines = mergeCardRequestLines([{ cardId: bolt.id, finish: "FOIL", anyPrinting: true, quantity: 3 }]);
  const { evaluated, issues } = evaluateCardRequestLines(lines, [bolt, boltOther], [
    stockRow(bolt, "NONFOIL", 1), stockRow(boltOther as any, "FOIL", 2), stockRow(ring as any, "NONFOIL", 9),
  ]);
  assert.deepEqual(issues, []);
  assert.equal(evaluated[0].available, 3);
  assert.equal(evaluated[0].line.finish, null);
});

test("finish-specific lines ignore other finishes; no finish accepts any", () => {
  const stock = [stockRow(bolt, "NONFOIL", 2), stockRow(bolt, "FOIL", 1)];
  const exact = evaluateCardRequestLines([{ cardId: bolt.id, finish: "FOIL", anyPrinting: false, quantity: 2 }], [bolt], stock);
  assert.deepEqual(exact.issues.map((issue) => [issue.reason, issue.available]), [["not_enough", 1]]);
  const any = evaluateCardRequestLines([{ cardId: bolt.id, finish: null, anyPrinting: false, quantity: 3 }], [bolt], stock);
  assert.deepEqual(any.issues, []);
});

test("repeated cards merge into one line with the combined quantity", () => {
  assert.deepEqual(mergeCardRequestLines([
    { cardId: bolt.id, finish: "NONFOIL", anyPrinting: false, quantity: 1 },
    { cardId: bolt.id, finish: "FOIL", anyPrinting: false, quantity: 1 },
    { cardId: bolt.id, finish: "NONFOIL", anyPrinting: false, quantity: 2 },
    { cardId: bolt.id, finish: "FOIL", anyPrinting: true, quantity: 1 },
    { cardId: bolt.id, finish: null, anyPrinting: true, quantity: 998 },
  ]), [
    { cardId: bolt.id, finish: "NONFOIL", anyPrinting: false, quantity: 3 },
    { cardId: bolt.id, finish: "FOIL", anyPrinting: false, quantity: 1 },
    { cardId: bolt.id, finish: null, anyPrinting: true, quantity: CARD_REQUEST_LIMITS.maxQuantity },
  ]);
});

test("validation explains missing names, empty lists, oversized lists and bad quantities", async () => {
  const cases: Array<[Record<string, unknown>, RegExp]> = [
    [{ name: "   " }, /Enter your name/],
    [{ name: "x".repeat(81) }, /at most 80 characters/],
    [{ lines: [] }, /Add at least one card/],
    [{ lines: Array.from({ length: 201 }, (_, index) => ({ cardId: `card-${index}`, quantity: 1 })) }, /at most 200 different cards/],
    [{ lines: [{ cardId: bolt.id, quantity: 0 }] }, /at least 1/],
    [{ lines: [{ cardId: bolt.id, quantity: 1.5 }] }, /whole numbers/],
    [{ note: "n".repeat(1001) }, /at most 1000 characters/],
    [{ extra: true }, /./],
  ];
  for (const [overrides, message] of cases) {
    const { db, calls } = database();
    const outcome = await submitCardRequest(db, { username: "store", body: body(overrides), clientAddress: null, now: NOW });
    assert.equal((outcome as any).status, 400, JSON.stringify(overrides).slice(0, 60));
    assert.match((outcome as any).error, message);
    assert.equal(calls.length, 0);
  }
});

test("names lose control characters and the note keeps its line breaks", async () => {
  const { db, created } = database({ stock: [stockRow(bolt, "NONFOIL", 3)] });
  await submitCardRequest(db, {
    username: "store",
    body: body({ name: "Al\u0000ex\n Smith", note: "line one\r\nline two\u0007" }),
    clientAddress: null,
    now: NOW,
  });
  assert.equal(created[0].guestName, "Al ex Smith");
  assert.equal(created[0].note, "line one\nline two");
});

test("bot traps reject filled honeypots and instant submissions before any lookup", async () => {
  for (const overrides of [{ website: "spam.example" }, { startedAt: NOW - 500 }]) {
    const { db, calls } = database();
    const outcome = await submitCardRequest(db, { username: "store", body: body(overrides), clientAddress: null, now: NOW });
    assert.equal((outcome as any).status, 400);
    assert.equal(calls.length, 0);
  }
});

test("hourly limits apply per client and per owner, and open requests are capped", async () => {
  const client = database({ throttleCounts: [CARD_REQUEST_LIMITS.perClientPerHour + 1] });
  const limited = await submitCardRequest(client.db, { username: "store", body: body(), clientAddress: "203.0.113.9", now: NOW });
  assert.deepEqual([(limited as any).status, (limited as any).code], [429, "rate_limited"]);
  const throttleSql = client.calls.find((call) => call.model === "throttle")!.query;
  assert.equal(throttleSql.values.some((value: unknown) => String(value).includes("203.0.113.9")), false);

  const owner = database({ throttleCounts: [1, CARD_REQUEST_LIMITS.perOwnerPerHour + 1] });
  const busy = await submitCardRequest(owner.db, { username: "store", body: body(), clientAddress: "203.0.113.9", now: NOW });
  assert.deepEqual([(busy as any).status, (busy as any).code], [429, "owner_busy"]);

  const full = database({ openNew: CARD_REQUEST_LIMITS.maxOpenNewPerOwner, stock: [stockRow(bolt, "NONFOIL", 3)] });
  const capped = await submitCardRequest(full.db, { username: "store", body: body(), clientAddress: null, now: NOW });
  assert.deepEqual([(capped as any).status, (capped as any).code], [429, "owner_busy"]);
  assert.equal(full.calls.some((call) => call.model === "inventoryItem"), false);
});

test("a reference collision retries with a new code", async () => {
  const { db, created } = database({ stock: [stockRow(bolt, "NONFOIL", 3)], duplicateReferences: 2 });
  const outcome = await submitCardRequest(db, { username: "store", body: body(), clientAddress: null, now: NOW });
  assert.equal(outcome.ok, true);
  assert.equal(created.length, 1);
});

test("throttle keys hide the address and change each hour", () => {
  const first = throttleKey("card-request-client", "203.0.113.9", 0);
  assert.doesNotMatch(first, /203/);
  assert.equal(first, throttleKey("card-request-client", "203.0.113.9", 0));
  assert.notEqual(first, throttleKey("card-request-client", "203.0.113.9", 3_600_000));
  assert.notEqual(first, throttleKey("card-request-client", "203.0.113.10", 0));
});

test("the client address is read from the trusted end of the forwarding chain", () => {
  const headers = new Headers({ "x-forwarded-for": "10.0.0.1, 198.51.100.7, 172.18.0.1" });
  assert.equal(cardRequestClientAddress(headers, 1), "172.18.0.1");
  assert.equal(cardRequestClientAddress(headers, 2), "198.51.100.7");
  assert.equal(cardRequestClientAddress(headers, 9), "10.0.0.1");
  assert.equal(cardRequestClientAddress(headers, 0), "172.18.0.1");
  assert.equal(cardRequestClientAddress(new Headers(), 1), null);
});

test("references avoid look-alike characters", () => {
  for (let index = 0; index < 200; index += 1)
    assert.match(newCardRequestReference(), /^[A-HJKMNP-TV-Z2-9]{4}-[A-HJKMNP-TV-Z2-9]{4}$/);
});

test("guest details are erased 90 days after a request closes", async () => {
  const { db, calls } = database();
  await purgeExpiredCardRequestData(db, NOW);
  const update = calls.find((call) => call.method === "updateMany")!.query;
  assert.deepEqual(update.data, { guestName: null, note: null });
  assert.deepEqual(update.where.status, { in: ["DONE", "DECLINED"] });
  assert.equal(update.where.closedAt.lt.getTime(), NOW - 90 * 24 * 60 * 60 * 1000);
  assert.ok(calls.some((call) => call.method === "deleteMany"));
});
