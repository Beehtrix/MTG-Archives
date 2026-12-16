import type { FoilStatus, Prisma } from "@prisma/client";
import { buildLocationPathMap } from "./inventory-locations";
import { countActiveCollectorWishes } from "./active-collector-wishes";
import { formatSelectedPrice, selectPreferredCardPrice } from "./price-history";

export type DetailTarget = {
  name: string;
  cardId?: string | null;
  scryfallId?: string;
  oracleId?: string | null;
  finish?: FoilStatus;
};

export async function readCardDetail(
  db: Prisma.TransactionClient,
  viewer: { id: string; playerId: string | null; preferredPriceProvider: string | null },
  target: DetailTarget,
) {
  const card: Prisma.CardWhereInput = target.cardId ? { id: target.cardId }
    : target.scryfallId ? { scryfallId: target.scryfallId }
    : target.oracleId ? { oracleId: target.oracleId }
    : { name: { equals: target.name, mode: "insensitive" } };
  const exact = Boolean(target.cardId || target.scryfallId);
  const printings = await db.card.findMany({
    where: card,
    select: { id: true, name: true, scryfallId: true, setCode: true, collectorNumber: true, prices: true },
    orderBy: [{ setCode: "asc" }, { collectorNumber: "asc" }, { id: "asc" }],
  });
  const name = printings[0]?.name ?? target.name;
  const nameFilter = { equals: name, mode: "insensitive" as const };
  const scryfallIds = target.scryfallId ? [target.scryfallId] : printings.flatMap(row => row.scryfallId ? [row.scryfallId] : []);
  const [stock, locations, manual, trade, collector, decks] = await Promise.all([
    viewer.playerId ? db.inventoryItem.groupBy({
      by: ["locationId", "locationSection"],
      where: { currentOwnerId: viewer.playerId, card, quantity: { gt: 0 }, foilStatus: target.finish },
      _sum: { quantity: true },
      orderBy: [{ locationId: "asc" }, { locationSection: "asc" }],
    }) : [],
    viewer.playerId ? db.inventoryLocation.findMany({
      where: { ownerPlayerId: viewer.playerId },
      select: { id: true, name: true, parentLocationId: true },
    }) : [],
    db.wishlistItem.aggregate({ where: { ownerUserId: viewer.id, card }, _sum: { quantity: true } }),
    db.tradeWishlistItem.aggregate({ where: { ownerUserId: viewer.id, status: "OPEN", card }, _sum: { quantity: true } }),
    countActiveCollectorWishes(db, viewer.id, { cardName: name }),
    db.deckCard.findMany({
      where: { deck: { ownerUserId: viewer.id, commanderLeagueDeck: null }, OR: [
        { card },
        ...(!exact ? [{ cardId: null, cardName: nameFilter }] : []),
        { cardId: null, scryfallId: { in: scryfallIds } },
      ] },
      select: { id: true, deck: { select: { name: true } }, section: true, quantity: true },
      orderBy: [{ deck: { name: "asc" } }, { section: "asc" }, { id: "asc" }],
    }),
  ]);
  const paths = buildLocationPathMap(locations);
  return {
    printings: printings.map(printing => ({
      id: printing.id, setCode: printing.setCode, collectorNumber: printing.collectorNumber,
      prices: (["NONFOIL", "FOIL", "ETCHED"] as const)
        .filter(finish => !target.finish || finish === target.finish)
        .flatMap(finish => {
          const price = selectPreferredCardPrice([], printing.prices, {
            finish: finish === "NONFOIL" ? "normal" : finish.toLowerCase(),
            preferredProvider: viewer.preferredPriceProvider ?? undefined, strictFinish: true,
          });
          return price ? [finish.toLowerCase() + " " + formatSelectedPrice(price)] : [];
        }),
    })),
    copies: stock.map(row => ({
      locationId: row.locationId,
      location: row.locationId ? paths.get(row.locationId) ?? "Location unavailable" : "Unassigned",
      section: row.locationSection, quantity: row._sum.quantity ?? 0,
    })),
    manual: manual._sum.quantity ?? 0,
    trade: trade._sum.quantity ?? 0,
    collector,
    decks: decks.map(row => ({ id: row.id, name: row.deck.name, section: row.section, quantity: row.quantity })),
  };
}

export type PersonalCardDetail = Awaited<ReturnType<typeof readCardDetail>>;
