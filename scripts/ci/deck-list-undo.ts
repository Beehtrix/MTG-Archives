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

async function leagueUndo() {
  const league = await db.commanderLeague.create({ data: {
    id: prefix, name: prefix, slug: prefix, year: 2026, createdByUserId: admin,
    members: { create: [{ id: owner, userId: owner }, { id: admin, userId: admin, role: "ADMIN" }] },
    rounds: { create: { id: prefix, monthNumber: 1, name: "Opening round", startDate: new Date(), endDate: new Date() } },
  } });
  const entry = await db.commanderLeagueDeck.create({ data: {
    leagueId: league.id, memberId: owner, roundId: prefix, archiveDeckId: deckId, name: prefix,
  } });
  const leagueToken = (await remove(admin))!;
  assert.ok(leagueToken);
  await db.commanderLeagueMember.update({ where: { id: admin }, data: { role: "PLAYER" } });
  await assert.rejects(undo(leagueToken, admin), DeckUndoConflict);
  await db.commanderLeagueMember.update({ where: { id: admin }, data: { role: "ADMIN" } });
  await db.commanderLeagueMember.update({ where: { id: owner }, data: { active: false } });
  await assert.rejects(undo(leagueToken, admin), DeckUndoConflict);
  await db.commanderLeagueMember.update({ where: { id: owner }, data: { active: true } });
  const replacement = await db.deck.create({ data: { ownerUserId: owner, name: "Replacement",
    commanderLeagueDeck: { create: { leagueId: league.id, memberId: owner, roundId: prefix, name: "Replacement" } } } });
  await assert.rejects(undo(leagueToken, admin), DeckUndoConflict);
  assert.equal(await list(), null);
  assert.ok(await db.deck.findUnique({ where: { id: replacement.id } }));
  await db.deck.delete({ where: { id: replacement.id } });
  await undo(leagueToken, admin);
  assert.deepEqual(await db.commanderLeagueDeck.findUnique({ where: { id: entry.id } }), entry);
  const game = await db.commanderLeagueGame.create({ data: {
    leagueId: league.id, roundId: prefix, createdByUserId: admin, playedAt: new Date(),
    participants: { create: { memberId: owner, result: "WIN", pointsAwarded: 3,
      deckSubmission: { create: { sourceLeagueDeckId: entry.id, deckName: prefix } } } },
  } });
  await assert.rejects(remove(owner), /locked.*recorded match/);
  assert.ok(await list());
  await db.commanderLeagueGame.delete({ where: { id: game.id } });
  await db.commanderLeagueDeck.delete({ where: { id: entry.id } });
  console.log("League undo preserved IDs and the monthly slot, rechecked both memberships and protected recorded matches.");
}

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

  await leagueUndo();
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
  await db.commanderLeagueGame.deleteMany({ where: { leagueId: prefix } });
  await db.commanderLeague.deleteMany({ where: { id: prefix } });
  await db.trade.deleteMany({ where: { id: tradeId } });
  await db.user.deleteMany({ where: { id: { in: [owner, admin] } } });
  await db.player.deleteMany({ where: { id: { in: [owner, admin] } } });
  await db.$disconnect();
}).catch(error => { console.error(error); process.exitCode = 1; });
