import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { PrismaClient, type Prisma, type Card, type InventoryLocation } from "@prisma/client";
import { buildCardHunt } from "../lib/card-hunt-service";

export async function seedCardHuntFixture(db: Prisma.TransactionClient, tag: string) {
  const owner = await db.player.create({data: {name: tag, displayName: tag}});
  const peer = await db.player.create({data: {name: `${tag}-peer`, displayName: `${tag}-peer`}});
  const user = await db.user.create({data: {username: tag, displayName: "Card Hunt reviewer", passwordHash: "synthetic-not-a-login", playerId: owner.id}});
  const peerUser = await db.user.create({data: {username: `${tag}-peer`, displayName: "Other owner", passwordHash: "synthetic-not-a-login", playerId: peer.id}});
  const cards: Card[] = [];
  for (const [index, name] of ["Alpha", "Beta", "Gamma", "Missing"].entries()) {
    cards.push(await db.card.create({data: {scryfallId: randomUUID(), oracleId: `${tag}-${index}`, name: `${name} ${tag}`,
      setCode: "tst", collectorNumber: String(index + 1), typeLine: "Artifact", rarity: "common"}}));
  }
  const alternate = await db.card.create({data: {scryfallId: randomUUID(), oracleId: cards[0].oracleId, name: cards[0].name,
    setCode: "alt", collectorNumber: "99", typeLine: "Artifact", rarity: "common"}});
  const deck = await db.deck.create({data: {ownerUserId: user.id, name: "Three cards to hunt", visibility: "PRIVATE"}});
  const peerDeck = await db.deck.create({data: {ownerUserId: peerUser.id, name: "Private peer deck", visibility: "PRIVATE"}});
  const otherDeck = await db.deck.create({data: {ownerUserId: user.id, name: "Other committed deck"}});
  await db.deckCard.createMany({data: cards.slice(0, 3).map((card, i) => ({deckId: deck.id, cardId: card.id,
    oracleId: card.oracleId, cardName: card.name, quantity: i === 0 ? 2 : 1, section: "MAINBOARD"}))});
  await db.deckCard.create({data: {deckId: deck.id, cardId: cards[3].id, cardName: cards[3].name, quantity: 1, section: "MAYBEBOARD"}});
  const locations: InventoryLocation[] = [];
  for (const [index, name] of ["Shared box", "Foil box A", "Foil box B", "Already in deck", "Other deck", "Inactive box"].entries()) {
    locations.push(await db.inventoryLocation.create({data: {ownerPlayerId: owner.id, name, normalizedName: `${tag}-${index}`,
      active: index !== 5, ...(index === 3 || index === 4 ? {kind: "DECK", systemManaged: true, deckId: index === 3 ? deck.id : otherDeck.id} : {})}}));
  }
  const makeItem = (cardIndex: number, locationIndex: number, quantity: number, finish: "FOIL" | "NONFOIL" = "NONFOIL", cardId = cards[cardIndex].id) =>
    db.inventoryItem.create({data: {currentOwnerId: owner.id, cardId, quantity, locationId: locations[locationIndex].id,
      locationSection: String(cardIndex + 1), foilStatus: finish, foil: finish === "FOIL", condition: "NM", language: "EN"}});
  const shared = await makeItem(0, 0, 3);
  await makeItem(1, 0, 1); await makeItem(2, 0, 1, "FOIL");
  await makeItem(0, 1, 1, "FOIL"); await makeItem(1, 2, 1, "FOIL");
  await makeItem(0, 3, 1); await makeItem(0, 4, 20, "FOIL", alternate.id);
  await makeItem(3, 5, 100);
  await db.inventoryItem.create({data: {currentOwnerId: peer.id, cardId: alternate.id, quantity: 100,
    condition: "NM", language: "EN", foilStatus: "FOIL"}});
  const trade = await db.trade.create({data: {proposerPlayerId: owner.id, receiverPlayerId: peer.id,
    createdByUserId: user.id, status: "PROPOSED"}});
  await db.tradeLine.create({data: {tradeId: trade.id, side: "PROPOSER", inventoryItemId: shared.id, quantity: 1,
    snapshotJson: {synthetic: true}}});
  await db.trade.create({data: {proposerPlayerId: owner.id, receiverPlayerId: peer.id, createdByUserId: user.id,
    status: "ACCEPTED_PENDING_EXCHANGE", offeredInventoryItemId: shared.id}});
  return {user, peerUser, deck, peerDeck, otherDeck, cards, alternate, locations, shared};
}

export async function seedBasicLandHuntFixture(
  db: Prisma.TransactionClient, input: {userId: string; ownerId: string; locationId: string; tag: string},
) {
  const cards: Card[] = [];
  for (const [name, typeLine] of [
    ["Forest", "Basic Land — Forest"], ["Snow Island", "Basic Snow Land — Island"],
    ["Forest Dual", "Land — Forest Island"],
  ]) {
    cards.push(await db.card.create({data: {name: `${name} ${input.tag}`, typeLine,
      setCode: "tst", collectorNumber: String(cards.length + 30), rarity: "common",
      scryfallId: randomUUID(), oracleId: randomUUID()}}));
  }
  const deck = await db.deck.create({data: {ownerUserId: input.userId, name: "Basic land option test"}});
  const onlyBasics = await db.deck.create({data: {ownerUserId: input.userId, name: "Only basic lands test"}});
  await db.deckCard.createMany({data: [
    ...cards.map((card, index) => ({deckId: deck.id, cardId: card.id, oracleId: card.oracleId, cardName: card.name, quantity: 4 - index})),
    {deckId: deck.id, cardName: `Unknown land ${input.tag}`, quantity: 1},
    {deckId: onlyBasics.id, cardId: cards[0].id, cardName: cards[0].name, quantity: 3},
  ]});
  const committed = await db.inventoryLocation.create({data: {ownerPlayerId: input.ownerId, deckId: deck.id,
    kind: "DECK", systemManaged: true, name: "Committed basics fixture", normalizedName: `committed-basics-${input.tag}`}});
  await db.inventoryItem.createMany({data: [
    {currentOwnerId: input.ownerId, cardId: cards[0].id, locationId: input.locationId, quantity: 2, condition: "NM"},
    {currentOwnerId: input.ownerId, cardId: cards[0].id, locationId: committed.id, quantity: 1, condition: "NM"},
    {currentOwnerId: input.ownerId, cardId: cards[2].id, locationId: input.locationId, quantity: 1, condition: "NM"},
  ]});
  return {deck, onlyBasics, cards};
}

export async function cardHuntSnapshot(db: PrismaClient | Prisma.TransactionClient) {
  const tables = await db.$queryRaw<{tablename: string}[]>`SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename`;
  const result: Record<string, unknown> = {};
  for (const {tablename} of tables) {
    assert.match(tablename, /^[A-Za-z_][A-Za-z0-9_]*$/);
    result[tablename] = await db.$queryRawUnsafe(`SELECT count(*)::text AS count,md5(COALESCE(string_agg(md5(j::text),'' ORDER BY md5(j::text)),'')) AS hash FROM (SELECT to_jsonb(x) AS j FROM "${tablename}" x) rows`);
  }
  return result;
}

async function main() {
  const url = new URL(process.env.DATABASE_URL ?? "http://invalid");
  if (process.env.MTG_LOCAL_PILOT_TEST !== "1" ||
    !["127.0.0.1", "localhost", "[::1]", "mtg-hunt-1008-db"].includes(url.hostname) ||
    !/^\/(?:card_hunt_1008|import_integrity)$/.test(url.pathname)) throw new Error("Use only the explicit disposable Card Hunt/CI database.");
  const db = new PrismaClient();
  const rollback = new Error("EXPECTED_FIXTURE_ROLLBACK");
  try {
    const before = await cardHuntSnapshot(db);
    await db.$transaction(async tx => {
      const f = await seedCardHuntFixture(tx, `hunt-${randomUUID()}`);
      const lands = await seedBasicLandHuntFixture(tx, {
        userId: f.user.id, ownerId: f.user.playerId!, locationId: f.locations[0].id, tag: randomUUID(),
      });
      const front = "Bonecrusher Giant " + randomUUID();
      const back = "Stomp " + randomUUID();
      const split = await tx.card.create({data: {name: front + " // " + back, setCode: "eld", collectorNumber: "115",
        rarity: "rare", typeLine: "Creature", scryfallId: randomUUID(), oracleId: randomUUID()}});
      const splitItem = await tx.inventoryItem.create({data: {currentOwnerId: f.user.playerId!, cardId: split.id,
        quantity: 2, locationId: f.locations[0].id, condition: "NM", language: "EN", foilStatus: "NONFOIL"}});
      const baseline = await cardHuntSnapshot(tx);
      for (const name of [front.toUpperCase(), back, split.name]) {
        const hunt = await buildCardHunt(tx, f.user, {text: "2 " + name + " (ELD) 115"});
        assert.equal(hunt.planned, 2);
        assert.equal(hunt.boxes[0].picks[0].inventoryItemId, splitItem.id);
        assert.equal(hunt.boxes[0].picks[0].alternatePrinting, false);
      }
      const aliases = await buildCardHunt(tx, f.user, {text: "2 " + front + "\n2 " + back});
      assert.equal(aliases.planned, 2);
      assert.equal(aliases.shortage, 2);
      assert.equal((await buildCardHunt(tx, f.user, {text: "1 Bonecrusher"})).planned, 0);
      assert.equal((await buildCardHunt(tx, f.peerUser, {text: "1 " + front})).planned, 0);
      const preferred = await buildCardHunt(tx, f.user, {deckId: f.deck.id, finish: "FOIL"});
      assert.equal(preferred.boxes.length, 3); assert.equal(preferred.planned, 3);
      assert.equal(preferred.alreadyInDeck, 1); assert.equal(preferred.shortage, 0);
      assert.ok(preferred.boxes.every(box => box.picks.every(pick => pick.finish === "FOIL")));
      const optimized = await buildCardHunt(tx, f.user, {deckId: f.deck.id, finish: "FOIL", mode: "boxes"});
      assert.equal(optimized.boxes.length, 1); assert.equal(optimized.boxes[0].name, "Shared box");
      assert.equal(optimized.boxes[0].picks.filter(pick => pick.finishCompromise).length, 2);
      const maybe = await buildCardHunt(tx, f.user, {deckId: f.deck.id, includeMaybeboard: true});
      assert.equal(maybe.shortage, 1); // Inactive storage is not a fallback.
      const pasted = await buildCardHunt(tx, f.user, {text: `5 ${f.cards[0].name} (TST) 1\n1 ${f.cards[3].name}`});
      assert.equal(pasted.planned, 2); assert.equal(pasted.shortage, 4); // Modern + legacy reservations excluded.
      assert.equal(pasted.lines[0].alternativeCount, 0); // Foreign and other-deck alternates excluded.
      const duplicates = await buildCardHunt(tx, f.user, {text: `2 ${f.cards[0].name}\n2 ${f.cards[0].name}`});
      assert.equal(duplicates.planned, 2); assert.equal(duplicates.shortage, 2);
      const peer = await buildCardHunt(tx, f.peerUser, {text: `1 ${f.cards[0].name}`, ownerId: f.user.playerId});
      assert.equal(peer.planned, 1); assert.equal(peer.boxes[0].name, "Unassigned location");
      await assert.rejects(buildCardHunt(tx, f.peerUser, {deckId: f.deck.id}), /Deck not found/);
      await assert.rejects(buildCardHunt(tx, f.user, {deckId: f.peerDeck.id}), /Deck not found/);
      await assert.rejects(buildCardHunt(tx, {...f.user, playerId: null}, {deckId: f.deck.id}), /Link your account/);
      await assert.rejects(buildCardHunt(tx, f.user, {text: ""}), /Choose a deck/);
      await assert.rejects(buildCardHunt(tx, f.user, {text: "1000001 Card"}), /whole quantities/);
      await assert.rejects(buildCardHunt(tx, f.user, {text: "1 Card\n".repeat(501)}), /500 card lines/);
      const withBasics = await buildCardHunt(tx, f.user, {deckId: lands.deck.id});
      assert.equal(withBasics.requested, 10);
      assert.equal(withBasics.alreadyInDeck, 1);
      assert.equal(withBasics.planned, 3);
      assert.equal(withBasics.shortage, 6);
      assert.equal(withBasics.ignoredBasicLandCopies, 0);
      for (const mode of ["preferences", "boxes"]) {
        const withoutBasics = await buildCardHunt(tx, f.user, {
          deckId: lands.deck.id, mode, ignoreBasicLands: true,
        });
        assert.equal(withoutBasics.ignoredBasicLandCopies, 7);
        assert.equal(withoutBasics.requested, 3);
        assert.equal(withoutBasics.planned, 1);
        assert.equal(withoutBasics.shortage, 2);
        assert.equal(withoutBasics.alreadyInDeck, 0);
        assert.ok(withoutBasics.lines.some(line => line.request.cardId === lands.cards[2].id));
        assert.ok(withoutBasics.lines.some(line => !line.request.cardId && line.shortage === 1));
        assert.ok(withoutBasics.lines.every(line => !lands.cards.slice(0, 2).some(card => card.id === line.request.cardId)));
      }
      const emptyHunt = await buildCardHunt(tx, f.user, {deckId: lands.onlyBasics.id, ignoreBasicLands: true});
      assert.equal(emptyHunt.ignoredBasicLandCopies, 3);
      assert.equal(emptyHunt.requested, 0);
      assert.equal(emptyHunt.shortage, 0);
      assert.deepEqual(emptyHunt.boxes, []);
      const pastedBasic = await buildCardHunt(tx, f.user, {text: `1 ${lands.cards[0].name}`, ignoreBasicLands: true});
      assert.equal(pastedBasic.planned, 1);
      assert.equal(pastedBasic.ignoredBasicLandCopies, 0);
      assert.deepEqual(await cardHuntSnapshot(tx), baseline, "All public tables remain unchanged by plans and refused requests");
      const printing = { id: f.cards[0].id, scope: "printing", finish: "NONFOIL" };
      const exact = await buildCardHunt(tx, f.user, { card: printing });
      assert.equal(exact.planned, 1, "Modern and legacy reservations and both deck locations stay excluded");
      assert.equal(exact.boxes[0].picks[0].inventoryItemId, f.shared.id);
      assert.equal(exact.shortage, 0);
      assert.equal((await buildCardHunt(tx, f.peerUser, { card: printing })).planned, 0);
      await assert.rejects(buildCardHunt(tx, f.user, { card: printing, deckId: f.deck.id }), /Choose a deck/);
      const grouped = await buildCardHunt(tx, f.peerUser, { card: { id: f.cards[0].id, scope: "card" } });
      assert.equal(grouped.planned, 100);
      assert.equal(grouped.boxes[0].picks[0].setCode, f.alternate.setCode);
      assert.equal((await buildCardHunt(tx, f.user, { card: { id: f.cards[3].id, scope: "card" } })).planned, 0);
      assert.deepEqual(await cardHuntSnapshot(tx), baseline, "Card-context plans are read-only");
      // Guest card requests: exact lines keep their printing and finish; any-printing lines match the card.
      const line = (position: number, card: Card, quantity: number, finish: "FOIL" | "NONFOIL" | null, anyPrinting = false) => ({
        position, cardId: card.id, anyPrinting, finish, quantity, cardName: card.name, setCode: card.setCode,
        collectorNumber: card.collectorNumber, availableAtSubmit: quantity});
      const guestRequest = await tx.cardRequest.create({data: {ownerUserId: f.user.id, reference: `HUNT-${randomUUID().slice(0, 4)}`,
        guestName: "Alex", lineCount: 2, cardCount: 4, lines: {create: [line(0, f.cards[0], 3, "NONFOIL"), line(1, f.cards[1], 1, "FOIL")]}}});
      const requestSource = {sources: [{kind: "REQUEST", id: `request:${guestRequest.id}`, requestId: guestRequest.id}]};
      const fromRequest = await buildCardHunt(tx, f.user, requestSource);
      assert.match(fromRequest.title, /from Alex/);
      assert.equal(fromRequest.planned, 2, "One unreserved nonfoil Alpha and the foil Beta");
      assert.equal(fromRequest.shortage, 2, "The foil Alpha in Foil box A is not a substitute for an exact nonfoil line");
      assert.ok(fromRequest.boxes.every(box => box.picks.every(pick => !pick.alternatePrinting)));
      assert.equal(fromRequest.boxes.flatMap(box => box.picks).find(pick => pick.name === f.cards[1].name)?.finish, "FOIL");
      const anyRequest = await tx.cardRequest.create({data: {ownerUserId: f.user.id, reference: `HUNT-${randomUUID().slice(0, 4)}`,
        lineCount: 1, cardCount: 3, lines: {create: [line(0, f.cards[0], 3, null, true)]}}});
      const fromAny = await buildCardHunt(tx, f.user, {sources: [{kind: "REQUEST", id: "request:any", requestId: anyRequest.id}]});
      assert.equal(fromAny.planned, 2, "Any printing and finish, still excluding reservations and deck storage");
      await assert.rejects(buildCardHunt(tx, f.peerUser, requestSource), /no longer exists/);
      console.log(JSON.stringify({case: "card-hunt-postgres", tables: Object.keys(baseline).length,
        preferredBoxes: preferred.boxes.length, optimizedBoxes: optimized.boxes.length,
        modernAndLegacyReservations: "pass", ownerIsolation: "pass", duplicateDemand: "pass",
        basicLandOption: "pass", readOnly: "pass"}));
      throw rollback;
    }, {timeout: 60_000}).catch(error => {if (error !== rollback) throw error;});
    assert.deepEqual(await cardHuntSnapshot(db), before, "Fixture rollback conserves every public table");
    console.log("Card Hunt actual PostgreSQL and complete rollback passed.");
  } finally { await db.$disconnect(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch(error => {console.error(error); process.exitCode = 1;});
