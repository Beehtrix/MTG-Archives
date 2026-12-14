import { readPublicWishlistState } from "@/lib/trade-wishlist-ownership";
import {
  publicLocationSummary as locationSummary,
  aggregatePublicLocationBreakdown,
  publicLocationPartKey,
  type PublicLocationPart,
} from "@/lib/public-inventory-locations";
import { selectInventoryCardPrice } from "@/lib/inventory-price";
import Link from "next/link";
import { InventoryBrowser } from "@/components/InventoryBrowser";
import { InventoryAdvancedSearch } from "@/components/InventoryAdvancedSearch";
import { InventoryQuickCardNameSearch } from "@/components/InventoryQuickCardNameSearch";
import { InventoryWorkspace } from "@/components/InventoryWorkspace";
import {
  getGlobalPublicInventory,
  PublicInventoryFilters,
} from "@/lib/public-collection";
import { getInventoryGroupedByCard } from "@/lib/inventory-locations";
import { getManaFacesForDto } from "@/lib/mtg/mana-display";
import {
  formatSelectedPrice,
} from "@/lib/price-history";
import {
  buildRelatedCardMetadataByScryfallId,
  enrichAllPartsWithLocalCardMetadata,
} from "@/lib/inventory-related-cards";
import { getActiveLocationTypes } from "@/lib/location-types";
import { prisma } from "@/lib/prisma";
import { getCurrentUser } from "@/lib/auth";
import { addPublicInventoryToTradeWishlist } from "@/app/public/inventory/actions";
import { CardRequestProvider } from "@/components/CardRequestList";
import { buildPublicTradeWishlistTargets } from "@/lib/public-trade-wishlist-targets";
import { addDeckCard } from "@/app/decks/actions";
import { PublicNav } from "@/components/PublicNav";

import { publicInventoryLink } from "@/lib/public-inventory-link";
import { scopedPublicInventoryParams, publicInventoryRowsWithoutPricing, type PublicInventoryMember } from "@/lib/public-inventory-scope";

type PageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
  member?: PublicInventoryMember;
};

type PublicOwner = {
  displayName: string;
  color: string;
};

function publicOwnerFor(item: any): PublicOwner {
  const user = item.currentOwner?.users?.[0];
  return {
    displayName:
      user?.publicDisplayName || user?.displayName || "Public collection",
    color: item.currentOwner?.color || "#64748b",
  };
}

function publicLocationName(item: any) {
  return item.location?.name || "Public collection";
}

function publicExactPrintingKey(item: any) {
  return [item.cardId, item.foilStatus, item.condition, item.language].join(
    "|",
  );
}

function getGlobalPublicExactPrintings(items: any[]) {
  const groups = new Map<string, any>();
  items.forEach((item, index) => {
    const owner = publicOwnerFor(item);
    const ownerName = owner.displayName;
    const locationName = publicLocationName(item);
    const key = publicExactPrintingKey(item);
    const locationPart = {
      locationId: item.locationId ?? null,
      section: item.locationSection ?? null,
      name: `${ownerName} — ${locationName}`,
      quantity: item.quantity,
      inventoryItemIds: [item.id],
    };
    const ownerPart = {
      ownerPlayerId: item.currentOwnerId,
      ownerName,
      ownerColor: owner.color,
      locationName,
      inventoryItemId: item.id,
      cardId: item.cardId,
      setCode: item.card.setCode,
      collectorNumber: item.card.collectorNumber,
      foilStatus: item.foilStatus,
      condition: item.condition,
      language: item.language,
      quantity: item.quantity,
    };
    const existing = groups.get(key);
    if (!existing) {
      groups.set(key, {
        ...item,
        id: `public-exact-${key}`,
        cardId: item.cardId,
        currentOwnerId: "public",
        currentOwner: {
          displayName: ownerName,
          color: owner.color,
        },
        quantity: item.quantity,
        ownerBreakdown: [ownerPart],
        locationBreakdown: [locationPart],
        sourceItemIds: [item.id],
        locationSummary: locationSummary([locationPart]),
      });
      return;
    }
    existing.quantity += item.quantity;
    existing.sourceItemIds.push(item.id);
    existing.ownerBreakdown.push(ownerPart);
    const previousLocation = existing.locationBreakdown.find(
      (part: PublicLocationPart) =>
        publicLocationPartKey(part) === publicLocationPartKey(locationPart),
    );
    if (previousLocation) {
      previousLocation.quantity += locationPart.quantity;
      previousLocation.inventoryItemIds = [
        ...(previousLocation.inventoryItemIds ?? []),
        item.id,
      ];
    } else existing.locationBreakdown.push(locationPart);
    existing.locationSummary = locationSummary(existing.locationBreakdown);
  });
  return Array.from(groups.values());
}

function toInventoryBrowserRows({
  displayItems,
  displayMode,
  relatedCardsByScryfallId,
  preferredPriceProvider,
  viewerPlayerId,
  openTradeWishlist,
  ownership,
  allPublicExactRowsByKey,
}: {
  displayItems: any[];
  displayMode: "exact" | "grouped";
  relatedCardsByScryfallId: Map<string, any>;
  preferredPriceProvider?: string | null;
  viewerPlayerId?: string | null;
  ownership: ReadonlyMap<string, string>;
  openTradeWishlist?: Array<{
    id: string;
    targetOwnerPlayerId: string;
    cardId: string;
    quantity: number;
  }>;
  allPublicExactRowsByKey: Map<string, any>;
}) {
  return displayItems.map((entry: any, rowIndex: number) => {
    const i = displayMode === "grouped" ? entry.representative : entry;
    const publicRowId = `public-global-${displayMode}-${entry.id ?? i.id ?? i.cardId ?? rowIndex}`;
    const collectionCount = new Set(
      (displayMode === "grouped"
        ? entry.printings.flatMap(
            (printing: any) => printing.ownerBreakdown || [],
          )
        : i.ownerBreakdown || []
      ).map((owner: any) => owner.ownerPlayerId),
    ).size;
    const ownerBreakdown =
      displayMode === "grouped"
        ? entry.printings.flatMap(
            (printing: any) => printing.ownerBreakdown || [],
          )
        : i.ownerBreakdown || [];
    const rowLocationBreakdown =
      displayMode === "grouped"
        ? aggregatePublicLocationBreakdown(
            entry.printings.flatMap(
              (printing: any) => printing.locationBreakdown || [],
            ),
          )
        : (i.locationBreakdown ?? []);
    const drawerLocationBreakdown =
      displayMode === "grouped"
        ? aggregatePublicLocationBreakdown(
            entry.printings.flatMap(
              (printing: any) =>
                allPublicExactRowsByKey.get(publicExactPrintingKey(printing))
                  ?.locationBreakdown ?? [],
            ),
          )
        : (allPublicExactRowsByKey.get(publicExactPrintingKey(i))
            ?.locationBreakdown ?? rowLocationBreakdown);
    const sourceItemIds =
      displayMode === "grouped"
        ? entry.printings.flatMap(
            (printing: any) => printing.sourceItemIds || [],
          )
        : (i.sourceItemIds ?? []);
    const ownerColors = Array.from(
      new Set(
        ownerBreakdown.map((owner: any) => owner.ownerColor).filter(Boolean),
      ),
    );
    const currentOwnerColor =
      collectionCount === 1 && ownerColors.length === 1
        ? String(ownerColors[0])
        : "#64748b";
    return {
      id: publicRowId,
      cardId: publicRowId,
      // The catalog printing a guest card request names.
      requestCardId: i.cardId,
      sourceItemIds,
      tradeWishlistTargets: buildPublicTradeWishlistTargets(
        ownerBreakdown,
        viewerPlayerId,
        openTradeWishlist,
        ownership,
      ),
      cardName: i.card.name,
      quantity: entry.quantity ?? i.quantity,
      displayMode,
      printingCount: entry.printingCount ?? 1,
      locationCount: rowLocationBreakdown.length || 1,
      locationSummary:
        displayMode === "grouped"
          ? `${entry.quantity} public cards · ${entry.printingCount} printings · ${collectionCount} collections`
          : (i.locationSummary ?? "Public collection"),
      locationBreakdown: rowLocationBreakdown,
      drawerLocationBreakdown,
      printings:
        displayMode === "grouped"
          ? entry.printings.map((printing: any, printingIndex: number) => ({
              id: `${publicRowId}-printing-${printingIndex}`,
              cardId: printing.cardId,
              cardName: printing.card.name,
              setCode: printing.card.setCode.toUpperCase(),
              collectorNumber: printing.card.collectorNumber,
              rarity: printing.card.rarity,
              foilStatus: printing.foilStatus,
              condition: printing.condition,
              language: printing.language,
              quantity: printing.quantity,
              locationBreakdown: (
                allPublicExactRowsByKey.get(publicExactPrintingKey(printing))
                  ?.locationBreakdown ?? printing.locationBreakdown
              ).map((location: any) => ({
                locationId: location.locationId ?? null,
                name: location.name,
                section: location.section ?? null,
                quantity: location.quantity,
                inventoryItemIds: location.inventoryItemIds ?? [],
              })),
              sourceItemIds: printing.sourceItemIds ?? [],
            }))
          : [],
      locationId: "",
      locationName: "Public collection",
      currentOwnerId: "public",
      currentOwner:
        collectionCount === 1
          ? i.currentOwner.displayName
          : "Public collections",
      currentOwnerColor,
      setCode: i.card.setCode.toUpperCase(),
      setName: i.card.setName ?? "",
      rarity: i.card.rarity,
      manaCost: i.card.manaCost ?? "",
      manaFaces: getManaFacesForDto(i.card.cardFaces),
      cardFaces: Array.isArray(i.card.cardFaces) ? i.card.cardFaces : [],
      allParts: enrichAllPartsWithLocalCardMetadata(
        i.card.allParts,
        relatedCardsByScryfallId,
      ),
      layout: i.card.layout ?? "",
      manaValue: i.card.manaValue ?? undefined,
      typeLine: i.card.typeLine,
      colorIdentity: Array.isArray(i.card.colorIdentity)
        ? i.card.colorIdentity.join(",")
        : JSON.stringify(i.card.colorIdentity ?? ""),
      colors: Array.isArray(i.card.colors)
        ? i.card.colors.join(",")
        : JSON.stringify(i.card.colors ?? ""),
      priceUsd: (i.card.prices as any)?.usd ?? "",
      priceUsdFoil: (i.card.prices as any)?.usd_foil ?? "",
      priceUsdEtched: (i.card.prices as any)?.usd_etched ?? "",
      priceEur: (i.card.prices as any)?.eur ?? "",
      priceEurFoil: (i.card.prices as any)?.eur_foil ?? "",
      priceTix: (i.card.prices as any)?.tix ?? "",
      preferredPriceLabel: formatSelectedPrice(
        selectInventoryCardPrice(i.card.prices, i.foilStatus, preferredPriceProvider),
      ),
      priceChange7Day: "",
      priceChange30Day: "",
      priceChange90Day: "",
      priceHistory: [],
      foil: i.foil,
      foilStatus: i.foilStatus,
      effectiveVisibility: "PUBLIC" as const,
      locationVisibility: "PUBLIC" as const,
      oracleText: i.card.oracleText ?? "",
      powerToughness: [i.card.power, i.card.toughness]
        .filter(Boolean)
        .join("/"),
      power: i.card.power ?? "",
      toughness: i.card.toughness ?? "",
      loyalty: i.card.loyalty ?? "",
      defense: i.card.defense ?? "",
      legalities: (i.card.legalities as any) ?? {},
      artist: i.card.artist ?? "",
      collectorNumber: i.card.collectorNumber,
      releasedAt: i.card.releasedAt?.toISOString().slice(0, 10) ?? "",
      keywords: Array.isArray(i.card.keywords)
        ? i.card.keywords.join(", ")
        : JSON.stringify(i.card.keywords ?? ""),
      notes: "",
      condition: i.condition,
      imageUri:
        (i.card.imageUris as any)?.normal ??
        (i.card.imageUris as any)?.small ??
        i.card.imageUri ??
        "",
      imageSmall: (i.card.imageUris as any)?.small ?? "",
      scryfallUri: i.card.scryfallUri ?? "",
    };
  });
}

export default async function PublicInventoryPage({ searchParams, member }: PageProps) {
  const viewer = await getCurrentUser();
  const editableDecks = viewer
    ? await prisma.deck.findMany({
        where: {
          ownerUserId: viewer.id,
          commanderLeagueDeck: { is: null },
        },
        select: {
          id: true,
          name: true,
          format: true,
        },
        orderBy: [{ name: "asc" }],
      })
    : [];
  const p = scopedPublicInventoryParams(await searchParams, member);
  const actionPath = member ? publicInventoryLink(member.username) : "/public/inventory";
  const apiBase = actionPath.replace(/^\/public/, "/api/public");
  const showPricing = !member?.hidePricing;
  const displayMode: "exact" | "grouped" =
    p.displayMode === "grouped" ? "grouped" : "exact";
  const pageSizeOptions = [10, 25, 50, 100, 250];
  const initialPageSize = pageSizeOptions.includes(Number(p.pageSize))
    ? Number(p.pageSize)
    : 50;
  const initialBrowsingMode: "paginated" | "infinite" =
    p.browse === "infinite" ? "infinite" : "paginated";
  const sortField = p.sort || "cardName";
  const sortDirection: "asc" | "desc" = p.sortDir === "desc" || (!p.sortDir && sortField === "releasedAt") ? "desc" : "asc";

  const result = await getGlobalPublicInventory({
    ...(p as any as PublicInventoryFilters),
    page:
      initialBrowsingMode === "infinite"
        ? "1"
        : Array.isArray(p.page)
          ? p.page[0]
          : p.page,
  }, member, viewer?.preferredPriceProvider);
  const setOptions: Array<{ setCode: string; setName: string | null }> = [];
  const cardNameRows: Array<{ name: string }> = [];
  const locationTypes = await getActiveLocationTypes(prisma);
  const exactRows = getGlobalPublicExactPrintings(result.inventory);
  const allPublicExactRows = getGlobalPublicExactPrintings(
    result.allPublicInventory,
  );
  const allPublicExactRowsByKey = new Map(
    allPublicExactRows.map((row: any) => [publicExactPrintingKey(row), row]),
  );
  const tradeWishlistSources = exactRows.flatMap(
    (row: any) => row.ownerBreakdown || [],
  );
  const { ownership, openTradeWishlist } = await readPublicWishlistState(prisma, viewer, tradeWishlistSources);
  const groupedRows = getInventoryGroupedByCard(exactRows as any);
  const displayItems = displayMode === "grouped" ? groupedRows : exactRows;
  const relatedCardsByScryfallId =
    await buildRelatedCardMetadataByScryfallId(displayItems);
  const pricedRows = toInventoryBrowserRows({
    displayItems,
    displayMode,
    relatedCardsByScryfallId,
    preferredPriceProvider: viewer?.preferredPriceProvider,
    viewerPlayerId: viewer?.playerId,
    openTradeWishlist,
    ownership,
    allPublicExactRowsByKey,
  });
  const rows = showPricing ? pricedRows : publicInventoryRowsWithoutPricing(pricedRows);
  const pageParams = Object.fromEntries(
    Object.entries(p).filter(([key, value]) => value && key !== "page"),
  ) as Record<string, string>;
  const pageHrefBase = new URLSearchParams(
    pageParams as Record<string, string>,
  ).toString();

  const selected = (key: string) => {
    const value = (p as Record<string, any>)[key];
    return Array.isArray(value)
      ? value.flatMap((entry) => String(entry).split(","))
      : value
        ? String(value).split(",")
        : [];
  };
  const clearFilterParams = new URLSearchParams();
  clearFilterParams.set("displayMode", displayMode);
  if (p.pageSize) clearFilterParams.set("pageSize", String(p.pageSize));
  if (p.browse) clearFilterParams.set("browse", String(p.browse));
  if (p.sort) clearFilterParams.set("sort", String(p.sort));
  if (p.sortDir) clearFilterParams.set("sortDir", String(p.sortDir));
  const clearFiltersHref = `${actionPath}?${clearFilterParams.toString()}`;

  const acceptsCardRequests = Boolean(member?.acceptsCardRequests);
  const page = (
    <main className="inventory-pilot min-w-0 space-y-4 p-4 sm:p-8">
      <PublicNav active={member ? "member-inventory" : "inventory"} />

      <header className="inventory-page-heading">
        <h1 className="break-words">{member ? `${member.displayName}’s inventory` : "Public inventory"}</h1>
      </header>
      {acceptsCardRequests ? <p className="text-sm text-[var(--app-muted)]">Choose Add next to the cards you want, then send your list to {member!.displayName}. No account needed.</p> : null}

      <InventoryWorkspace
        cardName={
          Array.isArray(p.cardName) ? p.cardName[0] || "" : p.cardName || ""
        }
      >
        <InventoryQuickCardNameSearch
          actionPath={actionPath}
          suggestionsEndpoint={`${apiBase}/filter-suggestions`}
          params={p}
        />
        <InventoryAdvancedSearch
          key={JSON.stringify(p)}
          actionPath={actionPath}
          suggestionsEndpoint={`${apiBase}/filter-suggestions`}
          params={p}
          displayMode={displayMode}
          isPublic
          capabilities={{ showOwnerFilter: !member, showPriceFilter: showPricing }}
          players={result.publicProfiles.map((owner) => ({
            value: owner.ownerPlayerId,
            label: owner.displayName,
          }))}
          ownerParamName="owner"
          ownerFilterLabel="Current owner"
          ownerAllLabel="All public owners"
          locations={result.publicLocations.map((location) => ({
            value: location.name,
            label: location.name,
          }))}
          locationTypes={locationTypes.map((type) => ({
            value: type.name,
            label: type.name,
          }))}
          locationParamName="locationName"
          includeUnassignedLocationOption={false}
          setOptions={setOptions.map((set) => ({
            value: set.setCode,
            label: `${set.setCode.toUpperCase()} — ${set.setName || set.setCode.toUpperCase()}`,
          }))}
          cardNameOptions={cardNameRows.map((card) => card.name)}
          clearHref={clearFiltersHref}
          scryfallQueryError={result.filterError}
        />

        <div className="inventory-results">
          <p className="inventory-result-summary">
            {result.totalMatchingCount.toLocaleString()} results ·{" "}
            {result.visibleCards.toLocaleString()} public copies on this page
          </p>
          {rows.length ? (
            <InventoryBrowser
              collectionPilot
              rows={rows}
              players={[]}
              locations={result.publicLocations.map((location) => ({
                id: location.name,
                name: location.name,
              }))}
              cardLabels={{}}
              isAdmin={false}
              uiMode="public-readonly"
              displayMode={displayMode}
              totalMatchingCount={result.totalMatchingCount}
              totalMatchingCards={displayItems.reduce(
                (sum: number, entry: any) => sum + (entry.quantity ?? 0),
                0,
              )}
              currentPage={Math.min(result.page, result.totalPages)}
              totalPages={result.totalPages}
              hasPreviousPage={result.page > 1}
              hasNextPage={result.hasNextPage}
              pageHrefBase={pageHrefBase}
              infiniteApiPath={`${apiBase}/list`}
              sortActionPath={actionPath}
              showPricing={showPricing}
              initialPageSize={initialPageSize}
              initialBrowsingMode={initialBrowsingMode}
              initialSortField={String(sortField)}
              initialSortDirection={sortDirection}
              currentLocationId={selected("locationName")[0] || ""}
              // Guests without an account use the card request instead of a member wishlist.
              onAddTradeWishlist={acceptsCardRequests && !viewer ? undefined : addPublicInventoryToTradeWishlist}
              deckTargets={editableDecks.map((deck) => ({
                id: deck.id,
                name: deck.name,
                format: deck.format,
              }))}
              onAddToDeck={addDeckCard}
              cardRequests={acceptsCardRequests}
            />
          ) : (
            <div className="rounded border border-zinc-800 p-4 text-zinc-400">
              {result.publicProfiles.length ? (
                <>
                  <p>No public cards match these filters.</p>
                  <a
                    className="mt-2 inline-block underline"
                    href={clearFiltersHref}
                  >
                    Clear filters
                  </a>
                </>
              ) : (
                <>
                  <p>No public inventory is available yet.</p>
                  <Link className="mt-2 inline-block underline" href={viewer ? "/settings#public-inventory-sharing" : "/login"}>
                    {viewer ? "Inventory sharing settings" : "Log in to manage your collection"}
                  </Link>
                </>
              )}
            </div>
          )}
        </div>
      </InventoryWorkspace>
    </main>
  );
  return acceptsCardRequests && member ? (
    <CardRequestProvider username={member.username} ownerName={member.displayName}
      submitPath={`${publicInventoryLink(member.username).replace(/^\/public/, "/api/public")}/requests`}>
      {page}
    </CardRequestProvider>
  ) : page;
}
