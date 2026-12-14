import assert from "node:assert/strict";
import test from "node:test";
import {
  CARD_REQUEST_NOTIFICATION_CATEGORY,
  canMoveCardRequest,
  cardRequestCounts,
  cardRequestListText,
  cardRequestTab,
  notifyCardRequestReceived,
  setCardRequestStatus,
} from "../lib/card-request-inbox";
import { buildNotificationEmail, EMAIL_CATEGORIES } from "../lib/email-config";

function inbox(status: string | null) {
  const calls: Array<{ method: string; args: any }> = [];
  const db = {
    cardRequest: {
      findFirst: async (args: any) => { calls.push({ method: "findFirst", args }); return status ? { status } : null; },
      updateMany: async (args: any) => { calls.push({ method: "updateMany", args }); return { count: 1 }; },
      groupBy: async () => [{ status: "NEW", _count: { _all: 3 } }, { status: "DONE", _count: { _all: 1 } }],
    },
  };
  return { db: db as any, calls };
}

test("status moves are scoped to the owner and record when a request closes", async () => {
  const now = new Date("2026-12-13T20:00:00Z");
  const { db, calls } = inbox("NEW");
  assert.deepEqual(await setCardRequestStatus(db, "owner", "req", "DONE", now), { ok: true, status: "DONE" });
  assert.deepEqual(calls[0].args.where, { id: "req", ownerUserId: "owner" });
  assert.deepEqual(calls[1].args, { where: { id: "req", ownerUserId: "owner", status: "NEW" }, data: { status: "DONE", closedAt: now } });

  const reopen = inbox("DONE");
  await setCardRequestStatus(reopen.db, "owner", "req", "IN_PROGRESS", now);
  assert.equal(reopen.calls[1].args.data.closedAt, null);
});

test("another owner's request, a disallowed move or a concurrent change is refused", async () => {
  assert.deepEqual(await setCardRequestStatus(inbox(null).db, "intruder", "req", "DONE"), { ok: false, code: "missing" });
  const declined = inbox("DECLINED");
  assert.deepEqual(await setCardRequestStatus(declined.db, "owner", "req", "DONE"), { ok: false, code: "blocked" });
  assert.equal(declined.calls.some((call) => call.method === "updateMany"), false);
  const raced = inbox("NEW");
  raced.db.cardRequest.updateMany = async () => ({ count: 0 });
  assert.deepEqual(await setCardRequestStatus(raced.db, "owner", "req", "IN_PROGRESS"), { ok: false, code: "conflict" });
  assert.deepEqual(await setCardRequestStatus(inbox("DONE").db, "owner", "req", "DONE"), { ok: true, status: "DONE" });
});

test("allowed moves keep closed requests reopenable", () => {
  assert.equal(canMoveCardRequest("NEW", "IN_PROGRESS"), true);
  assert.equal(canMoveCardRequest("DONE", "IN_PROGRESS"), true);
  assert.equal(canMoveCardRequest("DECLINED", "NEW"), true);
  assert.equal(canMoveCardRequest("DONE", "DECLINED"), false);
});

test("tabs default to New and counts include empty statuses", async () => {
  assert.equal(cardRequestTab(undefined).status, "NEW");
  assert.equal(cardRequestTab("declined").status, "DECLINED");
  assert.equal(cardRequestTab("bogus").status, "NEW");
  assert.deepEqual(await cardRequestCounts(inbox("NEW").db, "owner"), { NEW: 3, IN_PROGRESS: 0, DONE: 1, DECLINED: 0 });
});

test("the request list reads as a Card Hunt list with exact printings and foil markers", () => {
  assert.equal(cardRequestListText([
    { quantity: 2, cardName: "Lightning Bolt", setCode: "m10", collectorNumber: "146", anyPrinting: false, finish: "NONFOIL" },
    { quantity: 1, cardName: "Lightning Bolt", setCode: "m10", collectorNumber: "146", anyPrinting: false, finish: "FOIL" },
    { quantity: 1, cardName: "Sol Ring", setCode: "c21", collectorNumber: "263", anyPrinting: false, finish: "ETCHED" },
    { quantity: 3, cardName: "Counterspell", setCode: "mh2", collectorNumber: "267", anyPrinting: true, finish: null },
  ]), "2 Lightning Bolt (M10) 146\n1 Lightning Bolt (M10) 146 *F*\n1 Sol Ring (C21) 263 *E*\n3 Counterspell");
});

test("a new request notifies the owner unless they turned the category off", async () => {
  const created: any[] = [];
  const tx = (inAppEnabled: boolean | null) => ({
    notificationPreference: {
      findUnique: async () => (inAppEnabled === null ? null : { inAppEnabled, emailEnabled: false }),
    },
    notification: { upsert: async (args: any) => { created.push(args.create); return { id: "n1", ...args.create }; } },
    notificationDeliveryJob: { create: async () => ({}) },
    user: { findUnique: async () => null },
  }) as any;
  const request = { id: "req-1", ownerUserId: "owner", reference: "K7P4-QX2M", guestName: "Alex", cardCount: 3 };
  await notifyCardRequestReceived(tx(null), request);
  assert.equal(created.length, 1);
  assert.equal(created[0].category, CARD_REQUEST_NOTIFICATION_CATEGORY);
  assert.equal(created[0].title, "Card request from Alex");
  assert.equal(created[0].message, "3 cards · reference K7P4-QX2M");
  assert.equal(created[0].href, "/card-requests/req-1");
  assert.deepEqual([created[0].sourceType, created[0].sourceId], ["card_request", "req-1"]);
  assert.equal(await notifyCardRequestReceived(tx(false), request), null);
  assert.equal(created.length, 1);
});

test("card request emails are a mail category and never include the guest's words", () => {
  assert.ok(EMAIL_CATEGORIES.includes("card_requests"));
  const mail = buildNotificationEmail("https://cards.example.com", "card_requests", "/card-requests/req-1");
  assert.equal(mail.subject, "MTG Archives card request");
  assert.match(mail.text, /https:\/\/cards\.example\.com\/card-requests\/req-1/);
  assert.doesNotMatch(mail.text + mail.html, /Alex|K7P4/);
});
