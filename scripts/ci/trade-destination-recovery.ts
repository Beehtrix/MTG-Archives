import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import Module from "node:module";
import path from "node:path";
import ts from "typescript";
import { PrismaClient, type User } from "@prisma/client";

const target = new URL(process.env.DATABASE_URL!);
assert.equal(target.hostname, "127.0.0.1");
assert(target.pathname === "/trade_stock_fixture" && process.env.GITHUB_ACTIONS === "true" ||
  target.pathname === "/trade_destination_fixture" && process.env.MTG_LOCAL_PILOT_TEST === "1");
const db = new PrismaClient();
const identity = new AsyncLocalStorage<User>();
const filename = path.resolve("app/trades/actions.ts");
const loaded = new Module(filename, module);
loaded.filename = filename;
loaded.paths = (Module as any)._nodeModulePaths(path.dirname(filename));
const requireOriginal = loaded.require.bind(loaded);
loaded.require = (id: string) => {
  if (id === "@/lib/prisma") return { prisma: db };
  if (id === "@/lib/auth") return { requireLogin: async () => identity.getStore(), getAccessScope: async () => ({ mode: "owner" }) };
  if (id === "next/cache") return { revalidatePath: () => {} };
  return requireOriginal(id);
};
(loaded as any)._compile(ts.transpileModule(readFileSync(filename, "utf8"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true },
}).outputText, filename);
const actions = loaded.exports;
const tag = randomUUID();
const people: User[] = [], locations: string[] = [], trades: string[] = [], lots: string[] = [];
const card = tag;
function submit(user: User, id: string, destination?: string, finish = false) {
  const form = new FormData();
  form.set("tradeId", id);
  if (destination) form.set("destinationLocationId", destination);
  if (finish) form.set("finishConfirmed", "1");
  return identity.run(user, () => actions.confirmPhysicalTrade(form)) as Promise<void>;
}
async function makeTrade() {
  const trade = await db.trade.create({ data: { proposerPlayerId: people[0].playerId!, receiverPlayerId: people[1].playerId!,
    offeredInventoryItemId: lots[0], requestedInventoryItemId: lots[1], createdByUserId: people[0].id,
    status: "ACCEPTED_PENDING_EXCHANGE" } });
  trades.push(trade.id);
  return trade.id;
}
async function run() {
  await db.card.create({ data: { id: card, scryfallId: tag, name: tag, typeLine: "Land", setCode: "tst", collectorNumber: "1", rarity: "common" } });
  for (let i=0; i<3; i++) {
    const id = tag+i;
    await db.player.create({ data: { id, name: id, displayName: id } });
    people.push(await db.user.create({ data: { id, username: id, displayName: id, playerId: id, passwordHash: "fixture" } }));
    locations.push((await db.inventoryLocation.create({ data: { ownerPlayerId: id, name: "Receiving", normalizedName: "receiving" } })).id);
    lots.push((await db.inventoryItem.create({ data: { cardId: card, currentOwnerId: id, originalOpenerId: id, quantity: 4,
      locationId: locations[i], condition: "NM", language: "EN", sourceType: "MANUAL" } })).id);
  }
  const id = await makeTrade();
  await submit(people[0], id, locations[0]);
  await db.inventoryLocation.update({ where: { id: locations[0] }, data: { active: false } });
  await submit(people[1], id, locations[1]);
  const saved = await db.trade.findUniqueOrThrow({ where: { id } });
  assert.equal(saved.status, "COMPLETED");
  const fallback = await db.inventoryLocation.findFirstOrThrow({ where: { ownerPlayerId: people[0].playerId!, normalizedName: "unassigned" } });
  assert.equal(saved.proposerDestinationLocationId, fallback.id);
  assert.equal(saved.receiverDestinationLocationId, locations[1]);
  const incoming = await db.inventoryItem.findMany({ where: { cardId: card, locationId: fallback.id } });
  assert.equal(incoming.length, 1);
  assert.equal(incoming[0].quantity, 1);
  assert.equal(incoming[0].originalOpenerId, people[1].playerId);
  const event = await db.tradeEvent.findFirstOrThrow({ where: { tradeId: id, eventType: "completed" } });
  assert.match(event.message ?? "", /Unassigned/);
  const total = () => db.inventoryItem.aggregate({ where: { cardId: card }, _sum: { quantity: true } }).then(r => r._sum.quantity);
  assert.equal(await total(), 12);

  // Pre-upgrade state: both confirmations exist, but no transfer happened.
  const legacy = await makeTrade();
  await db.trade.update({ where: { id: legacy }, data: { status: "PARTIALLY_COMMITTED", proposerCommittedAt: new Date(),
    receiverCommittedAt: new Date(), proposerDestinationLocationId: locations[0], receiverDestinationLocationId: locations[1] } });
  await assert.rejects(submit(people[2], legacy, undefined, true), /Only a participant/);
  const attempts = await Promise.allSettled(people.slice(0,2).map(actor => submit(actor, legacy, undefined, true)));
  assert.equal(attempts.filter(result => result.status === "fulfilled").length, 1);
  assert.equal(await db.tradeEvent.count({ where: { tradeId: legacy, eventType: "completed" } }), 1);
  assert.equal(await total(), 12);

  // A failure in the transfer rolls back the last confirmation and event too.
  const failed = await makeTrade();
  await submit(people[0], failed, fallback.id);
  await db.inventoryItem.update({ where: { id: lots[0] }, data: { quantity: 0 } });
  await assert.rejects(submit(people[1], failed, locations[1]), /no longer available/);
  const pending = await db.trade.findUniqueOrThrow({ where: { id: failed } });
  assert(pending.proposerCommittedAt);
  assert.equal(pending.receiverCommittedAt, null);
  assert.equal(await db.tradeEvent.count({ where: { tradeId: failed, eventType: "receiver_confirmed_physical_exchange" } }), 0);
  console.log("PASS: active destination preserved, unavailable destination replaced and reported, conservation, old double-confirmation recovery, participant scope, concurrent retry, final confirmation rollback.");
}
run().finally(async () => {
  try {
    await db.notificationDeliveryJob.deleteMany({ where: { sourceType: "trade.completed", sourceId: { in: trades } } });
    await db.inventoryAuditLog.deleteMany({ where: { tradeId: { in: trades } } });
    await db.tradeEvent.deleteMany({ where: { tradeId: { in: trades } } });
    await db.trade.deleteMany({ where: { id: { in: trades } } });
    await db.inventoryItem.deleteMany({ where: { cardId: card } });
    const owners = people.map(p => p.playerId!);
    await db.inventoryLocation.deleteMany({ where: { ownerPlayerId: { in: owners } } });
    await db.user.deleteMany({ where: { id: { in: people.map(p=>p.id) } } });
    await db.player.deleteMany({ where: { id: { in: owners } } });
    await db.card.deleteMany({ where: { id: card } });
  } finally { await db.$disconnect(); }
}).catch(error=>{console.error(error);process.exitCode=1;});
