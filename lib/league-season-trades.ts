import { Prisma } from "@prisma/client";
import { bulkReservations } from "./bulk-cleanup-service";
import { field, whole, type SeasonContext } from "./league-season";
import { personalSeasonLocation } from "./league-season-storage";
import { lockInventoryDestinations } from "./inventory-capacity";
import { recordInventoryAudit } from "./inventory-audit";

export const wishNameKey = (name: string) => name.trim().toLowerCase();
export async function fulfillSeasonWishes(
  ctx: SeasonContext,
  memberId: string,
  names: string[],
) {
  await ctx.tx.leagueSeasonWish.updateMany({
    where: {
      leagueId: ctx.league.id,
      memberId,
      nameKey: { in: names.map(wishNameKey) },
      fulfilledAt: null,
    },
    data: { fulfilledAt: new Date() },
  });
}

export async function addWish(ctx: SeasonContext, form: FormData) {
  const card = await ctx.tx.card.findUniqueOrThrow({
    where: { id: field(form, "cardId") },
    select: { name: true },
  });
  const where = {
    leagueId: ctx.league.id,
    memberId: ctx.member.id,
    nameKey: wishNameKey(card.name),
    fulfilledAt: null,
  };
  if (!(await ctx.tx.leagueSeasonWish.findFirst({ where })))
    await ctx.tx.leagueSeasonWish.create({
      data: { ...where, cardName: card.name },
    });
}

export async function changeSeasonTrade(
  ctx: SeasonContext,
  form: FormData,
  action: string,
) {
  const { tx, league, member } = ctx;
  const leagueId = league.id;
  if (action === "offer") {
    const month = whole(form, "month", 1, 12);
    const offeredCopyId = field(form, "offeredCopyId"),
      requestedCopyId = field(form, "requestedCopyId");
    const copies = await tx.leagueOpeningCopy.findMany({
      where: {
        id: { in: [offeredCopyId, requestedCopyId] },
        leagueId,
        inventoryItem: {
          quantity: 1,
          location: { active: true, type: ctx.type },
        },
      },
      include: { inventoryItem: true },
    });
    const offered = copies.find((c) => c.id === offeredCopyId),
      requested = copies.find((c) => c.id === requestedCopyId);
    const receiver = league.members.find(
      (m) => m.user.playerId === requested?.inventoryItem.currentOwnerId,
    );
    if (
      !offered ||
      !requested ||
      offered.inventoryItem.currentOwnerId !== member.user.playerId ||
      !receiver ||
      (form.has("receiverMemberId") && receiver.id !== field(form, "receiverMemberId")) ||
      receiver.id === member.id
    )
      throw new Error(
        "Choose one of your League copies and one copy from another season player.",
      );
    await tx.leagueSeasonTrade.create({
      data: {
        leagueId,
        month,
        proposerId: member.id,
        receiverId: receiver.id,
        offeredCopyId,
        requestedCopyId,
      },
    });
    return;
  }
  const trade = await tx.leagueSeasonTrade.findFirstOrThrow({
    where: { id: field(form, "tradeId"), leagueId },
    include: {
      offeredCopy: {
        include: { inventoryItem: { include: { card: true, location: true } } },
      },
      requestedCopy: {
        include: { inventoryItem: { include: { card: true, location: true } } },
      },
    },
  });
  const proposer = league.members.find((m) => m.id === trade.proposerId);
  const receiver = league.members.find((m) => m.id === trade.receiverId);
  if (!proposer?.user.playerId || !receiver?.user.playerId)
    throw new Error("Both players must have active season inventory.");
  const participant = [trade.proposerId, trade.receiverId].includes(member.id);
  const where = { id: trade.id };
  if (trade.cancelledAt) throw new Error("This trade is already closed.");
  if (action === "confirm") {
    if (!trade.acceptedAt || !participant)
      throw new Error("Only participants can confirm an accepted trade.");
    const key =
      member.id === trade.proposerId
        ? "proposerConfirmedAt"
        : "receiverConfirmedAt";
    if (!trade[key])
      await tx.leagueSeasonTrade.update({ where, data: { [key]: new Date() } });
    return;
  }
  const now = new Date();
  const pair = [
    { proposerId: proposer.id, receiverId: receiver.id },
    { proposerId: receiver.id, receiverId: proposer.id },
  ];
  const active = {
    leagueId,
    month: trade.month,
    acceptedAt: { not: null },
    cancelledAt: null,
  };
  const accepting = action === "accept";
  if (accepting) {
    if (trade.receiverId !== member.id || trade.acceptedAt)
      throw new Error("Only the recipient can accept a pending offer.");
    const round = await tx.commanderLeagueRound.findUniqueOrThrow({
      where: { leagueId_monthNumber: { leagueId, monthNumber: trade.month } },
    });
    if (round.tradeLimit === null)
      throw new Error("Set this month's pair limit before accepting.");
    if (
      (await tx.leagueSeasonTrade.count({ where: { ...active, OR: pair } })) >=
      round.tradeLimit
    )
      throw new Error(
        "This pair has used all of its slots for the selected month.",
      );
    const copyIds = [trade.offeredCopyId, trade.requestedCopyId];
    if (
      await tx.leagueSeasonTrade.count({
        where: {
          ...active,
          OR: [
            { offeredCopyId: { in: copyIds } },
            { requestedCopyId: { in: copyIds } },
          ],
        },
      })
    )
      throw new Error(
        "A selected physical copy has already traded in this League month.",
      );
  } else {
    if (trade.proposerConfirmedAt && trade.receiverConfirmedAt)
      ctx.requireAdmin();
    else if (!participant && !ctx.organizer)
      throw new Error(
        "Only a participant or the organizer can cancel this trade.",
      );
    if (!trade.acceptedAt) {
      await tx.leagueSeasonTrade.update({
        where,
        data: { cancelledAt: now, cancelledByUserId: ctx.userId },
      });
      return;
    }
  }
  const moves = [
    {
      copy: trade.offeredCopy,
      from: accepting ? proposer : receiver,
      to: accepting ? receiver : proposer,
    },
    {
      copy: trade.requestedCopy,
      from: accepting ? receiver : proposer,
      to: accepting ? proposer : receiver,
    },
  ];
  const itemIds = moves.map(({ copy }) => copy.inventoryItemId).sort();
  await tx.$queryRaw`SELECT id FROM "InventoryItem" WHERE id IN (${Prisma.join(itemIds)}) ORDER BY id FOR UPDATE`;
  if (!accepting) {
    const copyIds = moves.map(({ copy }) => copy.id);
    const onward = await tx.leagueSeasonTrade.findFirst({
      where: {
        leagueId,
        acceptedAt: { gt: trade.acceptedAt! },
        cancelledAt: null,
        OR: [{ offeredCopyId: { in: copyIds } }, { requestedCopyId: { in: copyIds } }],
      },
      select: { id: true },
    });
    if (onward) throw new Error(
      "This trade cannot be reversed because a copy was traded onward. Both copies and the original monthly slot remain as they are.",
    );
  }
  const reservations = await bulkReservations(tx, itemIds);
  const destinations = await Promise.all(
    moves.map((m) => personalSeasonLocation(tx, m.to.user.playerId!, ctx.type)),
  );
  await lockInventoryDestinations(
    tx,
    destinations.map((l) => l.id),
  );
  for (const [index, { copy, from, to }] of moves.entries()) {
    const item = copy.inventoryItem;
    if ((reservations.get(item.id) ?? 0) > 0)
      throw new Error("A selected physical copy is reserved in an existing trade.");
    await tx.$queryRaw`SELECT set_config('mtg.league_copy_write', ${item.id}, true)`;
    const changed = await tx.inventoryItem.updateMany({
      where: {
        id: item.id,
        currentOwnerId: from.user.playerId!,
        quantity: 1,
        location: { active: true, type: ctx.type },
      },
      data: {
        currentOwnerId: to.user.playerId!,
        locationId: destinations[index].id,
        locationSection: null,
      },
    });
    if (changed.count !== 1)
      throw new Error(
        "A selected copy is no longer held in the expected player's League inventory.",
      );
    await recordInventoryAudit({
      tx,
      inventoryItemId: item.id,
      actingUserId: ctx.userId,
      action: accepting ? "league_trade_accepted" : "league_trade_reversed",
      metadata: { leagueTradeId: trade.id },
      before: {
        currentOwnerId: from.user.playerId,
        locationId: item.locationId,
      },
      after: {
        currentOwnerId: to.user.playerId,
        locationId: destinations[index].id,
      },
    });
    if (accepting) await fulfillSeasonWishes(ctx, to.id, [item.card.name]);
  }
  await tx.leagueSeasonTrade.update({
    where,
    data: accepting
      ? { acceptedAt: now }
      : { cancelledAt: now, cancelledByUserId: ctx.userId },
  });
}
