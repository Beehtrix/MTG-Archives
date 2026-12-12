import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { captureDeckList, DeckUndoConflict, restoreDeckList } from "../../lib/deck-list-undo";
import { lockWritableDeck } from "../../lib/deck-write-fence";

const url = new URL(process.env.DATABASE_URL!);
assert.equal(url.hostname, "127.0.0.1");
assert.ok(["/deck_list_1167_fixture", "/inventory_delete_fixture"].includes(url.pathname));
const db = new PrismaClient();
const prefix = "undo-" + randomUUID();
const owner = prefix + "-owner", admin = prefix + "-admin", deckId = prefix + "-deck";
const tradeId = prefix + "-trade";
const list = () => db.deck.findUnique({ where: { id: deckId }, include: { cards: true, tags: true } });
const remove = (actor = owner) => db.$transaction(async tx => {
  await lockWritableDeck(tx, deckId, owner);
  const token = await captureDeckList(tx, deckId, actor);
  await tx.deck.delete({ where: { id: deckId } });
  return token;
});
const undo = (token: string, actor = owner, elevated = false) =>
  db.$transaction(tx => restoreDeckList(tx, actor, token, elevated));

async function main() {
  for (const id of [owner, admin]) {
    await db.player.create({ data: { id, name: id, displayName: id } });
    await db.user.create({ data: { id, username: id, displayName: id, passwordHash: "fixture", playerId: id } });
  }
  const folder = await db.deckFolder.create({ data: { ownerUserId: owner, name: prefix } });
  const tag = await db.deckTag.create({ data: { ownerUserId: owner, name: prefix, normalizedName: prefix } });
  await db.deck.create({ data: { id: deckId, ownerUserId: owner, name: prefix, description: "Private deck",
    folderId: folder.id, visibility: "PRIVATE", bannerZoom: 143, bracketAnalysisJson: { suggested: 2 },
    cards: { create: { cardName: "Island", quantity: 7, notes: "Keep seven", scryfallId: prefix } },
    tags: { create: { tagId: tag.id } } } });
  await db.trade.create({ data: { id: tradeId, proposerPlayerId: owner, receiverPlayerId: admin, status: "DECLINED",
    deckBundles: { create: { side: "PROPOSER", deckId, snapshotJson: { cards: 7 }, snapshotDigest: "a".repeat(64) } } } });
  const original = await list();
  const history = await db.tradeDeckBundle.findFirstOrThrow({ where: { tradeId } });
  const token = (await remove())!;
  assert.ok(token);
  assert.equal(await list(), null);
  await assert.rejects(undo(token, admin, true), DeckUndoConflict);
  await db.tradeDeckBundle.update({ where: { id: history.id }, data: { snapshotDigest: "b".repeat(64) } });
  await assert.rejects(undo(token), DeckUndoConflict);
  assert.equal(await list(), null);
  await db.tradeDeckBundle.update({ where: { id: history.id }, data: { snapshotDigest: "a".repeat(64) } });
  const attempts = await Promise.allSettled([undo(token), undo(token)]);
  assert.equal(attempts.filter(result => result.status === "fulfilled").length, 1);
  assert.deepEqual(await list(), original);
  assert.deepEqual(await db.tradeDeckBundle.findUnique({ where: { id: history.id } }), history);

  const adminToken = (await remove(admin))!;
  await assert.rejects(undo(adminToken, admin), DeckUndoConflict);
  await assert.rejects(undo(adminToken, owner), DeckUndoConflict);
  await db.deckTag.update({ where: { id: tag.id }, data: { ownerUserId: admin } });
  await assert.rejects(undo(adminToken, admin, true), DeckUndoConflict);
  await db.deckTag.update({ where: { id: tag.id }, data: { ownerUserId: owner } });
  await undo(adminToken, admin, true);
  assert.deepEqual(await list(), original);

  const timed = (await remove())!;
  await db.deckListUndo.update({ where: { token: timed }, data: { expiresAt: new Date(0) } });
  await assert.rejects(undo(timed), DeckUndoConflict);
  await db.deck.create({ data: { id: deckId, ownerUserId: owner, name: prefix,
    deckLocation: { create: { ownerPlayerId: owner, name: prefix, normalizedName: prefix, kind: "DECK" } } } });
  assert.equal(await remove(), null);
  assert.equal(await db.deckListUndo.count({ where: { actorId: owner } }), 0);
  console.log("Deck list and history restored exactly once. Privacy, expiry, physical storage and intervening writes verified.");
}

main().finally(async () => {
  await db.trade.deleteMany({ where: { id: tradeId } });
  await db.user.deleteMany({ where: { id: { in: [owner, admin] } } });
  await db.player.deleteMany({ where: { id: { in: [owner, admin] } } });
  await db.$disconnect();
}).catch(error => { console.error(error); process.exitCode = 1; });
