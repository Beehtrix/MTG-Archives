import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { splitInventoryStack, updateInventoryStack } from "../../lib/inventory-locations";

const url = new URL(process.env.DATABASE_URL!);
assert.equal(url.hostname, "127.0.0.1");
assert.ok(["/stack_1105_fixture", "/inventory_delete_fixture"].includes(url.pathname));
const db = new PrismaClient();
const prefix = "stack-" + randomUUID();
const owner = prefix, peer = prefix + "-peer", card = prefix + "-card", source = prefix + "-source";
const otherCard = prefix + "-other-card", destination = prefix + "-destination";
const tradeId = prefix + "-trade", otherBox = prefix + "-box";
const lot = () => db.inventoryItem.findUniqueOrThrow({ where: { id: source } });
const quantity = async () => (await db.inventoryItem.aggregate({ where: { currentOwnerId: owner }, _sum: { quantity: true } }))._sum.quantity;
const target = { cardId: card, foilStatus: "NONFOIL", language: "EN", condition: "NM", locationId: owner, quantity: 5 };
async function overlap(first: () => Promise<unknown>, second: () => Promise<unknown>) {
  // Hold the source until two independent PostgreSQL backends are waiting.
  let locked!: () => void, release!: () => void;
  const entered = new Promise<void>(resolve => { locked = resolve; });
  const resume = new Promise<void>(resolve => { release = resolve; });
  const holder = db.$transaction(async tx => {
    await tx.$queryRaw`SELECT id FROM "InventoryItem" WHERE id=${source} FOR UPDATE`;
    locked(); await resume;
  }, { timeout: 20000 });
  await entered;
  const attempts = Promise.allSettled([first(), second()]);
  try {
    const deadline = Date.now() + 6000;
    for (;;) {
      const [row] = await db.$queryRaw<{count: number}[]>`SELECT count(*)::int AS count FROM pg_stat_activity
        WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%InventoryItem%'`;
      if (row.count >= 2) break;
      assert.ok(Date.now() < deadline, "two stock writers must overlap");
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  } finally { release(); await holder; }
  return attempts;
}

async function main() {
  for (const id of [owner, peer]) await db.player.create({ data: { id, name: id, displayName: id } });
  await db.user.create({ data: { id: owner, username: owner, displayName: owner, playerId: owner, passwordHash: "fixture" } });
  for (const id of [card, otherCard]) await db.card.create({ data: {
    id, scryfallId: id, name: id, typeLine: "Land", setCode: "tst", collectorNumber: "1", rarity: "common",
  } });
  for (const id of [owner, otherBox]) await db.inventoryLocation.create({ data: {
    id, name: id, normalizedName: id, ownerPlayerId: owner,
  } });
  const data = { currentOwnerId: owner, cardId: card, condition: "NM", locationId: owner };
  await db.inventoryItem.create({ data: { ...data, id: source, quantity: 5 } });
  await db.inventoryItem.create({ data: { ...data, id: destination, quantity: 1 } });
  await db.trade.create({ data: { id: tradeId, proposerPlayerId: owner, receiverPlayerId: peer, status: "PROPOSED",
    lines: { create: { inventoryItemId: source, quantity: 2, side: "PROPOSER", snapshotJson: { cardId: card } } } } });
  const input = async () => { const row = await lot(); return { actorUserId: owner, allowedOwnerId: owner,
    inventoryItemId: source, expectedQuantity: row.quantity, expectedUpdatedAt: row.updatedAt }; };
  const edit = async (patch: Partial<typeof target>) => updateInventoryStack(db, { ...await input(), target: { ...target, ...patch } });
  await assert.rejects(edit({ quantity: 1 }), /reserved/);
  await assert.rejects(edit({ cardId: otherCard }), /reserved/);
  await assert.rejects(edit({ foilStatus: "FOIL" }), /reserved/);
  await assert.rejects(splitInventoryStack(db, { ...await input(), target: { ...target, quantity: 4 } }), /reserved/);
  assert.equal((await edit({ quantity: 5 })).merged, false);
  assert.equal((await db.tradeLine.findFirstOrThrow({ where: { tradeId } })).inventoryItemId, source);
  const expected = await input();
  const split = () => splitInventoryStack(db, { ...expected, target: { ...target, quantity: 2 } });
  const results = await overlap(split, split);
  assert.equal(results.filter(result => result.status === "fulfilled").length, 1);
  assert.equal((await lot()).quantity, 3);
  assert.equal(await quantity(), 6);
  assert.equal((await db.inventoryItem.findUniqueOrThrow({ where: { id: destination } })).quantity, 3);
  await assert.rejects(updateInventoryStack(db, { ...expected, target }), /changed/);
  assert.equal(await quantity(), 6);
  assert.equal(await db.inventoryAuditLog.count({ where: { changedByUserId: owner } }), 3);
  const observed = await input();
  const editOrSplit = await overlap(
    () => updateInventoryStack(db, { ...observed, target: { ...target, quantity: 3, notes: "edited" } }),
    () => splitInventoryStack(db, { ...observed, target: { ...target, quantity: 1 } }),
  );
  assert.equal(editOrSplit.filter(result => result.status === "fulfilled").length, 1);
  assert.equal(await quantity(), 6);
  assert.ok((await lot()).quantity >= 2);
  await db.tradeLine.deleteMany({ where: { tradeId } });
  await db.trade.update({ where: { id: tradeId }, data: { offeredInventoryItemId: source } });
  await assert.rejects(edit({ cardId: otherCard }), /reserved/);
  await db.trade.update({ where: { id: tradeId }, data: { status: "CANCELLED" } });
  assert.equal((await edit({ quantity: (await lot()).quantity })).merged, true);
  assert.equal(await quantity(), 6);
  console.log("Modern and legacy reservations, stale forms, actual lock overlap, merge eligibility, audits and six-copy conservation passed.");
}

main().finally(async () => {
  await db.trade.deleteMany({ where: { id: tradeId } });
  await db.inventoryAuditLog.deleteMany({ where: { changedByUserId: owner } });
  await db.inventoryItem.deleteMany({ where: { currentOwnerId: owner } });
  await db.inventoryLocation.deleteMany({ where: { ownerPlayerId: owner } });
  await db.user.deleteMany({ where: { id: owner } });
  await db.player.deleteMany({ where: { id: { in: [owner, peer] } } });
  await db.card.deleteMany({ where: { id: { in: [card, otherCard] } } });
  await db.$disconnect();
}).catch(error => { console.error(error); process.exitCode = 1; });
