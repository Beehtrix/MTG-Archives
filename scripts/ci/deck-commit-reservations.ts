// Real-PostgreSQL regression for deck commits and active trade reservations.
// Runs the actual deck server actions against a disposable, empty database.
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import Module from "node:module";
import path from "node:path";
import ts from "typescript";
import { PrismaClient, type TradeStatus } from "@prisma/client";

assert.equal(new URL(process.env.DATABASE_URL!).hostname, "127.0.0.1", "disposable local database required");
const db = new PrismaClient();
const context = new AsyncLocalStorage<any>();

function loadActions(relative: string) {
  const filename = path.resolve(relative);
  const loaded = new (Module as any)(filename, module);
  loaded.filename = filename;
  loaded.paths = (Module as any)._nodeModulePaths(path.dirname(filename));
  const realRequire = loaded.require.bind(loaded);
  loaded.require = (name: string) => {
    if (name === "@/lib/prisma") return { prisma: db };
    if (name === "@/lib/auth") return {
      requireLogin: async () => context.getStore(),
      getAccessScope: async () => ({ mode: "owner" }),
    };
    if (name === "next/cache") return { revalidatePath: () => {} };
    return realRequire(name);
  };
  loaded._compile(ts.transpileModule(readFileSync(filename, "utf8"), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true,
  } }).outputText, filename);
  return loaded.exports;
}
const actions = loadActions("app/decks/actions.ts");

const fixtures: Array<{ players: string[]; users: string[]; cards: string[] }> = [];

async function fixture(input: { lotQuantity: number; reserved: number; status?: TradeStatus; decks?: number }) {
  const tag = `deck-commit-${randomUUID()}`;
  const f = { players: [] as string[], users: [] as string[], cards: [] as string[] };
  fixtures.push(f);
  const owner = await db.player.create({ data: { name: tag, displayName: tag } });
  const other = await db.player.create({ data: { name: `${tag}-other`, displayName: `${tag}-other` } });
  f.players.push(owner.id, other.id);
  const user = await db.user.create({ data: {
    username: tag, displayName: tag, role: "PLAYER", playerId: owner.id, passwordHash: "disabled-fixture",
  } });
  f.users.push(user.id);
  const card = await db.card.create({ data: {
    scryfallId: tag, name: tag, typeLine: "Artifact", setCode: "tst", collectorNumber: "1", rarity: "common",
  } });
  f.cards.push(card.id);
  const lot = await db.inventoryItem.create({ data: {
    cardId: card.id, currentOwnerId: owner.id, originalOpenerId: owner.id, quantity: input.lotQuantity,
    condition: "NM", language: "EN", sourceType: "MANUAL",
  } });
  let tradeLineId: string | null = null;
  if (input.reserved > 0) {
    const trade = await db.trade.create({ data: {
      proposerPlayerId: owner.id, receiverPlayerId: other.id, status: input.status ?? "PROPOSED",
      lines: { create: [{ inventoryItemId: lot.id, side: "PROPOSER", quantity: input.reserved, position: 0,
        snapshotJson: { inventoryItemId: lot.id, quantity: input.reserved, cardName: card.name } }] },
    }, include: { lines: true } });
    tradeLineId = trade.lines[0].id;
  }
  const decks = [];
  for (let i = 0; i < (input.decks ?? 1); i++) {
    const deck = await db.deck.create({ data: { ownerUserId: user.id, name: `${tag}-deck-${i}` } });
    const row = await db.deckCard.create({ data: {
      deckId: deck.id, cardId: card.id, scryfallId: card.scryfallId, cardName: card.name, quantity: input.lotQuantity,
    } });
    decks.push({ deck, row });
  }
  return { user, owner, other, card, lot, tradeLineId, decks, fixtureCardIds: f.cards };
}

async function stock(cardId: string) {
  const lots = await db.inventoryItem.findMany({ where: { cardId }, include: { location: true } });
  return {
    total: lots.reduce((sum, lot) => sum + lot.quantity, 0),
    negative: lots.some((lot) => lot.quantity < 0),
    inDecks: lots.filter((lot) => lot.location?.kind === "DECK").reduce((sum, lot) => sum + lot.quantity, 0),
    byDeck: new Map(lots.filter((lot) => lot.location?.deckId).map((lot) => [lot.location!.deckId!, lot.quantity])),
  };
}

async function lineStillReserves(lineId: string, lotId: string, quantity: number) {
  const line = await db.tradeLine.findUniqueOrThrow({ where: { id: lineId } });
  const lot = await db.inventoryItem.findUnique({ where: { id: lotId } });
  return line.inventoryItemId === lotId && !!lot && lot.quantity >= quantity;
}

function form(values: Record<string, string>) {
  const fd = new FormData();
  for (const [key, value] of Object.entries(values)) fd.set(key, value);
  return fd;
}

async function main() {
  assert.equal(await db.user.count(), 0, "empty disposable database required");

  // 1. Add-and-commit-immediately must not take copies held by a trade.
  {
    const f = await fixture({ lotQuantity: 4, reserved: 3 });
    const add = (quantity: number) => context.run(f.user, () => actions.addDeckCard(form({
      deckId: f.decks[0].deck.id, cardId: f.card.id, quantity: String(quantity),
      commitImmediately: "on", inventoryItemId: f.lot.id,
    })));
    await assert.rejects(add(2), /reserved in an active trade/);
    assert.equal((await stock(f.card.id)).inDecks, 0, "refused commit must roll back");
    assert.ok(await lineStillReserves(f.tradeLineId!, f.lot.id, 3));
    await add(1);
    const after = await stock(f.card.id);
    assert.equal(after.inDecks, 1);
    assert.equal(after.total, 4);
    assert.ok(await lineStillReserves(f.tradeLineId!, f.lot.id, 3));
    console.log("PASS: add-and-commit refuses reserved copies and still commits free ones");
  }

  // 2. Bulk commit takes only the free copies of a partly reserved lot.
  {
    const f = await fixture({ lotQuantity: 4, reserved: 3 });
    await context.run(f.user, () => actions.bulkCommitDeckCardsToDeck(form({
      deckId: f.decks[0].deck.id,
      movesJson: JSON.stringify([{ deckCardId: f.decks[0].row.id, inventoryItemId: f.lot.id, quantity: 4 }]),
    })));
    const after = await stock(f.card.id);
    assert.equal(after.inDecks, 1, "only the one free copy may be committed");
    assert.equal(after.total, 4);
    assert.ok(await lineStillReserves(f.tradeLineId!, f.lot.id, 3));
    console.log("PASS: bulk commit takes only free copies of a partly reserved lot");
  }

  // 3. A fully reserved lot is left alone, never merged away from its trade line.
  for (const status of ["PROPOSED", "ACCEPTED_PENDING_EXCHANGE", "PARTIALLY_COMMITTED"] as const) {
    const f = await fixture({ lotQuantity: 2, reserved: 2, status });
    await context.run(f.user, () => actions.bulkCommitDeckCardsToDeck(form({
      deckId: f.decks[0].deck.id,
      movesJson: JSON.stringify([{ deckCardId: f.decks[0].row.id, inventoryItemId: f.lot.id, quantity: 2 }]),
    })));
    const after = await stock(f.card.id);
    assert.equal(after.inDecks, 0, `${status}: reserved copies must stay out of the deck`);
    assert.ok(await lineStillReserves(f.tradeLineId!, f.lot.id, 2), `${status}: trade line must keep its lot`);
    console.log(`PASS: fully reserved lot (${status}) is not committed or merged away`);
  }

  // 4. Copies released by a finished trade can be committed again.
  {
    const f = await fixture({ lotQuantity: 2, reserved: 2, status: "COMPLETED" });
    await context.run(f.user, () => actions.bulkCommitDeckCardsToDeck(form({
      deckId: f.decks[0].deck.id,
      movesJson: JSON.stringify([{ deckCardId: f.decks[0].row.id, inventoryItemId: f.lot.id, quantity: 2 }]),
    })));
    assert.equal((await stock(f.card.id)).inDecks, 2);
    console.log("PASS: copies from a completed trade are no longer held");
  }

  // Alternate printing, stale preview and row edits use the actual server actions.
  {
    const f = await fixture({ lotQuantity: 4, reserved: 0 });
    const { deck, row } = f.decks[0];
    const alternate = await db.card.create({ data: {
      name: f.card.name, setCode: "alt", collectorNumber: "2", rarity: "common", typeLine: "Artifact",
    } });
    f.fixtureCardIds.push(alternate.id);
    const source = await db.inventoryLocation.create({ data: {
      name: "Alternate source", normalizedName: "alternate source", ownerPlayerId: f.owner.id, active: false,
    } });
    const lot = await db.inventoryItem.update({ where: { id: f.lot.id }, data: { cardId: alternate.id, locationId: source.id } });
    const commit = (revision: string) => context.run(f.user, () => actions.bulkCommitDeckCardsToDeck(form({
      deckId: deck.id, movesJson: JSON.stringify([{ deckCardId: row.id, inventoryItemId: lot.id, quantity: 2, sourceRevision: revision }]),
    })));
    await assert.rejects(commit(lot.updatedAt.toISOString()), /storage location is unavailable/i);
    await db.inventoryLocation.update({ where: { id: source.id }, data: { active: true, ownerPlayerId: f.other.id } });
    await assert.rejects(commit(lot.updatedAt.toISOString()), /storage location is unavailable/i);
    await db.inventoryLocation.update({ where: { id: source.id }, data: { ownerPlayerId: f.owner.id } });
    await assert.rejects(commit("stale"), /changed/i);
    assert.equal((await stock(alternate.id)).inDecks, 0);
    await commit(lot.updatedAt.toISOString());
    const rows = await db.deckCard.findMany({ where: { deckId: deck.id } });
    assert.deepEqual(new Map(rows.map(entry => [entry.cardId, entry.quantity])), new Map([[f.card.id, 2], [alternate.id, 2]]));
    const committed = rows.find(entry => entry.cardId === alternate.id)!;
    await assert.rejects(context.run(f.user, () => actions.updateDeckCard(form({
      deckId: deck.id, deckCardId: committed.id, quantity: "1", section: committed.section,
    }))), /return copies to inventory/i);
    assert.equal((await db.deckCard.findUniqueOrThrow({ where: { id: committed.id } })).quantity, 2);
    assert.equal((await stock(alternate.id)).inDecks, 2);
    assert.equal((await stock(alternate.id)).total, 4);
    console.log("PASS: alternate bulk commit preserves remaining printing, source checks and committed row minimum");
  }

  {
    const f = await fixture({ lotQuantity: 1, reserved: 0 });
    const { deck, row } = f.decks[0];
    const additional = Array.from({ length: 99 }, () => randomUUID());
    f.fixtureCardIds.push(...additional);
    await db.card.createMany({ data: additional.map((id, index) => ({
      id, name: `Scale card ${index}`, setCode: "tst", collectorNumber: String(index + 2), typeLine: "Artifact", rarity: "common",
    })) });
    await db.inventoryItem.createMany({ data: additional.map(id => ({
      id, cardId: id, currentOwnerId: f.owner.id, quantity: 1, condition: "NM", language: "EN",
    })) });
    await db.deckCard.createMany({ data: additional.map((id, index) => ({
      id, deckId: deck.id, cardId: id, cardName: `Scale card ${index}`, quantity: 1,
    })) });
    const moves = [{ deckCardId: row.id, inventoryItemId: f.lot.id, quantity: 1 },
      ...additional.map(id => ({ deckCardId: id, inventoryItemId: id, quantity: 1 }))];
    const started = Date.now();
    await context.run(f.user, () => actions.bulkCommitDeckCardsToDeck(form({ deckId: deck.id, movesJson: JSON.stringify(moves) })));
    const elapsed = Date.now() - started;
    assert.equal((await db.inventoryItem.aggregate({ where: { location: { deckId: deck.id } }, _sum: { quantity: true } }))._sum.quantity, 100);
    assert.equal(await db.inventoryAuditLog.count({ where: { changedByUserId: f.user.id, changeType: "bulk_committed_to_deck" } }), 100);
    console.log(`PASS: 100-row bulk commit completed in ${elapsed} ms with 100 conserved physical copies and 100 audits`);
  }

  // 5. Two decks bulk-committing the same free copies at once end up with them exactly once.
  {
    const f = await fixture({ lotQuantity: 2, reserved: 0, decks: 2 });
    const commit = (i: number) => context.run(f.user, () => actions.bulkCommitDeckCardsToDeck(form({
      deckId: f.decks[i].deck.id,
      movesJson: JSON.stringify([{ deckCardId: f.decks[i].row.id, inventoryItemId: f.lot.id, quantity: 2 }]),
    })));
    await Promise.all([commit(0), commit(1)]);
    const after = await stock(f.card.id);
    assert.equal(after.total, 2, "concurrent commits must conserve copies");
    assert.equal(after.negative, false);
    assert.equal(after.inDecks, 2);
    assert.equal(after.byDeck.size, 1, "the copies must land in exactly one deck");
    const audits = await db.inventoryAuditLog.count({ where: { changedByUserId: f.user.id, changeType: "bulk_committed_to_deck" } });
    assert.equal(audits, 1, "only one commit may be recorded");
    console.log("PASS: concurrent bulk commits conserve copies and record one commit");
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(async () => {
  try {
    for (const f of fixtures.reverse()) {
      await db.inventoryAuditLog.deleteMany({ where: { changedByUserId: { in: f.users } } });
      const trades = await db.trade.findMany({ where: { proposerPlayerId: { in: f.players } }, select: { id: true } });
      await db.tradeEvent.deleteMany({ where: { tradeId: { in: trades.map((t) => t.id) } } });
      await db.trade.deleteMany({ where: { id: { in: trades.map((t) => t.id) } } });
      await db.inventoryItem.deleteMany({ where: { cardId: { in: f.cards } } });
      await db.deckCard.deleteMany({ where: { deck: { ownerUserId: { in: f.users } } } });
      await db.inventoryLocation.deleteMany({ where: { ownerPlayerId: { in: f.players } } });
      await db.deck.deleteMany({ where: { ownerUserId: { in: f.users } } });
      await db.card.deleteMany({ where: { id: { in: f.cards } } });
      await db.user.deleteMany({ where: { id: { in: f.users } } });
      await db.player.deleteMany({ where: { id: { in: f.players } } });
    }
    assert.equal(await db.user.count(), 0);
    assert.equal(await db.inventoryItem.count(), 0);
    console.log("PASS: fixture cleanup");
  } finally { await db.$disconnect(); }
});
