import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { latestLocationParentMove, lockLocationForEdit, rememberLocationParent, undoLocationParent } from "../../lib/location-parent-undo";
import { updateLocation } from "../../lib/inventory-locations";

const db = new PrismaClient();
const target = new URL(process.env.DATABASE_URL!).pathname;
assert.ok(["/inventory_delete_fixture", "/location_parent_undo_fixture"].includes(target));
const owner = randomUUID(), other = randomUUID();
const account = { user: { id: owner }, playerId: owner, admin: false };
const viewer = { user: { id: other }, playerId: other, admin: false };
const admin = { ...viewer, admin: true };
const first = randomUUID(), second = randomUUID(), child = randomUUID(), leaf = randomUUID();
const named = (id: string) => db.inventoryLocation.findUniqueOrThrow({ where: { id } });
async function move(to: string | null, access = account) {
  return db.$transaction(async tx => {
    const before = await lockLocationForEdit(tx, child, access);
    const saved = await updateLocation(tx, { id: child, ownerPlayerId: owner,
      name: before.name, description: "Edited with move", parentLocationId: to });
    await rememberLocationParent(tx, access.user.id, before, saved);
  });
}
const undo = (token: string, access = account) => db.$transaction(tx => undoLocationParent(tx, access, token));
async function run() {
  for (const id of [owner, other]) {
    await db.player.create({ data: { id, name: id, displayName: id } });
    await db.user.create({ data: { id, username: id, displayName: id, playerId: id, passwordHash: "fixture" } });
  }
  for (const [id,parent] of [[first,null],[second,null],[child,first],[leaf,child]] as const) {
    await db.inventoryLocation.create({ data: { id, ownerPlayerId: owner, name: id, normalizedName: id, parentLocationId: parent } });
  }
  await assert.rejects(move(second, viewer), /unavailable/);
  await move(second);
  let receipt = await latestLocationParentMove(db, account);
  assert.ok(receipt.remainingMs>0 && receipt.remainingMs<=300000);
  assert.equal(await latestLocationParentMove(db, viewer), undefined);
  await assert.rejects(undo(receipt.token, viewer), /no longer available/);
  const replay = await Promise.allSettled([undo(receipt.token), undo(receipt.token)]);
  assert.equal(replay.filter(r => r.status === "fulfilled").length, 1);
  assert.equal((await named(child)).parentLocationId, first);
  assert.equal((await named(child)).description, "Edited with move");
  assert.equal((await named(leaf)).parentLocationId, child);

  await move(second, admin);
  const elevated = await latestLocationParentMove(db, admin);
  assert.equal(await latestLocationParentMove(db, viewer), undefined);
  await assert.rejects(undo(elevated.token, viewer), /no longer available/);
  await db.inventoryLocation.update({ where: { id: first }, data: { active: false } });
  await assert.rejects(undo(elevated.token, admin), /original parent/);
  await db.inventoryLocation.update({ where: { id: first }, data: { active: true, parentLocationId: child } });
  await assert.rejects(undo(elevated.token, admin), /original parent/);
  await db.inventoryLocation.update({ where: { id: first }, data: { parentLocationId: null } });
  const sameName = await db.inventoryLocation.create({ data: { ownerPlayerId: owner, name: child, normalizedName: child, parentLocationId: first } });
  await assert.rejects(undo(elevated.token, admin), /name already exists/);
  await db.inventoryLocation.delete({ where: { id: sameName.id } });
  await undo(elevated.token, admin);
  assert.equal((await named(child)).parentLocationId, first);
  await move(null);
  receipt = await latestLocationParentMove(db, account);
  await db.inventoryLocation.update({ where: { id: child }, data: { description: "Later edit", updatedAt: new Date(Date.now()+1000) } });
  await assert.rejects(undo(receipt.token), /changed after/);
  await move(first);
  const fromRoot = await latestLocationParentMove(db, account);
  await assert.rejects(undo(receipt.token), /no longer available/);
  await undo(fromRoot.token);
  assert.equal((await named(child)).parentLocationId, null);
  await move(first);
  const latest = await latestLocationParentMove(db, account);
  await db.$executeRaw`UPDATE "LocationParentUndo" SET "expiresAt"=clock_timestamp() WHERE "actorId"=${owner}`;
  await assert.rejects(undo(latest.token), /no longer available/);
  assert.equal((await named(child)).parentLocationId, first);
  assert.equal(await db.inventoryAuditLog.count({ where: { changedByUserId: { in: [owner,other] }, changeType: "location_parent_move_undone" } }), 3);
  console.log("Location hierarchy undo passed ownership, admin scope, expiry, replay, cycle, sibling name, stale edit and subtree checks.");
}
async function main() {
  try { await run(); } finally {
    try {
      await db.inventoryAuditLog.deleteMany({ where: { changedByUserId: { in: [owner,other] } } });
      let removed;
      do {
        removed = await db.inventoryLocation.deleteMany({ where: { ownerPlayerId: owner, childLocations: { none: {} } } });
      } while (removed.count > 0);
      await db.user.deleteMany({ where: { id: { in: [owner,other] } } });
      await db.player.deleteMany({ where: { id: { in: [owner,other] } } });
    } finally { await db.$disconnect(); }
  }
}
main().catch(error => {console.error(error);process.exitCode=1;});
