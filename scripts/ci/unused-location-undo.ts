import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { deleteLocationWithUndo, latestDeletedLocation, restoreUnusedLocation } from "../../lib/unused-location-undo";

const target = new URL(process.env.DATABASE_URL!);
assert(["localhost", "127.0.0.1"].includes(target.hostname));
assert(["/inventory_delete_fixture", "/unused_location_undo_fixture"].includes(target.pathname));
const db = new PrismaClient();
const owner = randomUUID(), viewer = randomUUID(), original = randomUUID(), parent = randomUUID(), card = randomUUID();
const league = randomUUID(), trade = randomUUID(), scan = randomUUID();
const access = { actorId: owner, playerId: owner, admin: false };
const visitor = { actorId: viewer, playerId: viewer, admin: false };
const admin = { ...visitor, admin: true };
const remove = (who = access) => db.$transaction(tx => deleteLocationWithUndo(tx, who, original));
const restore = (token: string, who = access) => db.$transaction(tx => restoreUnusedLocation(tx, who, token));
const find = () => db.inventoryLocation.findUnique({ where: { id: original } });
const receipt = async (who = access) => (await latestDeletedLocation(db, who))!.token;

async function run() {
  for (const id of [owner, viewer]) {
    await db.player.create({ data: { id, name: id, displayName: id } });
    await db.user.create({ data: { id, username: id, displayName: id, role: id === viewer ? "ADMIN" : "PLAYER", playerId: id, passwordHash: "fixture" } });
  }
  await db.inventoryLocation.create({ data: { id: parent, ownerPlayerId: owner, name: parent, normalizedName: parent } });
  await db.inventoryLocation.create({ data: { id: original, ownerPlayerId: owner, parentLocationId: parent,
    name: original, normalizedName: original, description: "Original description", visibility: "PRIVATE" } });
  await db.card.create({ data: { id: card, scryfallId: card, name: card, typeLine: "Land", setCode: "tst", collectorNumber: "1", rarity: "common" } });
  const lot = await db.inventoryItem.create({ data: { cardId: card, currentOwnerId: owner, originalOpenerId: owner,
    quantity: 1, locationId: original, condition: "NM", language: "EN", sourceType: "MANUAL" } });
  await assert.rejects(remove(), /contains inventory/);
  await db.inventoryItem.update({ where: { id: lot.id }, data: { quantity: 0 } });
  const child = await db.inventoryLocation.create({ data: { ownerPlayerId: owner, name: "Child", normalizedName: "child", parentLocationId: original } });
  await assert.rejects(remove(), /sub-locations/);
  await db.inventoryLocation.delete({ where: { id: child.id } });
  await db.trade.create({ data: { id: trade, proposerPlayerId: owner, receiverPlayerId: viewer, proposerDestinationLocationId: original } });
  await db.acquisitionSession.create({ data: { id: scan, createdByUserId: owner, ownerPlayerId: owner, locationId: original,
    section: "default", requestKey: scan, requestPayload: "{}", placement: {}, policy: {} } });
  await db.commanderLeague.create({ data: { id: league, name: league, slug: league, year: 2026, createdByUserId: owner } });
  await db.commanderLeagueLocation.create({ data: { leagueId: league, locationId: original } });
  await assert.rejects(remove(visitor), /unavailable/);
  const before = await find();
  await remove();
  assert.equal(await find(), null);
  assert.equal((await db.acquisitionSession.findUniqueOrThrow({ where: { id: scan } })).locationId, null);
  assert.equal(await latestDeletedLocation(db, visitor), null);
  const token = await receipt();
  await assert.rejects(restore(token, visitor), /available/);
  const duplicate = await db.inventoryLocation.create({ data: { ownerPlayerId: owner, parentLocationId: parent, name: original, normalizedName: original } });
  await assert.rejects(restore(token), /original name/);
  await db.inventoryLocation.delete({ where: { id: duplicate.id } });
  await db.inventoryLocation.update({ where: { id: parent }, data: { active: false } });
  await assert.rejects(restore(token), /parent/);
  await db.inventoryLocation.update({ where: { id: parent }, data: { active: true } });
  const attempts = await Promise.allSettled([restore(token), restore(token)]);
  assert.equal(attempts.filter(result => result.status === "fulfilled").length, 1);
  const after = await find();
  assert(after && before);
  assert.equal(after.id, before.id);
  assert.equal(after.description, before.description);
  assert.equal(after.visibility, before.visibility);
  assert.equal(after.parentLocationId, parent);
  assert.equal(after.createdAt.toISOString(), before.createdAt.toISOString());
  assert.equal((await db.inventoryItem.findUniqueOrThrow({ where: { id: lot.id } })).locationId, original);
  assert.equal((await db.trade.findUniqueOrThrow({ where: { id: trade } })).proposerDestinationLocationId, original);
  assert.equal((await db.acquisitionSession.findUniqueOrThrow({ where: { id: scan } })).locationId, original);
  assert.equal(await db.commanderLeagueLocation.count({ where: { leagueId: league, locationId: original } }), 1);
  assert.equal(await db.inventoryAuditLog.count({ where: { changedByUserId: owner, changeType: "location_delete_undone" } }), 1);

  await remove(admin);
  const adminToken = await receipt(admin);
  assert.equal(await latestDeletedLocation(db, visitor), null);
  await assert.rejects(restore(adminToken, visitor), /available/);
  await restore(adminToken, admin);
  assert.equal((await find())?.id, original);
  await remove(admin);
  const conflict = await receipt(admin);
  const member = await db.commanderLeagueMember.create({ data: { userId: viewer, leagueId: league } });
  await assert.rejects(restore(conflict, admin), /changed/);
  assert.equal(await find(), null);
  await db.commanderLeagueMember.delete({ where: { id: member.id } });
  await db.trade.update({ where: { id: trade }, data: { message: "Changed since deletion" } });
  await assert.rejects(restore(conflict, admin), /changed/);
  assert.equal(await find(), null);
  assert.equal((await db.inventoryItem.findUniqueOrThrow({ where: { id: lot.id } })).locationId, null);
  await db.$executeRaw`UPDATE "UnusedLocationUndo" SET "expiresAt"=clock_timestamp() WHERE "actorId"=${viewer}`;
  await assert.rejects(restore(conflict, admin), /available/);
  console.log("PASS unused location restore, all four link types, concurrent replay, scope, stale reference rollback, conflicts and expiry.");
}
run().finally(async () => {
  try {
    await db.acquisitionSession.deleteMany({ where: { id: scan } });
    await db.trade.deleteMany({ where: { id: trade } });
    await db.commanderLeague.deleteMany({ where: { id: league } });
    await db.inventoryItem.deleteMany({ where: { cardId: card } });
    await db.card.deleteMany({ where: { id: card } });
    await db.inventoryAuditLog.deleteMany({ where: { changedByUserId: { in: [owner, viewer] } } });
    let count: number;
    do {
      ({ count } = await db.inventoryLocation.deleteMany({ where: { ownerPlayerId: owner, childLocations: { none: {} } } }));
    } while (count);
    await db.user.deleteMany({ where: { id: { in: [owner, viewer] } } });
    await db.player.deleteMany({ where: { id: { in: [owner, viewer] } } });
  } finally { await db.$disconnect(); }
}).catch(error => { console.error(error); process.exitCode = 1; });
