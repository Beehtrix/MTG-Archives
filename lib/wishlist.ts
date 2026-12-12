import {
  Card,
  DeckSection,
  InventoryLocationKind,
  Prisma,
  PrismaClient,
} from "@prisma/client";
import { isBasicLandCard } from "./card-types";
import { cardPriceUsd } from "./deck-search";
import { readWishlistDeckNeeds, readWishlistStock } from "./wishlist-queries";
import { matchesDeckCardPrinting } from "./deck-commitments";

export type WishlistCardSummary = Pick<
  Card,
  | "id"
  | "scryfallId"
  | "oracleId"
  | "name"
  | "manaCost"
  | "manaValue"
  | "typeLine"
  | "oracleText"
  | "colorIdentity"
  | "setCode"
  | "setName"
  | "collectorNumber"
  | "rarity"
  | "imageUri"
  | "prices"
>;

export type WishlistManualSource = {
  id: string;
  updatedAt?: Date | string;
  cardId: string;
  quantity: number;
  priority: string | null;
  notes: string | null;
  desiredFinish: string | null;
  desiredCondition: string | null;
  desiredLanguage: string | null;
};

export type WishlistDeckSource = {
  deckId: string;
  deckName: string;
  deckCardId: string;
  section: DeckSection;
  requiredQuantity: number;
  committedQuantity: number;
  committedToOtherDecks: number;
  missingQuantity: number;
  selectedPrinting: WishlistCardSummary | null;
  availableExact: number;
  availableOther: number;
  anotherOwnedPrintingAvailable: boolean;
  availableUncommittedCopyExists: boolean;
  commitOptions: Array<{
    inventoryItemId: string;
    locationName: string;
    quantity: number;
    exact: boolean;
  }>;
};

export type WishlistInventoryCounts = {
  ownedTotal: number;
  available: number;
  committedToDecks: number;
  committedToOtherDecks: number;
};

export type WishlistInventoryBreakdown = {
  availableByLocation: Array<{ name: string; quantity: number }>;
  committedByDeck: Array<{ name: string; quantity: number }>;
  exactOwned: number;
  exactAvailable: number;
  otherPrintingOwned: number;
  otherPrintingAvailable: number;
  otherPrintings: Array<{
    cardId: string;
    name: string;
    setCode: string;
    collectorNumber: string;
    quantity: number;
    available: number;
  }>;
};

export type WishlistGroup = {
  key: string;
  card: WishlistCardSummary;
  manualQuantity: number;
  deckQuantity: number;
  needQuantity: number;
  readyQuantity: number;
  getQuantity: number;
  inventory: WishlistInventoryCounts;
  inventoryBreakdown: WishlistInventoryBreakdown;
  estimatedPrice: number | null;
  estimatedGetCost: number | null;
  sources: {
    manual: WishlistManualSource[];
    decks: WishlistDeckSource[];
  };
  sourceLabel: string;
};

export type WishlistSummary = {
  manualRows: number;
  deckRows: number;
  needQuantity: number;
  readyQuantity: number;
  getQuantity: number;
  estimatedGetCost: number | null;
};

export type WishlistView = {
  groups: WishlistGroup[];
  summary: WishlistSummary;
};

type BuildInput = {
  manualItems: Array<WishlistManualSource & { card: WishlistCardSummary }>;
  decks: Array<{
    id: string;
    name: string;
    cards: Array<{
      id: string;
      cardId: string | null;
      scryfallId: string | null;
      oracleId: string | null;
      cardName: string;
      section: DeckSection;
      quantity: number;
      card: WishlistCardSummary | null;
      committed?: number;
      committedElsewhere?: number;
    }>;
  }>;
  inventoryItems: Array<{
    lots?: { id: string; quantity: number }[];
    id: string;
    cardId: string;
    quantity: number;
    card: {
      id: string;
      oracleId: string | null;
      name: string;
      setCode?: string | null;
      collectorNumber?: string | null;
    };
    location: {
      id: string;
      name: string;
      kind: InventoryLocationKind | string;
      deckId: string | null;
    } | null;
  }>;
};

function cardIdentity(
  card: Pick<Card, "id" | "oracleId" | "name"> | WishlistCardSummary | null,
  fallbackName?: string | null,
  fallbackOracle?: string | null,
) {
  if (card?.oracleId) return `oracle:${card.oracleId}`;
  if (fallbackOracle) return `oracle:${fallbackOracle}`;
  return `name:${(card?.name || fallbackName || "unknown").trim().replace(/\s+/g, " ").toLowerCase()}`;
}

function isDeckLocation(
  location: BuildInput["inventoryItems"][number]["location"],
) {
  return (
    location?.kind === InventoryLocationKind.DECK || Boolean(location?.deckId)
  );
}

function inventoryBreakdownForCard(
  inventoryItems: BuildInput["inventoryItems"],
  card: WishlistCardSummary,
): WishlistInventoryBreakdown {
  const key = cardIdentity(card);
  const availableLocations = new Map<string, number>();
  const committedDecks = new Map<string, number>();
  const otherPrintings = new Map<
    string,
    {
      cardId: string;
      name: string;
      setCode: string;
      collectorNumber: string;
      quantity: number;
      available: number;
    }
  >();
  let exactOwned = 0;
  let exactAvailable = 0;
  let otherPrintingOwned = 0;
  let otherPrintingAvailable = 0;

  for (const item of inventoryItems) {
    if (cardIdentity(item.card) !== key) continue;
    const deckLoc = isDeckLocation(item.location);
    const locationName = item.location?.name || "Unassigned";
    const exact = item.cardId === card.id;
    if (exact) {
      exactOwned += item.quantity;
      if (!deckLoc) exactAvailable += item.quantity;
    } else {
      otherPrintingOwned += item.quantity;
      if (!deckLoc) otherPrintingAvailable += item.quantity;
      const current = otherPrintings.get(item.cardId) ?? {
        cardId: item.cardId,
        name: item.card.name,
        setCode: item.card.setCode || "",
        collectorNumber: item.card.collectorNumber || "",
        quantity: 0,
        available: 0,
      };
      current.quantity += item.quantity;
      if (!deckLoc) current.available += item.quantity;
      otherPrintings.set(item.cardId, current);
    }
    if (deckLoc) {
      committedDecks.set(
        locationName,
        (committedDecks.get(locationName) ?? 0) + item.quantity,
      );
    } else {
      availableLocations.set(
        locationName,
        (availableLocations.get(locationName) ?? 0) + item.quantity,
      );
    }
  }

  return {
    availableByLocation: [...availableLocations.entries()].map(
      ([name, quantity]) => ({ name, quantity }),
    ),
    committedByDeck: [...committedDecks.entries()].map(([name, quantity]) => ({
      name,
      quantity,
    })),
    exactOwned,
    exactAvailable,
    otherPrintingOwned,
    otherPrintingAvailable,
    otherPrintings: [...otherPrintings.values()],
  };
}

function addCountsForCard(
  inventoryItems: BuildInput["inventoryItems"],
  card: WishlistCardSummary,
): WishlistInventoryCounts {
  const key = cardIdentity(card);
  return inventoryItems.reduce(
    (counts, item) => {
      if (cardIdentity(item.card) !== key) return counts;
      counts.ownedTotal += item.quantity;
      if (isDeckLocation(item.location))
        counts.committedToDecks += item.quantity;
      else counts.available += item.quantity;
      return counts;
    },
    {
      ownedTotal: 0,
      available: 0,
      committedToDecks: 0,
      committedToOtherDecks: 0,
    },
  );
}

export function buildWishlistView(input: BuildInput): WishlistView {
  type Stock = BuildInput["inventoryItems"];
  const byIdentity = new Map<string, Stock>();
  const byName = new Map<string, Stock>();
  const byPrinting = new Map<string, Stock>();
  function add(index: Map<string, Stock>, key: string, item: Stock[number]) {
    const bucket = index.get(key);
    if (bucket) bucket.push(item);
    else index.set(key, [item]);
  }
  for (const item of input.inventoryItems) {
    add(byIdentity, cardIdentity(item.card), item);
    add(byName, cardIdentity(null, item.card.name), item);
    add(byPrinting, item.cardId, item);
  }
  const groups = new Map<string, WishlistGroup>();
  const ensureGroup = (card: WishlistCardSummary) => {
    const key = cardIdentity(card);
    const existing = groups.get(key);
    if (existing) return existing;
    const estimatedPrice = cardPriceUsd(card as Card);
    const group: WishlistGroup = {
      key,
      card,
      manualQuantity: 0,
      deckQuantity: 0,
      needQuantity: 0,
      readyQuantity: 0,
      getQuantity: 0,
      inventory: addCountsForCard(byIdentity.get(key) ?? [], card),
      inventoryBreakdown: inventoryBreakdownForCard(byIdentity.get(key) ?? [], card),
      estimatedPrice,
      estimatedGetCost: null,
      sources: { manual: [], decks: [] },
      sourceLabel: "Manual",
    };
    groups.set(key, group);
    return group;
  };

  for (const item of input.manualItems) {
    const group = ensureGroup(item.card);
    group.manualQuantity += item.quantity;
    group.sources.manual.push({
      id: item.id,
      updatedAt: item.updatedAt,
      cardId: item.cardId,
      quantity: item.quantity,
      priority: item.priority,
      notes: item.notes,
      desiredFinish: item.desiredFinish,
      desiredCondition: item.desiredCondition,
      desiredLanguage: item.desiredLanguage,
    });
  }

  for (const deck of input.decks) {
    for (const deckCard of deck.cards) {
      if (!deckCard.card || isBasicLandCard(deckCard.card)) continue;
      const equivalents = deckCard.oracleId
        ? byIdentity.get(cardIdentity(null, null, deckCard.oracleId))
        : byName.get(cardIdentity(null, deckCard.cardName));
      const matching = [...new Set([...(byPrinting.get(deckCard.cardId ?? "") ?? []), ...(equivalents ?? [])])];
      const committedQuantity = deckCard.committed ?? matching.reduce((total, item) => {
        if (item.location?.deckId !== deck.id) return total;
        return matchesDeckCardPrinting(deckCard, item)
          ? total + item.quantity
          : total;
      }, 0);
      const committedToOtherDecks = deckCard.committedElsewhere ?? matching.reduce(
        (total, item) => {
          if (!item.location?.deckId || item.location.deckId === deck.id)
            return total;
          return matchesDeckCardPrinting(deckCard, item)
            ? total + item.quantity
            : total;
        },
        0,
      );
      const missingQuantity = Math.max(
        0,
        deckCard.quantity - committedQuantity,
      );
      if (missingQuantity <= 0) continue;
      const commitOptions = matching
        .filter(
          (item) =>
            !isDeckLocation(item.location) &&
            matchesDeckCardPrinting(deckCard, item),
        )
        .flatMap((item) => (item.lots ?? [item]).map(lot => ({
          inventoryItemId: lot.id,
          locationName: item.location?.name || "Unassigned",
          quantity: lot.quantity,
          exact: item.cardId === deckCard.cardId,
        })));
      const availableExact = commitOptions
        .filter((option) => option.exact)
        .reduce((sum, option) => sum + option.quantity, 0);
      const availableOther = commitOptions
        .filter((option) => !option.exact)
        .reduce((sum, option) => sum + option.quantity, 0);
      const group = ensureGroup(deckCard.card);
      group.deckQuantity += missingQuantity;
      group.sources.decks.push({
        deckId: deck.id,
        deckName: deck.name,
        deckCardId: deckCard.id,
        section: deckCard.section,
        requiredQuantity: deckCard.quantity,
        committedQuantity,
        committedToOtherDecks,
        missingQuantity,
        selectedPrinting: deckCard.card,
        availableExact,
        availableOther,
        anotherOwnedPrintingAvailable: availableOther > 0,
        availableUncommittedCopyExists: availableExact + availableOther > 0,
        commitOptions,
      });
    }
  }

  for (const group of groups.values()) {
    group.needQuantity = group.manualQuantity + group.deckQuantity;
    group.readyQuantity = Math.min(
      group.deckQuantity,
      group.inventory.available,
    );
    const deckCopiesToGet = Math.max(
      0,
      group.deckQuantity - group.readyQuantity,
    );
    group.getQuantity = group.manualQuantity + deckCopiesToGet;
    group.sourceLabel = [
      group.manualQuantity > 0 ? "Manual" : "",
      group.deckQuantity > 0 ? "Deck" : "",
    ]
      .filter(Boolean)
      .join(" + ");
    group.estimatedGetCost =
      group.estimatedPrice === null
        ? null
        : group.getQuantity * group.estimatedPrice;
  }

  const ordered = [...groups.values()].sort(
    (a, b) =>
      b.needQuantity - a.needQuantity || a.card.name.localeCompare(b.card.name),
  );
  const knownCosts = ordered
    .map((g) => g.estimatedGetCost)
    .filter((value): value is number => value !== null);
  return {
    groups: ordered,
    summary: {
      manualRows: input.manualItems.length,
      deckRows: ordered.reduce(
        (sum, group) => sum + group.sources.decks.length,
        0,
      ),
      needQuantity: ordered.reduce((sum, group) => sum + group.needQuantity, 0),
      readyQuantity: ordered.reduce(
        (sum, group) => sum + group.readyQuantity,
        0,
      ),
      getQuantity: ordered.reduce((sum, group) => sum + group.getQuantity, 0),
      estimatedGetCost: knownCosts.length
        ? knownCosts.reduce((sum, value) => sum + value, 0)
        : null,
    },
  };
}

const cardSelect = {
  id: true,
  scryfallId: true,
  oracleId: true,
  name: true,
  manaCost: true,
  manaValue: true,
  typeLine: true,
  oracleText: true,
  colorIdentity: true,
  setCode: true,
  setName: true,
  collectorNumber: true,
  rarity: true,
  imageUri: true,
  prices: true,
} as const;

export function getWishlistView(
  prisma: PrismaClient | Prisma.TransactionClient,
  ownerUserId: string,
  ownerPlayerId: string | null | undefined,
  reason: "combined" | "manual" | "decks" = "combined",
) {
  // A deck edit or stock move between demand and hydration must not mix snapshots.
  if ("$transaction" in prisma) {
    return prisma.$transaction(tx => readWishlistView(tx, ownerUserId, ownerPlayerId, reason), {
      isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
      timeout: 30_000,
    });
  }
  return readWishlistView(prisma, ownerUserId, ownerPlayerId, reason);
}

async function readWishlistView(
  prisma: Pick<PrismaClient, "wishlistItem" | "deckCard" | "$queryRaw">,
  ownerUserId: string,
  ownerPlayerId: string | null | undefined,
  reason: "combined" | "manual" | "decks" = "combined",
) {
  const [manualItems, needs] = await Promise.all([
    reason === "decks" ? [] : prisma.wishlistItem.findMany({
      where: { ownerUserId },
      include: { card: { select: cardSelect } },
      orderBy: { updatedAt: "desc" },
    }),
    reason === "manual" ? [] : readWishlistDeckNeeds(prisma, ownerUserId, ownerPlayerId ?? null),
  ]);
  const quantities = new Map(needs.map(need => [need.id, need]));
  const rows = needs.length ? await prisma.deckCard.findMany({
    where: { id: { in: needs.map(need => need.id) }, deck: { ownerUserId, commanderLeagueDeck: null } },
    select: {
      id: true, cardId: true, scryfallId: true, oracleId: true, cardName: true, section: true, quantity: true,
      card: { select: cardSelect }, deck: { select: { id: true, name: true } },
    },
    orderBy: [{ deckId: "asc" }, { id: "asc" }],
  }) : [];
  const wanted = manualItems.map(({ card }) => ({ id: card.id, name: card.name, oracle: card.oracleId, options: false }));
  const decks = new Map<string, BuildInput["decks"][number]>();
  for (const row of rows) {
    if (!row.card || isBasicLandCard(row.card)) continue;
    wanted.push({ id: row.card.id, name: row.card.name, oracle: row.card.oracleId, options: false });
    wanted.push({ id: row.card.id, name: row.cardName, oracle: row.oracleId, options: true });
    const deck = decks.get(row.deck.id) ?? { ...row.deck, cards: [] };
    const need = quantities.get(row.id)!;
    deck.cards.push({ ...row, committed: need.committed, committedElsewhere: need.committedElsewhere });
    decks.set(deck.id, deck);
  }
  const inventoryItems = ownerPlayerId ? await readWishlistStock(prisma, ownerPlayerId, wanted) : [];
  return buildWishlistView({ manualItems, decks: [...decks.values()], inventoryItems });
}
