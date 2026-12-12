import { buildCardHunt } from "../lib/card-hunt-service";
import { bulkOwner, bulkStock } from "../lib/bulk-cleanup-service";
import { bulkDestinations } from "../lib/bulk-locations";
import { getHandoffOptions } from "../lib/card-handoffs";
import type { Card, User } from "@prisma/client";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { prisma } from "../lib/prisma";
import {
  withSeason,
  seasonRanks,
  type SeasonContext,
} from "../lib/league-season";
import {
  createAcquisitionSession,
  executeAcquisitionCommand,
  reserveAcquisitionCaptureSlot,
  beginAcquisitionPhoto,
  finalizeAcquisitionPhoto,
  getAcquisitionCardReview,
  saveAcquisitionReview,
  getAcquisitionProgress,
} from "../lib/acquisition-store";
import { validateProposedTrade } from "../lib/trade-create";
import { leagueInventoryScope } from "../lib/league-inventory-scope";
import { leagueTradeStock } from "../lib/league-trade-stock";
import { readInventoryList } from "../lib/inventory-list";
import { registerSeasonCopy } from "../lib/league-season-register";
import { linkSeasonStorage } from "../lib/league-season-storage";
import {
  configureMonth,
  seatPods,
  updatePod,
  recordPrizeRoll,
} from "../lib/league-season-pods";
import { correctPrinting, updateOpening } from "../lib/league-season-openings";
import { addWish, changeSeasonTrade } from "../lib/league-season-trades";
import { leagueDeckOwnershipWarnings } from "../lib/league-deck-ownership";

function form(values: Record<string, string | number | string[]>): FormData {
  const f = new FormData();
  for (const [key, value] of Object.entries(values))
    for (const item of Array.isArray(value) ? value : [value])
      f.append(key, String(item));
  return f;
}
async function main() {
  const url = new URL(process.env.DATABASE_URL ?? "");
  assert.equal(url.pathname, "/league_2027_verify");
  assert.ok(["localhost", "127.0.0.1"].includes(url.hostname));
  const tag = randomUUID(),
    year = 2027,
    type = "League " + tag;
  const users: User[] = [];
  for (let i = 0; i < 9; i++) {
    const name = `${tag}-${i}`;
    users.push(
      await prisma.user.create({
        data: {
          username: name,
          displayName: name,
          passwordHash: "fixture-disabled",
          player: { create: { name, displayName: name } },
        },
      }),
    );
  }
  const cards: Card[] = [];
  for (const [i, name] of [
    "Sol Ring",
    "Sol Ring",
    "Island",
    "Command Tower",
  ].entries())
    cards.push(
      await prisma.card.create({
        data: {
          name,
          setCode: tag,
          collectorNumber: String(i),
          rarity: "common",
          typeLine:
            i === 2 ? "Basic Land — Island" : i === 3 ? "Land" : "Artifact",
          digital: false,
          finishes: ["nonfoil"],
          lang: "en",
        },
      }),
    );
  const league = await prisma.commanderLeague.create({
    data: {
      name: tag,
      slug: tag,
      year,
      createdByUser: { connect: { id: users[0].id } },
      seasonLocationType: { create: { name: type, normalizedName: tag } },
      members: {
        create: users.slice(0, 8).map((u, i) => ({
          userId: u.id,
          role: i === 0 ? "ADMIN" : "PLAYER",
        })),
      },
      rounds: {
        create: Array.from({ length: 12 }, (_, i) => ({
          monthNumber: i + 1,
          name: "Month " + (i + 1),
          startDate: new Date(Date.UTC(year, i, 1)),
          endDate: new Date(Date.UTC(year, i + 1, 0, 23, 59, 59)),
        })),
      },
    },
    include: { members: true, rounds: true },
  });
  const member = users
    .slice(0, 8)
    .map((u) => league.members.find((m) => m.userId === u.id)!);
  const tx = <T>(i: number, cb: (ctx: SeasonContext) => Promise<T>) =>
    withSeason(league.id, users[i].id, cb);
  await prisma.$transaction(async (db) => {
    for (const u of users.slice(0, 8))
      await linkSeasonStorage(db, league.id, u.playerId!, type);
  });
  assert.equal(
    await prisma.commanderLeagueLocation.count({
      where: { leagueId: league.id },
    }),
    8,
  );
  await assert.rejects(
    tx(8, async () => {}),
    /membership/,
  );
  const settings = (month: number, tradeLimit: number) =>
    tx(0, (c) =>
      configureMonth(
        c,
        form({
          month,
          tradeLimit,
          setCode: "TST",
          packsPerPlayer: 3,
          prizePacks: 13,
        }),
      ),
    );
  await settings(1, 1);
  await settings(2, 1);
  const draft = (i: number) =>
    form({
      memberId: member[i].id,
      gameMonth: 1,
      openingMonth: 1,
      revision: 0,
      entries: JSON.stringify([
        { cardId: cards[i === 0 ? 3 : 0].id, quantity: 3, finish: "NONFOIL" },
      ]),
    });
  for (const i of [0, 1, 2]) {
    await tx(i, (c) => updateOpening(c, draft(i), "saveOpening", false));
    const submit = form({ memberId: member[i].id, gameMonth: 1, revision: 1 });
    const attempts = await Promise.allSettled([
      tx(i, (c) => updateOpening(c, submit, "submitOpening", false)),
      tx(i, (c) => updateOpening(c, submit, "submitOpening", false)),
    ]);
    assert.equal(attempts.filter((r) => r.status === "fulfilled").length, 1);
  }
  // Review two identical physical captures, then submit their one opening. Each
  // scan receipt must bind to its own unit even with an identical printing.
  const actor = { userId: users[3].id, adminMode: false };
  const loc = await prisma.inventoryLocation.findFirstOrThrow({
    where: { type, ownerPlayerId: users[3].playerId! },
  });
  const session = await createAcquisitionSession(prisma, actor, {
    requestKey: randomUUID(),
    ownerPlayerId: users[3].playerId!,
    locationId: loc.id,
    section: "",
    policy: { kind: "MANUAL", quantity: 2 },
    run: {
      providerId: "phone-photo-v1",
      runId: randomUUID(),
      enforcement: "LOGICAL_ALLOCATION",
      controls: ["STOP"],
    },
  });
  const sessionId = session.session.id;
  await executeAcquisitionCommand(prisma, actor, sessionId, {
    requestKey: randomUUID(),
    revision: 0,
    command: "START",
  });
  for (let i = 0; i < 2; i++) {
    const { slot } = await reserveAcquisitionCaptureSlot(
      prisma,
      actor,
      sessionId,
      randomUUID(),
    );
    const photo = await beginAcquisitionPhoto(prisma, actor, sessionId, {
      slotId: slot.id,
      uploadKey: randomUUID(),
      generation: 0,
      metadata: {
        digest: "a".repeat(64),
        bytes: 12,
        mediaType: "image/jpeg",
        width: 100,
        height: 140,
      },
    });
    await finalizeAcquisitionPhoto(prisma, actor, sessionId, photo.id);
    const state = await getAcquisitionCardReview(
      prisma,
      actor,
      sessionId,
      photo.id,
    );
    await saveAcquisitionReview(prisma, actor, sessionId, {
      action: "accept",
      photoId: photo.id,
      revision: state.revision,
      decision: {
        cardId: cards[0].id,
        finish: "NONFOIL",
        language: "en",
        condition: "NM",
      },
    });
  }
  const progress = await getAcquisitionProgress(prisma, actor, sessionId);
  await executeAcquisitionCommand(prisma, actor, sessionId, {
    requestKey: randomUUID(),
    revision: progress.revision,
    command: "STOP",
  });
  const batch = await prisma.acquisitionSession.findUniqueOrThrow({
    where: { id: sessionId },
  });
  const scanForm = {
    memberId: member[3].id,
    gameMonth: 2,
    openingMonth: 1,
    batchNumber: batch.batchNumber,
    revision: 0,
  };
  await tx(3, (c) => updateOpening(c, form(scanForm), "saveOpening", false));
  await tx(3, (c) =>
    updateOpening(
      c,
      form({ ...scanForm, revision: 1 }),
      "submitOpening",
      false,
    ),
  );
  const scanned = await prisma.leagueOpening.findUniqueOrThrow({
    where: { scanSessionId: sessionId },
    include: { copies: { include: { inventoryItem: true } } },
  });
  assert.equal(scanned.copies.length, 2);
  assert.equal(scanned.openingMonth, 1);
  assert.equal(scanned.gameMonth, 2);
  assert.ok(
    scanned.copies.every(
      (c) =>
        c.inventoryItem.originalOpenerId === users[3].playerId &&
        c.inventoryItem.quantity === 1,
    ),
  );
  const copies = await prisma.leagueOpeningCopy.findMany({
    where: { opening: { leagueId: league.id } },
    include: { opening: true, inventoryItem: true },
    orderBy: { id: "asc" },
  });
  assert.equal(copies.length, 11);
  const owned = (i: number) =>
    copies.filter((row) => row.opening?.memberId === member[i].id);
  const seasonScope = await leagueInventoryScope(league.id, users[0].id);
  assert.ok(seasonScope);
  assert.equal(await leagueInventoryScope(league.id, users[8].id), null);
  const viewer = await prisma.user.findUniqueOrThrow({ where: { id: users[0].id }, include: { player: true } });
  const ordinary = await prisma.inventoryItem.create({
    data: { currentOwnerId: users[0].playerId!, cardId: cards[0].id, quantity: 9, condition: "NM", notes: "outside-League fixture" },
  });
  const tracked = owned(0)[0].inventoryItem;
  const seasonBox = tracked.locationId!;
  const parked = await prisma.inventoryItem.create({ data: {
    cardId: cards[0].id, currentOwnerId: ordinary.currentOwnerId, locationId: seasonBox, quantity: 3, condition: "NM",
  } });
  try {
    await prisma.$transaction(async tx => {
      const hunt = await buildCardHunt(tx, viewer, { text: "20 Sol Ring" });
      assert.equal(hunt.planned, 9);
      assert(!hunt.locations.some(box => box.id === seasonBox));
      const owner = await bulkOwner(tx, viewer.id);
      const cleanup = await bulkStock(tx, owner, [cards[0].id]);
      assert.deepEqual(cleanup.stock.map(row => row.id), [ordinary.id]);
      assert(!(await bulkDestinations(tx, owner.playerId)).locations.some(box => box.id === seasonBox));
    });
    const choices = await getHandoffOptions(prisma, { userId: viewer.id, adminMode: false },
      [ordinary.id, tracked.id, parked.id]);
    assert.deepEqual(choices.lots.map(row => row.id), [ordinary.id]);
  } finally {
    await prisma.inventoryItem.delete({ where: { id: parked.id } });
  }
  for (const mode of ["exact","grouped"]) {
    const result = await readInventoryList(new URLSearchParams({displayMode:mode}), viewer, false, seasonScope);
    assert.equal(result.totalMatchingCards, copies.length);
    const physicalCopies = result.rows.flatMap(row => row.leagueStock?.copies.map(c => c.id) ?? []);
    assert.deepEqual(physicalCopies.sort(), copies.map(c => c.id).sort());
    assert.ok(!JSON.stringify(result.rows).includes("outside-League fixture"));
  }
  const ownInventory = await readInventoryList(new URLSearchParams({ownerId: users[1].playerId!}), viewer, false, seasonScope);
  assert.equal(ownInventory.totalMatchingCards, owned(1).length);
  assert.deepEqual(await leagueTradeStock(seasonScope,1,users[0].playerId!,{copyId:ordinary.id}), []);
  await assert.rejects(prisma.$transaction(db => validateProposedTrade({
    proposerPlayerId: users[0].playerId!, receiverPlayerId: users[1].playerId!,
    offeredLines: [{ inventoryItemId: owned(0)[0].inventoryItemId, quantity: 1 }],
    requestedLines: [],
  }, undefined, db)), /only offer cards/);
  const offer = async (
    i: number,
    month: number,
    offeredCopyId: string,
    requestedCopyId: string,
  ) => {
    await tx(i, (c) =>
      changeSeasonTrade(
        c,
        form({ month, offeredCopyId, requestedCopyId }),
        "offer",
      ),
    );
    return prisma.leagueSeasonTrade.findFirstOrThrow({
      where: { leagueId: league.id, offeredCopyId, requestedCopyId, month },
      orderBy: { proposedAt: "desc" },
    });
  };
  const act = (i: number, id: string, action: string) =>
    tx(i, (c) => changeSeasonTrade(c, form({ tradeId: id }), action));
  const first = await offer(0, 1, owned(0)[0].id, owned(1)[0].id);
  const priorReservation = await prisma.trade.create({
    data: {
      proposerPlayerId: users[0].playerId!,
      receiverPlayerId: users[1].playerId!,
      offeredInventoryItemId: owned(0)[0].inventoryItemId,
    },
  });
  await assert.rejects(act(1, first.id, "accept"), /reserved in an existing trade/);
  assert.equal((await prisma.leagueSeasonTrade.findUniqueOrThrow({ where: { id: first.id } })).acceptedAt, null);
  await prisma.trade.update({ where: { id: priorReservation.id }, data: { status: "CANCELED" } });
  const second = await offer(0, 1, owned(0)[1].id, owned(1)[1].id);
  await tx(0, (c) => addWish(c, form({ cardId: cards[1].id })));
  const accepts = await Promise.allSettled([
    act(1, first.id, "accept"),
    act(1, second.id, "accept"),
  ]);
  assert.equal(accepts.filter((r) => r.status === "fulfilled").length, 1);
  const [accepted, pending] =
    accepts[0].status === "fulfilled" ? [first, second] : [second, first];
  assert.ok(
    (
      await prisma.leagueSeasonWish.findFirstOrThrow({
        where: { leagueId: league.id },
      })
    ).fulfilledAt,
  );
  assert.deepEqual(await leagueTradeStock(seasonScope,1,users[1].playerId!,{copyId:accepted.offeredCopyId}), []);
  assert.equal((await leagueTradeStock(seasonScope,2,users[1].playerId!,{copyId:accepted.offeredCopyId}))[0]?.id,accepted.offeredCopyId);
  await settings(1, 2);
  await assert.rejects(settings(1, 1), /increase/);
  await act(1, pending.id, "accept");
  const sameMonth = await offer(0, 1, accepted.requestedCopyId, owned(2)[0].id);
  await assert.rejects(act(2, sameMonth.id, "accept"), /already traded/);
  await act(1, accepted.id, "confirm");
  const confirmed = await prisma.leagueSeasonTrade.findUniqueOrThrow({
    where: { id: accepted.id },
  });
  await act(1, accepted.id, "confirm");
  assert.deepEqual(
    (
      await prisma.leagueSeasonTrade.findUniqueOrThrow({
        where: { id: accepted.id },
      })
    ).receiverConfirmedAt,
    confirmed.receiverConfirmedAt,
  );
  const onward = await offer(0, 2, accepted.requestedCopyId, owned(2)[0].id);
  await act(2, onward.id, "accept");
  const involved = [accepted.offeredCopyId, accepted.requestedCopyId, onward.requestedCopyId];
  const inventoryIds = copies.filter(copy => involved.includes(copy.id)).map(copy => copy.inventoryItemId);
  const ownership = () => prisma.inventoryItem.findMany({
    where: { id: { in: inventoryIds } }, orderBy: { id: "asc" },
    select: { id: true, currentOwnerId: true, locationId: true, quantity: true },
  });
  const trades = () => prisma.leagueSeasonTrade.findMany({
    where: { id: { in: [accepted.id, onward.id] } }, orderBy: { id: "asc" },
  });
  const originalOwners = await ownership();
  assert.equal(originalOwners.length, 3);
  const originalTrades = await trades();
  const auditCount = await prisma.inventoryAuditLog.count();
  await assert.rejects(act(1, accepted.id, "cancel"), /traded onward/);
  assert.deepEqual(await ownership(), originalOwners);
  assert.deepEqual(await trades(), originalTrades);
  await act(0, accepted.id, "confirm");
  await assert.rejects(act(1, accepted.id, "cancel"), /administrator/);
  const confirmedTrades = await trades();
  await assert.rejects(act(0, accepted.id, "cancel"), /traded onward/);
  assert.deepEqual(await ownership(), originalOwners);
  assert.deepEqual(await trades(), confirmedTrades);
  assert.equal(await prisma.inventoryAuditLog.count(), auditCount);
  const onwardCopy = copies.find((c) => c.id === accepted.requestedCopyId)!;
  assert.equal(
    (
      await prisma.inventoryItem.findUniqueOrThrow({
        where: { id: onwardCopy.inventoryItemId },
      })
    ).currentOwnerId,
    users[2].playerId,
  );
  await act(1, pending.id, "confirm");
  await act(1, pending.id, "cancel");
  await assert.rejects(act(1, pending.id, "cancel"), /closed/);
  const correction = (idx: number) =>
    form({
      copyId: onwardCopy.id,
      previousCardId: cards[0].id,
      cardId: cards[idx].id,
    });
  await assert.rejects(
    tx(1, (c) => correctPrinting(c, correction(1))),
    /organizer/,
  );
  await assert.rejects(
    tx(0, (c) => correctPrinting(c, correction(3))),
    /same card/,
  );
  await tx(0, (c) => correctPrinting(c, correction(1)));
  assert.equal(
    (
      await prisma.leagueOpeningCopy.findUniqueOrThrow({
        where: { id: onwardCopy.id },
      })
    ).originalCardId,
    cards[0].id,
  );
  await assert.rejects(
    prisma.inventoryItem.update({
      where: { id: onwardCopy.inventoryItemId },
      data: { quantity: 2 },
    }),
  );
  const ranksBefore = await seasonRanks(prisma, league.id, 1);
  assert.ok(ranksBefore.every((r) => !r.games));
  await tx(0, (c) =>
    seatPods(
      c,
      form({ month: 1, rollWinner: member.slice(0, 4).map((m) => m.id) }),
    ),
  );
  await assert.rejects(
    tx(0, (c) => seatPods(c, form({ month: 2 }))),
    /previous month/,
  );
  const pods = await prisma.commanderLeagueGame.findMany({
    where: { leagueId: league.id },
    include: { participants: true },
    orderBy: { podNumber: "asc" },
  });
  for (const [podIndex, pod] of pods.entries()) {
    const values: Record<string, string | number> = {
      gameId: pod.id,
      playedAt: "2027-01-12",
      absentId: podIndex === 0 ? pod.participants[3].memberId : "",
    };
    for (const [i, p] of pod.participants.entries()) {
      values["place_" + p.id] = [1, 2, 2, 4][i];
      values["result_" + p.id] = i === 0 ? "WIN" : "LOSS";
    }
    await tx(0, (c) => updatePod(c, form(values), "saveOutcome"));
    await assert.rejects(
      tx(0, (c) => updatePod(c, form(values), "finalizePod")),
      /decklist/,
    );
    for (const p of pod.participants.filter(
      (p) => p.memberId !== values.absentId,
    )) {
      const u = users[member.findIndex((m) => m.id === p.memberId)];
      const d = await prisma.deck.create({
        data: {
          ownerUserId: u.id,
          name: "January deck",
          format: "COMMANDER",
          cards: {
            create: [cards[2], cards[3]].map((card) => ({
              cardId: card.id,
              cardName: card.name,
              section: "MAINBOARD" as const,
              quantity: 10,
            })),
          },
        },
        include: { cards: { include: { card: true } } },
      });
      await prisma.commanderLeagueDeck.create({
        data: {
          leagueId: league.id,
          roundId: pod.roundId,
          memberId: p.memberId,
          archiveDeckId: d.id,
          name: d.name,
        },
      });
      const warnings = await leagueDeckOwnershipWarnings(
        prisma,
        league.id,
        u.playerId!,
        d.cards,
      );
      assert.deepEqual(
        warnings.map((w) => w.name),
        ["Command Tower"],
      );
      await tx(0, (c) =>
        updatePod(
          c,
          form({ gameId: pod.id, memberId: p.memberId }),
          "submitDeck",
        ),
      );
      await assert.rejects(
        tx(0, (c) =>
          updatePod(
            c,
            form({ gameId: pod.id, memberId: p.memberId }),
            "submitDeck",
          ),
        ),
        /already/,
      );
    }
    await tx(0, (c) => updatePod(c, form(values), "finalizePod"));
    assert.equal(
      (await seasonRanks(prisma, league.id, 1)).reduce(
        (n, r) => n + r.games,
        0,
      ),
      (podIndex + 1) * 4,
    );
  }
  const ranks = await seasonRanks(prisma, league.id, 1);
  const { topPodChoices } = await import("../lib/league-season-rules");
  const choices = topPodChoices(ranks);
  await tx(0, (c) =>
    seatPods(
      c,
      form({
        month: 2,
        rollWinner: choices.candidates.slice(0, choices.seats),
      }),
    ),
  );
  assert.equal(
    await prisma.commanderLeagueDeckSubmission.count({
      where: { participant: { game: { leagueId: league.id } } },
    }),
    7,
  );
  // Play the remaining months as tied pods. Exercise the December gate and a
  // real stored dice decision after all 24 pods have contributed exactly once.
  await assert.rejects(
    tx(0, (c) => recordPrizeRoll(c, form({}))),
    /December/,
  );
  for (let month = 2; month <= 12; month++) {
    if (month > 2) {
      const ranked = await seasonRanks(prisma, league.id, month - 1);
      const seats = topPodChoices(ranked);
      await tx(0, (c) =>
        seatPods(
          c,
          form({ month, rollWinner: seats.candidates.slice(0, seats.seats) }),
        ),
      );
    }
    const round = league.rounds.find((r) => r.monthNumber === month)!;
    const games = await prisma.commanderLeagueGame.findMany({
      where: { roundId: round.id },
      include: { participants: true },
    });
    for (const game of games) {
      const result: Record<string, string | number> = {
        gameId: game.id,
        playedAt: round.startDate.toISOString(),
      };
      for (const participant of game.participants) {
        result["result_" + participant.id] = "DRAW";
        result["place_" + participant.id] = 1;
        const userIndex = member.findIndex(
          (m) => m.id === participant.memberId,
        );
        const deck = await prisma.deck.create({
          data: {
            ownerUserId: users[userIndex].id,
            name: round.name,
            format: "COMMANDER",
            cards: {
              create: { cardId: cards[2].id, cardName: "Island", quantity: 1 },
            },
          },
        });
        await prisma.commanderLeagueDeck.create({
          data: {
            leagueId: league.id,
            roundId: round.id,
            memberId: participant.memberId,
            archiveDeckId: deck.id,
            name: deck.name,
          },
        });
        await tx(userIndex, (c) =>
          updatePod(
            c,
            form({ gameId: game.id, memberId: participant.memberId }),
            "submitDeck",
          ),
        );
      }
      await tx(0, (c) => updatePod(c, form(result), "saveOutcome"));
      await tx(0, (c) =>
        updatePod(c, form({ gameId: game.id }), "finalizePod"),
      );
    }
  }
  const finalRanks = await seasonRanks(prisma, league.id, 12);
  assert.ok(finalRanks.every((r) => r.games === 12));
  const { seasonPrizes } = await import("../lib/league-season-rules");
  let prizeCount = 26;
  while (!seasonPrizes(finalRanks, prizeCount).roll && prizeCount < 130)
    prizeCount++;
  const roll = seasonPrizes(finalRanks, prizeCount).roll;
  assert.ok(roll);
  await tx(0, (c) =>
    configureMonth(
      c,
      form({
        month: 12,
        setCode: "FIN",
        tradeLimit: 2,
        packsPerPlayer: 3,
        prizePacks: prizeCount - 26,
      }),
    ),
  );
  const winners = roll.candidates.slice(0, roll.seats);
  await tx(0, (c) => recordPrizeRoll(c, form({ rollWinner: winners })));
  const saved = await prisma.commanderLeague.findUniqueOrThrow({
    where: { id: league.id },
  });
  const finalAwards = seasonPrizes(
    finalRanks,
    prizeCount,
    saved.prizeRollWinners,
  );
  assert.equal(finalAwards.remaining, 0);
  assert.equal(
    finalAwards.awards.reduce((sum, a) => sum + a.base + Number(a.rounded), 0),
    prizeCount,
  );
  assert.deepEqual(await seasonRanks(prisma, league.id, 12), finalRanks);
  // A preexisting personal stack remains conserved and its unknown opening
  // stays unknown. Receiving stock through the normal inventory path fulfills a wish.
  const existingOwner = users[4];
  const destination = await prisma.inventoryLocation.findFirstOrThrow({
    where: { type, ownerPlayerId: existingOwner.playerId! },
  });
  await tx(4, (c) => addWish(c, form({ cardId: cards[1].id })));
  const stack = await prisma.inventoryItem.create({
    data: {
      currentOwnerId: existingOwner.playerId!,
      cardId: cards[0].id,
      quantity: 3,
      condition: "NM",
      locationId: destination.id,
    },
  });
  const regularCard = await prisma.inventoryItem.create({
    data: { currentOwnerId: existingOwner.playerId!, cardId: cards[0].id, quantity: 1, condition: "NM" },
  });
  const regularOffer = (id: string) => prisma.$transaction(db => validateProposedTrade({
    proposerPlayerId: existingOwner.playerId!, receiverPlayerId: users[0].playerId!,
    offeredLines: [{ inventoryItemId: id, quantity: 1 }], requestedLines: [],
  }, undefined, db));
  assert.equal((await regularOffer(regularCard.id)).offered[0].item.id, regularCard.id);
  await assert.rejects(regularOffer(stack.id), /only offer cards/);
  const otherPlayer = await prisma.user.findUniqueOrThrow({where:{id:users[1].id}, include:{player:true}});
  const ownerFilter = new URLSearchParams({ownerId: existingOwner.playerId!});
  const organizerRows = await readInventoryList(ownerFilter,viewer,false,seasonScope);
  const playerRows = await readInventoryList(ownerFilter,otherPlayer,false,seasonScope);
  assert.ok(organizerRows.rows.some(r => r.leagueStock?.register.some(lot => lot.id === stack.id && lot.quantity === 3)));
  assert.ok(playerRows.rows.every(r => !r.leagueStock?.register.length));
  assert.ok(
    (
      await prisma.leagueSeasonWish.findFirstOrThrow({
        where: { leagueId: league.id, memberId: member[4].id },
      })
    ).fulfilledAt,
  );
  await tx(4, (c) => addWish(c, form({ cardId: cards[0].id })));
  await tx(4, (c) =>
    registerSeasonCopy(
      c,
      form({
        inventoryItemId: stack.id,
        revision: stack.updatedAt.toISOString(),
      }),
    ),
  );
  const registered = await prisma.leagueOpeningCopy.findFirstOrThrow({
    where: { sourceInventoryItemId: stack.id },
    include: { inventoryItem: true },
  });
  assert.equal(registered.openingId, null);
  assert.equal(registered.inventoryItem.originalOpenerId, null);
  assert.equal(
    (await prisma.inventoryItem.findUniqueOrThrow({ where: { id: stack.id } }))
      .quantity,
    2,
  );
  assert.equal(registered.inventoryItem.quantity, 1);
  assert.equal(
    await prisma.leagueSeasonWish.count({
      where: { leagueId: league.id, memberId: member[4].id, fulfilledAt: null },
    }),
    1,
  );
  console.log(
    "Verified opening replay, printing corrections, physical copy ownership, wishes, monthly trade races, handoffs, refunds, deck snapshots, concessions, standings and next-month pods.",
  );
}
main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
