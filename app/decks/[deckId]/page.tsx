import { formatMoney } from "@/lib/format-money";
export const dynamic = "force-dynamic";

import Link from "next/link";
import { DeckStorageDestination } from "@/components/DeckStorageDestination";
import { getStorageLocations } from "@/lib/storage-summary";
import { scannerCapacityDestinations } from "@/lib/scanner-capacity";
import { notFound } from "next/navigation";
import {
  DeckFormat,
  DeckSection,
  FoilStatus,
  InventoryLocationKind,
  Visibility,
} from "@prisma/client";
import { DeckEnvironmentNav } from "@/components/league/LeagueNav";
import { leagueStockLocation } from "@/lib/league-inventory-scope";
import { sharedDeckTagId } from "@/lib/deck-tags";
import { SubmitButton } from "@/components/feedback/SubmitButton";
import { getAccessScope, getCurrentUser } from "@/lib/auth";
import { ColorIdentitySymbols } from "@/components/mtg/ColorIdentitySymbols";
import {
  buildDeckFolderOptions,
  calculateDeckColorIdentity,
  folderSelectLabel,
} from "@/lib/deck-folders";
import {
  canManageDeck,
  canViewDeck,
  deckFormatLabel,
  deckSections,
  deckSectionQuantityTotals,
  deckTotalQuantity,
  isDeckTotalSection,
  summarizeDeckCardOwnership,
  summarizeEffectiveDeckCoverage,
} from "@/lib/decks";
import { bracketSelectOptions, formatDeckBracket } from "@/lib/deck-brackets";
import {
  getDeckCommittedSummary,
  isNormalInventoryLocation,
} from "@/lib/deck-inventory";
import {
  isDeckLocation,
  matchesDeckCardPrinting,
} from "@/lib/deck-commitments";
import { bulkReservations } from "@/lib/bulk-cleanup-service";
import { deckRowStock } from "@/lib/deck-committed-printings";
import { cardPriceNumber } from "@/lib/deck-view";
import {
  ensureDefaultLocation,
  getLocationsForOwner,
} from "@/lib/inventory-locations";
import { prisma } from "@/lib/prisma";
import { leagueDeckOwnershipWarnings } from "@/lib/league-deck-ownership";
import { getLeaguePoolAvailability } from "@/lib/commander-league-inventory";
import { activeDeckTradeStatuses } from "@/lib/deck-write-fence";
import { resolveDeckVisibility, visibilityLabel } from "@/lib/visibility";
import { deckTagsText } from "@/lib/deck-tags";
import {
  matchCommittedDeckPrintings,
  deleteDeck,
  returnAllCommittedDeckInventory,
  updateDeck,
} from "../actions";
import { DeckActionPanels } from "@/components/DeckActionPanels";
import { DeckCardPicker } from "@/components/DeckCardPicker";
import {
  DeckListEditor,
  type DeckReturnLocation,
} from "@/components/DeckListEditor";
import { DeckBannerEditor } from "@/components/DeckBannerEditor";
import { DeckToolsNav } from "@/components/DeckToolsNav";
import {
  cn,
  filterDangerButtonClass,
  filterFieldClass,
  filterInputClass,
  filterPrimaryButtonClass,
  filterSelectClass,
  filterTextareaClass,
} from "@/components/filterStyles";

type DeckPageInventoryItem = {
  id: string;
  cardId: string;
  quantity: number;
  locationId: string | null;
  updatedAt: Date;
  locationSection: string | null;
  foilStatus: FoilStatus;
  card: {
    id: string;
    oracleId: string | null;
    name: string;
    setCode: string;
    collectorNumber: string;
  };
  location: {
    id: string;
    name: string;
    kind: InventoryLocationKind;
    deckId: string | null;
  } | null;
};

function normalizeDeckMatchName(name: string) {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

function unique<T>(values: Array<T | null | undefined>) {
  return [...new Set(values.filter((value): value is T => Boolean(value)))];
}

function deckCardArtCrop(card: {
  imageUris: unknown;
  imageUri: string | null;
}) {
  const images = card.imageUris as
    { art_crop?: string; normal?: string; small?: string } | null | undefined;
  return images?.art_crop ?? images?.normal ?? card.imageUri ?? "";
}

function candidatesForDeckCard(
  deckCard: {
    cardId?: string | null;
    oracleId?: string | null;
    cardName: string;
  },
  maps: {
    byCardId: Map<string, DeckPageInventoryItem[]>;
    byOracleId: Map<string, DeckPageInventoryItem[]>;
    byName: Map<string, DeckPageInventoryItem[]>;
  },
) {
  const seen = new Set<string>();
  const candidates: DeckPageInventoryItem[] = [];
  function push(items: DeckPageInventoryItem[] | undefined) {
    for (const item of items ?? []) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      candidates.push(item);
    }
  }
  if (deckCard.cardId) push(maps.byCardId.get(deckCard.cardId));
  if (deckCard.oracleId) push(maps.byOracleId.get(deckCard.oracleId));
  if (!deckCard.oracleId) {
    push(maps.byName.get(normalizeDeckMatchName(deckCard.cardName)));
  }
  return candidates;
}

function DeckHealthCard({
  label,
  value,
  detail,
  percent,
  tone,
}: {
  label: string;
  value: string;
  detail: string;
  percent?: number;
  tone: "emerald" | "amber" | "cyan";
}) {
  const bar =
    tone === "emerald"
      ? "bg-emerald-400"
      : tone === "amber"
        ? "bg-amber-300"
        : "bg-cyan-300";
  return (
    <div className="min-w-0 rounded-md border border-[var(--app-border)] bg-[var(--app-surface-2)] px-3 py-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 break-words">
          <p className="text-xs uppercase tracking-wide text-[var(--app-muted)]">
            {label}
          </p>
          <p className="mt-1 text-sm text-[var(--app-muted)]">{detail}</p>
        </div>
        <p className="text-xl font-semibold">{value}</p>
      </div>
      {percent !== undefined && <div className="mt-3 h-2 overflow-hidden rounded-full bg-[#070b09]">
        <div
          className={cn("h-full rounded-full", bar)}
          style={{ width: `${Math.max(0, Math.min(100, percent))}%` }}
        />
      </div>}
    </div>
  );
}

export default async function DeckDetailPage({
  params,
}: {
  params: Promise<{ deckId: string }>;
}) {
  const user = await getCurrentUser();
  const scope = user ? await getAccessScope(user) : null;
  const { deckId } = await params;
  const deck = await prisma.deck.findUnique({
    where: { id: deckId },
    include: {
      ownerUser: true,
      tags: { include: { tag: true }, orderBy: { tag: { name: "asc" } } },
      cards: {
        include: {
          card: true,
        },
        orderBy: [{ section: "asc" }, { cardName: "asc" }],
      },
      commanderLeagueDeck: {
        include: {
          round: true,
          member: { include: { user: true } },
          submissions: { select: { id: true } },
          league: {
            include: {
              seasonLocationType: { select: { name: true } },
              members: {
                where: { userId: user?.id ?? "__anonymous__", active: true },
              },
            },
          },
        },
      },
    },
  });
  if (!deck || !canViewDeck(user, deck, scope?.mode === "admin")) notFound();

  const leagueDeck = deck.commanderLeagueDeck;
  const memberLeague = leagueDeck?.league.members.length ? leagueDeck.league : null;
  const leagueDeckList = memberLeague ? `/league/${memberLeague.id}/decks` : null;
  const leagueAdmin = leagueDeck?.league.members?.some(
    (member) => member.role === "ADMIN",
  );
  const leagueLocked = Boolean(leagueDeck?.submissions.length);
  const reservedForTrade = Boolean(user && canManageDeck(user, deck, scope?.mode === "admin") &&
    await prisma.tradeDeckBundle.findFirst({ where: { deckId, trade: { status: { in: activeDeckTradeStatuses } } }, select: { id: true } }));
  const canEdit =
    (canManageDeck(user, deck, scope?.mode === "admin") ||
      Boolean(leagueAdmin)) &&
    !leagueLocked && !reservedForTrade;
  const inventoryCommitmentEnabled = !leagueDeck;
  const folderOptions = canEdit && !leagueDeck
    ? buildDeckFolderOptions(
        await prisma.deckFolder.findMany({
          where: { ownerUserId: deck.ownerUserId },
          orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
        }),
      )
    : [];
  const deckColorIdentity = calculateDeckColorIdentity(deck.cards, deck.format);
  const effectiveVisibility = resolveDeckVisibility(
    deck.ownerUser.deckDefaultVisibility,
    deck.visibility,
  );
  const inventoryOwnerId = (leagueDeck ? memberLeague : canEdit) ? deck.ownerUser.playerId : null;
  if (inventoryOwnerId && !leagueDeck) await ensureDefaultLocation(prisma, inventoryOwnerId);

  const deckCardIds = unique(deck.cards.map((card) => card.cardId));
  const deckOracleIds = unique(deck.cards.map((card) => card.oracleId));
  const genericDeckNames = unique(
    deck.cards
      .filter((card) => !card.oracleId)
      .map((card) => card.cardName.trim().replace(/\s+/g, " ")),
  );
  const inventoryWhereClauses = [
    deckCardIds.length ? { cardId: { in: deckCardIds } } : null,
    deckOracleIds.length ? { card: { oracleId: { in: deckOracleIds } } } : null,
    genericDeckNames.length
      ? { card: { name: { in: genericDeckNames } } }
      : null,
  ].filter((clause): clause is NonNullable<typeof clause> => Boolean(clause));
  const inventoryItems: DeckPageInventoryItem[] =
    inventoryOwnerId && inventoryWhereClauses.length
      ? await prisma.inventoryItem.findMany({
          where: {
            currentOwnerId: inventoryOwnerId,
            ...(memberLeague ? { location: leagueStockLocation(memberLeague.id, memberLeague.seasonLocationType?.name) } : {}),
            quantity: { gt: 0 },
            OR: inventoryWhereClauses,
          },
          select: {
            id: true,
            cardId: true,
            quantity: true,
            locationId: true,
            locationSection: true,
            updatedAt: true,
            foilStatus: true,
            card: {
              select: {
                id: true,
                oracleId: true,
                name: true,
                setCode: true,
                collectorNumber: true,
              },
            },
            location: {
              select: {
                id: true,
                name: true,
                kind: true,
                deckId: true,
              },
            },
          },
        })
      : [];
  const inventoryMaps = inventoryItems.reduce(
    (maps, item) => {
      const byCard = maps.byCardId.get(item.cardId) ?? [];
      byCard.push(item);
      maps.byCardId.set(item.cardId, byCard);
      if (item.card.oracleId) {
        const byOracle = maps.byOracleId.get(item.card.oracleId) ?? [];
        byOracle.push(item);
        maps.byOracleId.set(item.card.oracleId, byOracle);
      }
      const normalizedName = normalizeDeckMatchName(item.card.name);
      const byName = maps.byName.get(normalizedName) ?? [];
      byName.push(item);
      maps.byName.set(normalizedName, byName);
      return maps;
    },
    {
      byCardId: new Map<string, DeckPageInventoryItem[]>(),
      byOracleId: new Map<string, DeckPageInventoryItem[]>(),
      byName: new Map<string, DeckPageInventoryItem[]>(),
    },
  );
  if (process.env.DEBUG_DECK_PERFORMANCE === "true") {
    console.info("[deck-detail] diagnostics", {
      deckId: deck.id,
      deckCardCount: deck.cards.length,
      inventoryCandidateCount: inventoryItems.length,
      exactCardKeys: deckCardIds.length,
      oracleKeys: deckOracleIds.length,
      genericNameKeys: genericDeckNames.length,
    });
  }
  const normalReturnLocations: DeckReturnLocation[] = canEdit && inventoryCommitmentEnabled && deck.ownerUser.playerId
    ? await scannerCapacityDestinations(prisma, await getStorageLocations(prisma,
        (await getLocationsForOwner(prisma, deck.ownerUser.playerId)).filter(isNormalInventoryLocation)))
    : [];
  const committedSummary = inventoryCommitmentEnabled && canEdit && deck.ownerUser.playerId
    ? await getDeckCommittedSummary(prisma, {
        deckId: deck.id,
        ownerPlayerId: deck.ownerUser.playerId,
      })
    : {
        deckLocation: null,
        committedEntries: 0,
        committedQuantity: 0,
        byCardId: {},
      };
  const sectionTotals = deckSectionQuantityTotals(deck.cards);
  const pricedCards = deck.cards
    .filter((deckCard) => isDeckTotalSection(deckCard.section))
    .map((deckCard) => {
      const price = cardPriceNumber(deckCard.card?.prices);
      return price == null ? null : price * deckCard.quantity;
    })
    .filter((price): price is number => price !== null);
  const estimatedPrice = pricedCards.length
    ? pricedCards.reduce((total, price) => total + price, 0)
    : null;
  const manaValueCards = deck.cards.filter(
    (deckCard) =>
      isDeckTotalSection(deckCard.section) &&
      typeof deckCard.card?.manaValue === "number",
  );
  const averageManaValue = manaValueCards.length
    ? manaValueCards.reduce(
        (total, deckCard) =>
          total + (deckCard.card?.manaValue ?? 0) * deckCard.quantity,
        0,
      ) /
      manaValueCards.reduce((total, deckCard) => total + deckCard.quantity, 0)
    : null;
  const usesCommander =
    deck.format === DeckFormat.COMMANDER || sectionTotals.COMMANDER > 0;
  const seasonMember = leagueDeck?.league.members[0];
  const showSeasonInventory = Boolean(leagueDeck?.league.seasonLocationTypeId && seasonMember);
  const ownershipWarnings = showSeasonInventory && leagueDeck?.member.user.playerId
    ? await leagueDeckOwnershipWarnings(prisma, leagueDeck.leagueId, leagueDeck.member.user.playerId, deck.cards) : [];
  const leaguePool = leagueDeck && (!leagueDeck.league.seasonLocationTypeId || showSeasonInventory)
    ? await getLeaguePoolAvailability(leagueDeck.leagueId, deck.cards.map((entry) => ({
        id: entry.cardId ?? entry.id,
        name: entry.cardName,
        oracleId: entry.oracleId,
      })))
    : null;
  const storagePaths = new Map(normalReturnLocations.map(location => [location.id, location.name]));
  const held = canEdit && inventoryCommitmentEnabled ? await bulkReservations(prisma, inventoryItems.map(item => item.id)) : new Map<string, number>();
  const { plans, lots } = deckRowStock(deck.cards, inventoryItems.filter(item => item.location?.deckId === deck.id));
  const committedPrintingPlans = new Map(plans.map(plan => [plan.rowId, plan]));
  const mismatchedPrintings = [...committedPrintingPlans.values()].filter(plan => plan.changed).length;
  const editorRows = deck.cards.map((deckCard) => {
    const rowInventoryItems = candidatesForDeckCard(deckCard, inventoryMaps);
    const owned = summarizeDeckCardOwnership(
      deckCard,
      rowInventoryItems,
      deck.id,
    );
    const matchingItems = rowInventoryItems
      .map((item) => ({
        item,
        matchType: matchesDeckCardPrinting(deckCard, {
          id: item.id,
          cardId: item.cardId,
          quantity: item.quantity,
          card: item.card,
          location: item.location,
        }),
      }))
      .filter(
        (entry): entry is typeof entry & { matchType: "exact" | "other" } =>
          entry.matchType !== null,
      );
    const commitOptions = matchingItems
      .filter(({ item }) => !isDeckLocation(item.location) && (!item.locationId || storagePaths.has(item.locationId)) && item.quantity > (held.get(item.id) ?? 0))
      .map(({ item, matchType }) => ({
        inventoryItemId: item.id,
        revision: item.updatedAt.toISOString(),
        locationName: storagePaths.get(item.locationId ?? "") ?? "Unassigned",
        locationSection: item.locationSection,
        foilStatus: item.foilStatus,
        quantity: item.quantity - (held.get(item.id) ?? 0),
        cardName: item.card.name,
        setCode: item.card.setCode,
        collectorNumber: item.card.collectorNumber,
        matchType,
      }));
    const returnOptions = matchingItems
      .filter(({ item }) => lots.get(deckCard.id)?.has(item.id) && item.quantity > (held.get(item.id) ?? 0))
      .map(({ item }) => ({
        inventoryItemId: item.id,
        revision: item.updatedAt.toISOString(),
        locationName: item.location?.name ?? "Deck",
        foilStatus: item.foilStatus,
        quantity: Math.min(lots.get(deckCard.id)!.get(item.id)!, item.quantity - (held.get(item.id) ?? 0)),
        cardName: item.card.name,
        setCode: item.card.setCode,
        collectorNumber: item.card.collectorNumber,
      }));
    return {
      id: deckCard.id,
      cardName: deckCard.cardName,
      leaguePoolStatus: leaguePool?.get(deckCard.cardId ?? deckCard.id)?.status,
      section: deckCard.section,
      quantity: deckCard.quantity,
      notes: deckCard.notes,
      isCommander: deckCard.isCommander,
      exactOwned: owned.exactOwned,
      otherOwned: owned.otherOwned,
      available: owned.available,
      availableExact: owned.availableExact,
      availableOther: owned.availableOther,
      committedToThisDeck: committedPrintingPlans.get(deckCard.id)?.committed ?? 0,
      committedToOtherDecks: owned.committedToOtherDecks,
      commitmentMissing: Math.max(0, deckCard.quantity - (committedPrintingPlans.get(deckCard.id)?.committed ?? 0)),
      commitOptions,
      returnOptions,
      missing: owned.missing,
      isBasicLand: owned.isBasicLand,
      enoughOwned: owned.enoughOwned,
      matchType: owned.matchType,
      locationSummary: canEdit ? owned.locationSummary : "",
      committedQuantity: committedPrintingPlans.get(deckCard.id)?.committed ?? 0,
      createdAt: deckCard.createdAt.toISOString(),
      card: deckCard.card
        ? {
            id: deckCard.card.id,
            name: deckCard.card.name,
            manaCost: deckCard.card.manaCost,
            manaFaces: null,
            cardFaces: deckCard.card.cardFaces,
            layout: deckCard.card.layout,
            typeLine: deckCard.card.typeLine,
            setCode: deckCard.card.setCode,
            setName: deckCard.card.setName,
            collectorNumber: deckCard.card.collectorNumber,
            rarity: deckCard.card.rarity,
            prices: deckCard.card.prices,
            imageUri: deckCard.card.imageUri,
            imageUris: deckCard.card.imageUris,
            manaValue: deckCard.card.manaValue,
            colorIdentity: deckCard.card.colorIdentity,
            colors: deckCard.card.colors,
          }
        : null,
    };
  });
  const countedRows = editorRows.filter(row => isDeckTotalSection(row.section));
  const coverageTotals = summarizeEffectiveDeckCoverage(countedRows);

  const deckWishlistMissing = countedRows.reduce(
    (total, row) => total + row.missing,
    0,
  );
  const deckWishlistAvailable = countedRows.reduce(
    (total, row) => total + Math.min(row.missing, row.available),
    0,
  );
  const ownedCoverageTotal =
    coverageTotals.exactOwned +
    coverageTotals.otherOwned +
    coverageTotals.assumedBasicLandOwned;
  const ownedCoveragePercent = coverageTotals.totalQuantity
    ? Math.round((ownedCoverageTotal / coverageTotals.totalQuantity) * 100)
    : 0;
  const committedCoveragePercent = coverageTotals.totalQuantity
    ? Math.round(
        (coverageTotals.effectiveCommitted / coverageTotals.totalQuantity) *
          100,
      )
    : 0;
  const heroCard =
    deck.cards.find((card) => card.isCommander && card.card)?.card ??
    deck.cards.find(
      (card) => card.section === DeckSection.COMMANDER && card.card,
    )?.card ??
    deck.cards.find((card) => card.card)?.card ??
    null;
  const heroImage = heroCard ? deckCardArtCrop(heroCard) : "";
  const heroPosition = `${deck.bannerPositionX}% ${deck.bannerPositionY}%`;
  const heroSize = `auto ${deck.bannerZoom}%`;

  return (
    <main className="task-workspace deck-builder-page min-w-0 space-y-3 p-3 md:p-6">
      <DeckEnvironmentNav league={memberLeague} />
      {reservedForTrade ? <p role="status" className="rounded border border-amber-700 p-3 text-sm text-amber-200">This whole deck is reserved in an active trade. Its list and committed copies are locked until the offer is completed, declined or cancelled. <Link href="/trades?view=active" className="underline">Open Active Trades</Link></p> : null}
      <section className="app-panel overflow-hidden">
        <header className="space-y-2 p-3">
          <Link
            href={
              leagueDeckList && leagueDeck ? `${leagueDeckList}?round=${encodeURIComponent(leagueDeck.roundId)}` : !user || leagueDeck ? "/public/decks" : "/decks"
            }
            className="text-sm"
          >
            &larr; {memberLeague ? "League decks" : "Decks"}
          </Link>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h1 className="min-w-0 break-words text-2xl font-bold">
              {deck.name}
            </h1>
            <div className="flex flex-wrap items-center gap-2">
              {user?.id === deck.ownerUserId && !leagueDeck && !reservedForTrade ? <Link href={`/trades?offerDeckId=${encodeURIComponent(deck.id)}`} className="deck-workspace-button">Offer whole deck</Link> : null}
              <a
                href={`/api/decks/${deck.id}/export`}
                className="deck-workspace-button"
              >
                Export deck list
              </a>
              <span className="text-xs text-[var(--app-muted)]">
                Deck builder{!canEdit ? " · Read only" : ""}
              </span>
            </div>
          </div>
          <p className="flex flex-wrap items-center gap-2 text-sm text-[var(--app-muted)]">
            {deckFormatLabel(deck.format)} · {formatDeckBracket(deck.bracket)} ·{" "}
            <ColorIdentitySymbols value={deckColorIdentity} /> ·{" "}
            {visibilityLabel(deck.visibility)} · Effective{" "}
            {effectiveVisibility.toLowerCase()}
          </p>
          <p className="text-sm">
            {coverageTotals.totalQuantity} cards
            {inventoryOwnerId && ` · ${coverageTotals.missing} missing`}
            {inventoryCommitmentEnabled && inventoryOwnerId && ` · ${coverageTotals.physicallyCommitted} physically committed`}
            {!inventoryCommitmentEnabled && " · League decklist"}
          </p>
        </header>
        <details className="border-t border-[var(--app-border)]">
          <summary className="cursor-pointer px-3 py-2 text-sm">
            Deck details, art &amp; coverage
          </summary>
          <div
            className={`relative overflow-hidden border-b border-[var(--app-border)] bg-[var(--app-surface-2)] ${heroImage ? "min-h-48" : ""}`}
          >
            {heroImage ? (
              <>
                <div
                  aria-hidden="true"
                  className="absolute inset-0 scale-110 opacity-75 blur-2xl saturate-150"
                  style={{
                    backgroundImage: `url(${heroImage})`,
                    backgroundPosition: heroPosition,
                    backgroundSize: "cover",
                  }}
                />
                <div
                  aria-hidden="true"
                  className="absolute inset-0"
                  style={{
                    background:
                      "linear-gradient(90deg, rgba(8,12,10,.96) 0%, rgba(13,18,16,.86) 34%, rgba(13,18,16,.28) 72%, rgba(8,12,10,.82) 100%)",
                  }}
                />
                <div
                  aria-hidden="true"
                  className="absolute inset-0"
                  style={{
                    backgroundImage: `url(${heroImage})`,
                    backgroundPosition: heroPosition,
                    backgroundRepeat: "no-repeat",
                    backgroundSize: heroSize,
                  }}
                />
              </>
            ) : null}
            <div
              className={`relative flex flex-col justify-end gap-3 p-3 ${heroImage ? "min-h-48" : ""}`}
            >
              {leagueDeck ? (
                <p className="text-sm">
                  {leagueDeck.round.name} {leagueDeck.league.year} submission ·{" "}
                  {leagueDeck.member.user.displayName}
                </p>
              ) : null}
              {deck.tags.length ? (
                <div className="mt-3 flex flex-wrap gap-1.5">
                  {deck.tags.map(({ tag }) => (
                    <Link
                      key={tag.id}
                      href={leagueDeckList ? `${leagueDeckList}?tag=${encodeURIComponent(sharedDeckTagId(tag.name))}` : (!user || leagueDeck) ? `/public/decks?tag=${encodeURIComponent(sharedDeckTagId(tag.name))}` : `/decks?tag=${encodeURIComponent(tag.id)}`}
                      className="rounded-full border border-cyan-900 bg-cyan-950/50 px-2.5 py-1 text-xs text-cyan-100 hover:border-cyan-700"
                    >
                      {tag.name}
                    </Link>
                  ))}
                </div>
              ) : null}
              {deck.description ? (
                <p className="mt-4 max-w-3xl whitespace-pre-wrap text-stone-200">
                  {deck.description}
                </p>
              ) : null}
            </div>
          </div>
          <div className="grid grid-cols-1 gap-3 p-3 lg:grid-cols-[1.2fr_1fr_1fr]">
            {inventoryOwnerId && <DeckHealthCard
              label={memberLeague ? "League inventory coverage" : "Owned coverage"}
              value={`${ownedCoveragePercent}%`}
              detail={`${coverageTotals.exactOwned} exact, ${coverageTotals.otherOwned} other, ${coverageTotals.assumedBasicLandOwned} basic lands assumed, ${coverageTotals.missing} missing`}
              percent={ownedCoveragePercent}
              tone="emerald"
            />}
            {inventoryCommitmentEnabled && inventoryOwnerId ? (
              <DeckHealthCard
                label="Effective commitment"
                value={`${committedCoveragePercent}%`}
                detail={`${coverageTotals.physicallyCommitted} physical + ${coverageTotals.assumedBasicLandCommitted} basic lands assumed of ${coverageTotals.totalQuantity}`}
                percent={committedCoveragePercent}
                tone="amber"
              />
            ) : !inventoryCommitmentEnabled ? (
              <DeckHealthCard
                label="League decklist"
                value={`${coverageTotals.totalQuantity} cards`}
                detail={
                  leagueLocked
                    ? "Locked to its first recorded match"
                    : "Editable until used in a recorded match"
                }
                percent={leagueLocked ? 100 : 0}
                tone="amber"
              />
            ) : null}
            <DeckHealthCard
              label="Estimated value"
              value={
                formatMoney(estimatedPrice)
              }
              detail={
                inventoryCommitmentEnabled && inventoryOwnerId
                  ? `${deckWishlistAvailable} missing cards available to commit`
                  : "Estimated value of listed cards"
              }
              percent={inventoryOwnerId ? Math.min(100, ownedCoveragePercent) : undefined}
              tone="cyan"
            />
          </div>
          <div className="grid grid-cols-1 gap-2 border-t border-[#2a332d] p-3 sm:grid-cols-2 lg:grid-cols-4">
            {[
              ["Mainboard", sectionTotals.MAINBOARD],
              ["Commander", sectionTotals.COMMANDER],
              ["Sideboard", sectionTotals.SIDEBOARD],
              ["Maybeboard", sectionTotals.MAYBEBOARD],
            ].map(([label, value]) => (
              <div
                key={String(label)}
                className="flex items-center justify-between gap-2 rounded-md border border-[#2a332d] bg-[#0d1210] px-3 py-2"
              >
                <span className="text-xs uppercase tracking-wide text-stone-500">
                  {label}
                </span>
                <span className="text-sm font-semibold text-stone-100">
                  {String(value)}
                </span>
              </div>
            ))}
          </div>
        </details>
      </section>

      {leagueDeck ? (
        <section className="app-panel flex flex-wrap items-center justify-between gap-3 border-cyan-900 p-4 text-sm">
          <div>
            <strong>Public Commander League deck</strong>
            <p className="app-muted">
              {leagueLocked
                ? "Locked permanently because this list was submitted for a recorded match."
                : "Uses the complete Archive builder without physical inventory commitment."}
            </p>
          </div>
          {memberLeague && <Link
            href={`/league/${leagueDeck.leagueId}`}
            className="rounded border border-cyan-700 px-3 py-2 text-cyan-100"
          >
            League dashboard
          </Link>}
        </section>
      ) : null}

      {showSeasonInventory && leagueDeck && !!ownershipWarnings.length && <section className="app-panel space-y-2 p-4">
        <h2 className="font-semibold">League ownership checks</h2>
        <p>These entries can still be submitted as played.</p>
        <ul>{ownershipWarnings.map(w => <li key={w.name}>{w.name} · {w.owned} held of {w.quantity} played · {w.pool === 0 ? "Outside the season pool" : w.pool > w.owned ? "Another player holds a League copy" : "Insufficient League copies"}
          {w.pool > w.owned && w.cardId && seasonMember?.id === leagueDeck.memberId && <Link className="ml-2 underline" href={`/league/${leagueDeck.leagueId}/season?tab=trades&month=${leagueDeck.round.monthNumber}&card=${encodeURIComponent(w.cardId)}`}>Add to League wishlist</Link>}
        </li>)}</ul></section>}
      <DeckToolsNav deckId={deck.id} active="builder" canHunt={Boolean(user?.playerId && user.id === deck.ownerUserId && !leagueDeck)} />

      {canEdit && inventoryCommitmentEnabled && mismatchedPrintings > 0 && (
        <div role="status" className="app-panel space-y-2 border-amber-600 p-4">
          <p>Some committed copies use different printings from this deck list. Match the list to the physical cards, splitting different printings into separate rows. Inventory stays in place.</p>
          <form action={matchCommittedDeckPrintings}>
            <input type="hidden" name="deckId" value={deck.id} />
            <SubmitButton className={filterPrimaryButtonClass} pendingLabel="Matching printings…">Match committed printings</SubmitButton>
          </form>
        </div>
      )}
      <DeckListEditor
        deckId={deck.id}
        rows={editorRows}
        sections={deckSections}
        canEdit={canEdit}
        defaultGroupMode={
          deck.format === DeckFormat.COMMANDER ? "type" : "section"
        }
        showOwnership={Boolean(inventoryOwnerId)}
        showPrivateInventory={canEdit && inventoryCommitmentEnabled}
        returnLocations={
          inventoryCommitmentEnabled ? normalReturnLocations : []
        }
        cardSearchEndpoint={
          leagueDeck
            ? `/api/league/card-search?leagueId=${leagueDeck.leagueId}&scope=deck`
            : "/api/decks/card-search"
        }
        actionControls={
          canEdit ? (
            <DeckActionPanels
              deckName={deck.name}
              inventoryCommitmentEnabled={inventoryCommitmentEnabled}
              committedQuantity={committedSummary.committedQuantity}
              canReturnCommitted={
                inventoryCommitmentEnabled &&
                committedSummary.committedQuantity > 0 &&
                normalReturnLocations.length > 0
              }
              addCard={
                <DeckCardPicker
                  deckId={deck.id}
                  defaultSection={DeckSection.MAINBOARD}
                  sections={deckSections}
                  locations={normalReturnLocations}
                  inventoryCommitmentEnabled={inventoryCommitmentEnabled}
                  cardSearchEndpoint={
                    leagueDeck
                      ? `/api/league/card-search?leagueId=${leagueDeck.leagueId}&scope=deck`
                      : "/api/decks/card-search"
                  }
                />
              }
              pasteDecklistHref={`/decks/${deck.id}/import`}
              pasteDecklist={
                <div className="space-y-3">
                  <p className="text-sm text-zinc-300">
                    Pasted decklists need a full-width review table with
                    progress, bulk resolution, and manual printing controls.
                  </p>
                  <Link
                    href={`/decks/${deck.id}/import`}
                    className={filterPrimaryButtonClass}
                  >
                    Open deck import page
                  </Link>
                </div>
              }
              returnCommitted={
                <form
                  action={returnAllCommittedDeckInventory}
                  id="return-committed"
                  className="space-y-3"
                >
                  <p className="text-sm text-zinc-300">
                    This affects physical committed inventory only. The deck
                    list stays intact. Currently physically in deck:{" "}
                    {committedSummary.committedQuantity} cards across{" "}
                    {committedSummary.committedEntries} inventory entries.
                  </p>
                  <input type="hidden" name="deckId" value={deck.id} />
                  <DeckStorageDestination locations={normalReturnLocations} incomingQuantity={committedSummary.committedQuantity} />
                  <SubmitButton
                    pendingLabel="Returning…"
                    disabled={
                      committedSummary.committedQuantity === 0 ||
                      normalReturnLocations.length === 0
                    }
                    className={cn(
                      filterPrimaryButtonClass,
                      "border-amber-700 text-amber-100 hover:bg-amber-950/40",
                    )}
                    confirmMessage="Return all physical cards from this deck location to the selected inventory location? The deck list will not be changed."
                  >
                    Return all committed cards
                  </SubmitButton>
                </form>
              }
              settings={
                <form
                  action={updateDeck}
                  className="space-y-3"
                  id="deck-settings"
                >
                  <input type="hidden" name="deckId" value={deck.id} />
                  <label className={cn(filterFieldClass, "block")}>
                    Name
                    <input
                      name="name"
                      defaultValue={deck.name}
                      required
                      className={cn(filterInputClass, "mt-1 w-full")}
                    />
                  </label>
                  <label className={cn(filterFieldClass, "block")}>
                    Description
                    <textarea
                      name="description"
                      defaultValue={deck.description ?? ""}
                      rows={3}
                      className={cn(filterTextareaClass, "mt-1 w-full")}
                    />
                  </label>
                  <label className={cn(filterFieldClass, "block")}>
                    Tags
                    <input
                      name="tags"
                      defaultValue={deckTagsText(deck.tags)}
                      placeholder="cEDH, upgraded precon, loaner"
                      className={cn(filterInputClass, "mt-1 w-full")}
                    />
                    <span className="mt-1 block text-xs text-zinc-500">
                      Separate tags with commas. Tags are reusable across your
                      decks.
                    </span>
                  </label>
                  <div className="grid gap-3 md:grid-cols-4">
                    <label className={filterFieldClass}>
                      Format
                      <select
                        name="format"
                        disabled={!!leagueDeck}
                        defaultValue={deck.format}
                        className={cn(filterSelectClass, "mt-1 w-full")}
                      >
                        {Object.values(DeckFormat).map((format) => (
                          <option key={format} value={format}>
                            {deckFormatLabel(format)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className={filterFieldClass}>
                      Visibility
                      <select
                        name="visibility"
                        disabled={!!leagueDeck}
                        defaultValue={deck.visibility}
                        className={cn(filterSelectClass, "mt-1 w-full")}
                      >
                        {Object.values(Visibility).map((visibility) => (
                          <option key={visibility} value={visibility}>
                            {visibilityLabel(visibility)}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className={filterFieldClass}>
                      Bracket
                      <select
                        name="bracket"
                        defaultValue={deck.bracket ?? ""}
                        className={cn(filterSelectClass, "mt-1 w-full")}
                      >
                        {bracketSelectOptions().map((option) => (
                          <option
                            key={option.value || "unset"}
                            value={option.value}
                          >
                            {option.label}
                          </option>
                        ))}
                      </select>
                    </label>
                    {!leagueDeck && <label className={filterFieldClass}>
                      Folder
                      <select
                        name="folderId"
                        defaultValue={deck.folderId ?? ""}
                        className={cn(filterSelectClass, "mt-1 w-full")}
                      >
                        <option value="">Uncategorized</option>
                        {folderOptions.map((folder) => (
                          <option key={folder.id} value={folder.id}>
                            {folderSelectLabel(folder)}
                          </option>
                        ))}
                      </select>
                    </label>}
                  </div>
                  {heroImage ? (
                    <DeckBannerEditor
                      imageUrl={heroImage}
                      initialPositionX={deck.bannerPositionX}
                      initialPositionY={deck.bannerPositionY}
                      initialZoom={deck.bannerZoom}
                    />
                  ) : null}
                  <SubmitButton
                    pendingLabel="Saving…"
                    className={filterPrimaryButtonClass}
                  >
                    Save deck settings
                  </SubmitButton>
                </form>
              }
              deleteDeck={
                <form
                  action={deleteDeck}
                  id="safe-delete"
                  className="space-y-3"
                >
                  <input type="hidden" name="deckId" value={deck.id} />
                  <p className="text-sm text-zinc-300">
                    Delete deck list “{deck.name}”.{" "}
                    {committedSummary.committedQuantity > 0
                      ? `This deck currently contains ${committedSummary.committedQuantity} committed physical cards in ${committedSummary.committedEntries} inventory entries. Choose a location to return them to before deletion. For five minutes, undo can restore this deck and its cards if the returned stock is still available.`
                      : "No committed physical inventory is currently in this deck location."}
                  </p>
                  {committedSummary.committedQuantity > 0 ? (
                    <>
                      <DeckStorageDestination locations={normalReturnLocations} incomingQuantity={committedSummary.committedQuantity} />
                      <label className={cn(filterFieldClass, "block")}>
                        Type DELETE to confirm
                        <input
                          name="strongConfirmation"
                          className={cn(filterInputClass, "mt-1 w-full")}
                        />
                      </label>
                    </>
                  ) : null}
                  <SubmitButton
                    pendingLabel="Deleting…"
                    className={filterDangerButtonClass}
                    confirmMessage={
                      committedSummary.committedQuantity > 0
                        ? "Return committed physical cards to the selected location and delete this deck list? Inventory will not be deleted."
                        : `Delete deck “${deck.name}”? Inventory and card metadata will not be deleted.`
                    }
                  >
                    {committedSummary.committedQuantity > 0
                      ? "Return committed cards and delete deck"
                      : "Delete deck"}
                  </SubmitButton>
                </form>
              }
            />
          ) : null
        }
      />
    </main>
  );
}
