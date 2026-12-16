import { BrowseSubmitButton } from "@/components/feedback/BrowseSubmitButton";
import { listPageSize } from "@/lib/list-browse";
import { formatMoney } from "@/lib/format-money";
export const dynamic = "force-dynamic";

import Link from "next/link";
import { Nav } from "@/components/Nav";
import { MemberWishlist } from "@/components/MemberWishlist";
import { SetCompletionWishlist } from "@/components/SetCompletionWishlist";
import { WishlistSearchAdd } from "@/components/WishlistSearchAdd";
import { WishlistCardSizeField, WishlistTable } from "@/components/WishlistTable";
import { normalizeCollectionCardSize } from "@/components/cardGrid";
import { requireLogin } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { listExportHref } from "@/lib/list-csv";
import { filterWishlistGroups } from "@/lib/wishlist-filter";
import { InventoryQuickCardNameSearch } from "@/components/InventoryQuickCardNameSearch";
import { orderedWishes, ownerWishOrder, wishlistPagination } from "@/lib/owner-wishlist-sort";
import { getWishlistView } from "@/lib/wishlist";
import {
  cn,
  filterButtonClass,
  filterFieldClass,
  filterInputClass,
  filterPrimaryButtonClass,
  filterSelectClass,
} from "@/components/filterStyles";

const wishlistReasons = [
  { value: "combined", label: "Combined", href: "/wishlist" },
  { value: "decks", label: "Deck needs", href: "/wishlist?reason=decks" },
  { value: "members", label: "From members", href: "/wishlist?reason=members" },
  { value: "sets", label: "Set Completion", href: "/wishlist?reason=sets" },
  { value: "manual", label: "Manual wishes", href: "/wishlist?reason=manual" },
] as const;

export default async function WishlistPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const user = await requireLogin();
  const params = await searchParams;
  // Existing links used the tab parameter for both reason and availability.
  const legacyReason = params.tab === "manual" || params.tab === "decks"
    ? params.tab
    : "combined";
  const selectedReason = wishlistReasons.find(
    ({ value }) => value === (params.reason ?? legacyReason),
  ) ?? wishlistReasons[0];
  const reason = selectedReason.value;
  const availability =
    params.tab === "available" || params.tab === "missing" ? params.tab : "all";
  const heading = (
    <>
      <Nav sectionNavigation={
      <nav
        className="flex flex-wrap gap-2 rounded-lg border border-zinc-800 bg-zinc-950/40 p-1"
        aria-label="Wishlist reason"
      >
        {wishlistReasons.map((option) => (
          <Link
            key={option.value}
            href={option.href}
            aria-current={reason === option.value ? "page" : undefined}
            className={cn(
              "rounded-md px-3 py-2 text-sm text-zinc-300 hover:bg-zinc-900 hover:text-zinc-100",
              reason === option.value && "bg-sky-950/60 font-semibold text-sky-100",
            )}
          >
            {option.label}
          </Link>
        ))}
      </nav>
      } />
      <section className="space-y-2">
        <h1 className="text-3xl font-bold">Wishlist</h1>
        <p className="text-zinc-400">Browse the cards you want by reason.</p>
      </section>
    </>
  );
  const pageSize = listPageSize(params.pageSize, user.listPageSize ?? 25);
  if (reason === "members" || reason === "sets") {
    return (
      <main className="task-workspace space-y-6 p-4 sm:p-8">
        {heading}
        {reason === "members"
          ? <MemberWishlist ownerUserId={user.id} viewerPlayerId={user.playerId} page={params.memberPage} size={pageSize} />
          : <SetCompletionWishlist ownerUserId={user.id} page={params.setPage} size={pageSize} allSaved={params.saved === "all"} />}
      </main>
    );
  }
  const source = params.source || "";
  const sort = params.sort || "need";
  const viewMode = params.viewMode;
  const cardSize = normalizeCollectionCardSize(params.cardSize);
  const { page } = wishlistPagination(params);
  const [view, removal] = await Promise.all([
    getWishlistView(prisma, user.id, user.playerId, reason),
    prisma.$queryRaw<{ token: string; count: number; remainingMs: number }[]>`
      SELECT token, jsonb_array_length(items) AS count,
        (1000 * extract(epoch FROM ("expiresAt" - clock_timestamp())))::integer AS "remainingMs"
      FROM "WishlistRemoval" WHERE "ownerUserId" = ${user.id} AND "expiresAt" > clock_timestamp()`,
  ]);

  // Reuse this request's owner-scoped projection for autocomplete. Keep the
  // other filters active when replacing an existing card-name search.
  const searchGroups = filterWishlistGroups(view.groups, { ...params, cardName: undefined });
  const suggestionNames = [...new Set(searchGroups.map(group => group.card.name))].sort((a, b) => a.localeCompare(b));
  const matching = params.cardName ? filterWishlistGroups(searchGroups, { cardName: params.cardName }) : searchGroups;
  const groups = orderedWishes(matching, sort, params.sortDir);
  const totalRows = groups.length;
  const totalPages = Math.max(1, Math.ceil(totalRows / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageGroups = groups.slice(
    (safePage - 1) * pageSize,
    safePage * pageSize,
  );

  return (
    <main className="space-y-6 p-4 sm:p-8">
      {params.undo === "restored" && <p role="status">Wishlist removal undone.</p>}
      {params.undo === "conflict" && <p role="alert">A removed printing was added again. Its current wish has been preserved.</p>}
      {params.undo === "expired" && <p role="status">This removal is no longer available to undo.</p>}
      {heading}
      <h2 className="text-xl font-semibold">
        {reason === "combined" ? "Manual wishes and deck needs" : selectedReason.label}
      </h2>

      <details className="rounded border border-sky-900/70 bg-sky-950/20">
        <summary className="cursor-pointer list-none p-4 font-semibold text-sky-100">
          How quantities work
        </summary>
        <p className="border-t border-sky-900/70 px-4 py-3 text-sm text-zinc-300">
          <b>Need</b> is every open request. <b>Ready</b> is the uncommitted
          inventory that can fill deck needs now. <b>Get</b> is what remains;
          manual requests always stay in Get until completed.
        </p>
      </details>

      <section className="grid gap-3 md:grid-cols-5">
        {[
          ["Manual rows", view.summary.manualRows],
          ["Deck-needed rows", view.summary.deckRows],
          ["Need", view.summary.needQuantity],
          ["Ready", view.summary.readyQuantity],
          ["Get", view.summary.getQuantity],
        ].map(([label, value]) => (
          <div
            key={label}
            className="rounded border border-zinc-800 bg-zinc-950 p-4"
          >
            <div className="text-xs uppercase text-zinc-500">{label}</div>
            <div className="text-2xl font-semibold text-sky-100">{value}</div>
          </div>
        ))}
        <div className="rounded border border-zinc-800 bg-zinc-950 p-4 md:col-span-5">
          <div className="text-xs uppercase text-zinc-500">
            Estimated cost to get
          </div>
          <div className="text-2xl font-semibold text-emerald-100">
            {formatMoney(view.summary.estimatedGetCost)}
          </div>
        </div>
      </section>

      <InventoryQuickCardNameSearch actionPath="/wishlist" params={params}
        suggestionNames={suggestionNames} />
      <form className="space-y-3 rounded border border-zinc-800 p-4">
        <input type="hidden" name="reason" value={reason} />
        <div className="flex flex-wrap items-end gap-3">
          <label className={filterFieldClass}>
            Search
            <input
              name="q"
              defaultValue={params.q || ""}
              className={cn(filterInputClass, "mt-1 block")}
              placeholder="Card, text, set, deck, notes"
            />
          </label>
          <label className={filterFieldClass}>
            Availability
            {params.cardName && <input type="hidden" name="cardName" value={params.cardName} />}
            {params.browse && <input type="hidden" name="browse" value={params.browse} />}
            {params.sortDir && <input type="hidden" name="sortDir" value={params.sortDir} />}
            {viewMode && <input type="hidden" name="viewMode" value={viewMode} />}
            <WishlistCardSizeField />
            <select
              name="tab"
              defaultValue={availability}
              className={cn(filterSelectClass, "mt-1 block")}
            >
              <option value="all">All</option>
              <option value="available">Ready</option>
              <option value="missing">Get</option>
            </select>
          </label>
          <label className={filterFieldClass}>
            Sort
            <select
              name="sort"
              defaultValue={ownerWishOrder(sort).field}
              className={cn(filterSelectClass, "mt-1 block")}
            >
              <option value="wantedQty">Need quantity</option>
              <option value="cardName">Card name</option>
              <option value="manualQty">Manual quantity</option>
              <option value="deckNeededQty">Deck-needed quantity</option>
              <option value="available">Ready quantity</option>
              <option value="missing">Get quantity</option>
              <option value="price">Price</option>
              <option value="priority">Priority</option>
              <option value="source">Source</option>
              <option value="decks">Deck name</option>
              <option value="rarity">Rarity</option>
              <option value="set">Set</option>
              <option value="manaCost">Mana value</option>
              <option value="typeLine">Type line</option>
              <option value="colorIdentity">Color identity</option>
              <option value="notes">Notes</option>
            </select>
          </label>
          <input type="hidden" name="pageSize" value={pageSize} />
          <input type="hidden" name="page" value="1" />
          <BrowseSubmitButton className={filterPrimaryButtonClass} pendingLabel="Applying filters...">Apply</BrowseSubmitButton>
          <a download href={listExportHref("/api/wishlist/export", { ...params, reason, tab: availability })} className={filterButtonClass}>Export filtered CSV</a>
          <a href={selectedReason.href} className={filterButtonClass}>
            Clear Filters
          </a>
        </div>
        <details>
          <summary
            className={cn(
              filterButtonClass,
              "inline-flex cursor-pointer list-none",
            )}
          >
            Advanced Filters
          </summary>
          <div className="mt-3 grid gap-3 md:grid-cols-4">
            <label className={filterFieldClass}>
              Source
              <select
                name="source"
                defaultValue={source}
                className={cn(filterSelectClass, "mt-1 w-full")}
              >
                <option value="">Any</option>
                <option value="manual">Manual</option>
                <option value="deck">Deck</option>
                <option value="manual + deck">Manual + Deck</option>
              </select>
            </label>
            <label className={filterFieldClass}>
              Deck
              <input
                name="deck"
                defaultValue={params.deck || ""}
                className={cn(filterInputClass, "mt-1 w-full")}
              />
            </label>
            <label className={filterFieldClass}>
              Priority
              <input
                name="priority"
                defaultValue={params.priority || ""}
                className={cn(filterInputClass, "mt-1 w-full")}
              />
            </label>
            <label className={filterFieldClass}>
              Set
              <input
                name="set"
                defaultValue={params.set || ""}
                className={cn(filterInputClass, "mt-1 w-full")}
              />
            </label>
            <label className={filterFieldClass}>
              Rarity
              <input
                name="rarity"
                defaultValue={params.rarity || ""}
                className={cn(filterInputClass, "mt-1 w-full")}
              />
            </label>
            <label className={filterFieldClass}>
              Color identity
              <input
                name="color"
                defaultValue={params.color || ""}
                className={cn(filterInputClass, "mt-1 w-full")}
              />
            </label>
            <label className={filterFieldClass}>
              Type line
              <input
                name="type"
                defaultValue={params.type || ""}
                className={cn(filterInputClass, "mt-1 w-full")}
              />
            </label>
            <label className={filterFieldClass}>
              Finish
              <input
                name="finish"
                defaultValue={params.finish || ""}
                className={cn(filterInputClass, "mt-1 w-full")}
              />
            </label>
            <label className={filterFieldClass}>
              Mana min
              <input
                name="manaMin"
                defaultValue={params.manaMin || ""}
                className={cn(filterInputClass, "mt-1 w-full")}
              />
            </label>
            <label className={filterFieldClass}>
              Mana max
              <input
                name="manaMax"
                defaultValue={params.manaMax || ""}
                className={cn(filterInputClass, "mt-1 w-full")}
              />
            </label>
            <label className={filterFieldClass}>
              Price min
              <input
                name="priceMin"
                defaultValue={params.priceMin || ""}
                className={cn(filterInputClass, "mt-1 w-full")}
              />
            </label>
            <label className={filterFieldClass}>
              Price max
              <input
                name="priceMax"
                defaultValue={params.priceMax || ""}
                className={cn(filterInputClass, "mt-1 w-full")}
              />
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                name="missingOnly"
                value="1"
                defaultChecked={params.missingOnly === "1"}
              />{" "}
              Get only
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                name="availableToCommit"
                value="1"
                defaultChecked={params.availableToCommit === "1"}
              />{" "}
              Ready only
            </label>
          </div>
        </details>
      </form>

      <WishlistTable
        groups={pageGroups}
        key={JSON.stringify([user.id, reason, availability, Object.entries(params).filter(([name]) =>
          !["page", "pageSize", "sort", "sortDir", "browse", "cardSize", "viewMode", "reason", "tab"].includes(name)).sort()])}
        lastRemoval={removal[0]}
        totalRows={totalRows}
        totalCards={groups.reduce((sum, group) => sum + group.needQuantity, 0)}
        page={safePage}
        pageSize={pageSize}
        cardSize={cardSize}
        query={{ ...params, reason, tab: availability }}
      />
      {reason !== "decks" && <WishlistSearchAdd />}
      {reason === "combined" && <>
        <MemberWishlist ownerUserId={user.id} viewerPlayerId={user.playerId} preview />
        <SetCompletionWishlist ownerUserId={user.id} preview />
      </>}
    </main>
  );
}
