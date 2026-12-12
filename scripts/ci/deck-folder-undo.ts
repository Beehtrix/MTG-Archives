import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { changeDeckFolder, lastDeckFolderChange, restoreDeckFolder } from "../../lib/deck-folder-undo";

const url = new URL(process.env.DATABASE_URL!);
assert.ok(["/inventory_delete_fixture", "/deck_folder_undo_fixture"].includes(url.pathname));
const db = new PrismaClient();
const owner = randomUUID(), admin = randomUUID();
const folder = (name: string, parentId: string | null = null) =>
  db.deckFolder.create({ data: { ownerUserId: owner, name, parentId, color: "blue", icon: "box", sortOrder: 7 } });
const deck = (name: string, folderId: string) => db.deck.create({ data: { ownerUserId: owner, name, folderId } });
const move = (id: string, parentId: string | null, actor = owner) =>
  db.$transaction(tx => changeDeckFolder(tx, actor, owner, id, { type: "move", parentId }));
const remove = (id: string) => db.$transaction(tx => changeDeckFolder(tx, owner, owner, id, { type: "delete" }));
const undo = (token: string, actor = owner, adminMode = false) =>
  db.$transaction(tx => restoreDeckFolder(tx, actor, adminMode, token));
const latest = async () => (await lastDeckFolderChange(db, owner, false)).token;
const getFolder = (id: string) => db.deckFolder.findUnique({ where: { id } });
const getDeck = (id: string) => db.deck.findUniqueOrThrow({ where: { id } });

async function run() {
  for (const id of [owner, admin]) {
    await db.player.create({ data: { id, name: id, displayName: id } });
    await db.user.create({ data: { id, username: id, displayName: id, playerId: id, passwordHash: "fixture", role: id === admin ? "ADMIN" : "PLAYER" } });
  }
  const home = await folder("Home"), dest = await folder("Destination"), original = await folder("League", home.id);
  const child = await folder("Rounds", original.id), nested = await folder("Season", child.id);
  const member = await deck("Original deck", original.id);
  const card = await db.deckCard.create({ data: { deckId: member.id, cardName: "Fixture", quantity: 7 } });
  await move(original.id, dest.id);
  const first = await latest();
  await move(original.id, dest.id);
  assert.equal(await latest(), first);
  await assert.rejects(undo(first, admin, true), /no longer available/);
  await db.deckFolder.update({ where: { id: home.id }, data: { parentId: original.id } });
  await assert.rejects(undo(first), /descendants/);
  await db.deckFolder.update({ where: { id: home.id }, data: { parentId: null } });
  await undo(first);
  assert.equal((await getFolder(original.id))?.parentId, home.id);

  await move(original.id, dest.id, admin);
  assert.equal(await lastDeckFolderChange(db, admin, false), undefined);
  const elevated = (await lastDeckFolderChange(db, admin, true)).token;
  await assert.rejects(undo(elevated, admin), /no longer available/);
  await undo(elevated, admin, true);

  const before = await getFolder(original.id);
  await remove(original.id);
  const receipt = await latest();
  assert.equal(await getFolder(original.id), null);
  assert.equal((await getDeck(member.id)).folderId, home.id);
  assert.equal((await getFolder(child.id))?.parentId, home.id);
  const independent = await deck("Added later", home.id);
  const clash = await folder(original.name, home.id);
  await assert.rejects(undo(receipt), /unique/);
  await db.deckFolder.delete({ where: { id: clash.id } });
  const trade = await db.trade.create({ data: { proposerPlayerId: owner, receiverPlayerId: admin, createdByUserId: owner,
    status: "PROPOSED", deckBundles: { create: { deckId: member.id, side: "PROPOSER", snapshotJson: {}, snapshotDigest: createHash("sha256").update("{}").digest("hex") } } } });
  await assert.rejects(undo(receipt), /reserved/);
  assert.equal(await getFolder(original.id), null);
  assert.equal((await getFolder(child.id))?.parentId, home.id);
  await db.trade.delete({ where: { id: trade.id } });
  const replay = await Promise.allSettled([undo(receipt), undo(receipt)]);
  assert.equal(replay.filter(result => result.status === "fulfilled").length, 1);
  assert.deepEqual(await getFolder(original.id), before);
  assert.equal((await getFolder(child.id))?.parentId, original.id);
  assert.equal((await getFolder(nested.id))?.parentId, child.id);
  assert.equal((await getDeck(member.id)).folderId, original.id);
  assert.equal((await getDeck(independent.id)).folderId, home.id);
  assert.deepEqual(await db.deckCard.findUnique({ where: { id: card.id } }), card);

  await remove(original.id);
  const stale = await latest();
  await db.deck.update({ where: { id: member.id }, data: { folderId: dest.id } });
  await assert.rejects(undo(stale), /changed/);
  assert.equal(await getFolder(original.id), null);
  assert.equal((await getFolder(child.id))?.parentId, home.id);
  const repeated = await folder("Repeated", home.id), namesake = await folder("Repeated", repeated.id);
  await remove(repeated.id);
  assert.equal((await getFolder(namesake.id))?.parentId, home.id);
  await undo(await latest());
  assert.deepEqual(await getFolder(repeated.id), repeated);
  assert.equal((await getFolder(namesake.id))?.parentId, repeated.id);
  const empty = await folder("Empty");
  await remove(empty.id);
  const emptyReceipt = await latest();
  await assert.rejects(undo(stale), /no longer available/);
  await undo(emptyReceipt);
  assert.deepEqual(await getFolder(empty.id), empty);
  await move(empty.id, dest.id);
  const expired = await latest();
  await db.$executeRaw`UPDATE "DeckFolderUndo" SET "expiresAt"=clock_timestamp() WHERE "actorId"=${owner}`;
  assert.equal(await lastDeckFolderChange(db, owner, false), undefined);
  await assert.rejects(undo(expired), /no longer available/);
  assert.equal((await getFolder(empty.id))?.parentId, dest.id);
  console.log("Deck folder undo passed move, delete, replay, expiry, authority, conflicts, reservations and membership conservation.");
}

async function main() {
  try {
    await run();
  } finally {
    try {
      await db.trade.deleteMany({ where: { createdByUserId: owner } });
      await db.deck.deleteMany({ where: { ownerUserId: owner } });
      await db.deckFolder.deleteMany({ where: { ownerUserId: owner } });
      await db.user.deleteMany({ where: { id: { in: [owner, admin] } } });
      await db.player.deleteMany({ where: { id: { in: [owner, admin] } } });
    } finally {
      await db.$disconnect();
    }
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
