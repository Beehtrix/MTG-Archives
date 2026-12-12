"use client";

import { CardNameSearch } from "./CardNameSearch";
import { useWishlistPrintingSearch } from "./PrintingSearch";

import { InventoryBrowser, type InventoryRow } from "./InventoryBrowser";
import { ownerWishlistRow, ownerWishFromRow, type OwnerWish as WishlistTableRow } from "@/lib/owner-wishlist-row";
import { ownerWishOrder, ownerWishSortFields } from "@/lib/owner-wishlist-sort";

import { CardDetailDrawer } from "./CardDetailDrawer";
import { WishlistBulkActions } from "./WishlistBulkActions";
import { wishlistRevision, wishlistSelectionRow, type WishlistSelectionRow } from "@/lib/wishlist-selection";
import Link from "next/link";
import { PrintingPicker } from "./PrintingPicker";
import { useMemo, useState } from "react";
import type { ColumnDef, VisibilityState } from "@tanstack/react-table";
import type {
  DeckCardSearchResult,
} from "@/lib/deck-search";
import type { WishlistGroup } from "@/lib/wishlist";
import { CardManaCost, ColorIdentityIcons, SetSymbol } from "./mtg/CardSymbols";
import type { CollectionCardSize } from "./cardGrid";
import { SubmitButton } from "./feedback/SubmitButton";
import { commitDeckCardToDeck } from "@/app/decks/actions";
import {
  changeManualWishlistPrinting,
  changeWishlistDeckCardPrinting,
  removeManualWishlistItem,
  switchManualWishlistToCheapestPrinting,
  switchManualWishlistToOwnedPrinting,
  switchWishlistDeckCardToCheapestPrinting,
  switchWishlistDeckCardToOwnedPrinting,
  updateManualWishlistItem,
} from "@/app/wishlist/actions";
import {
  cn,
  filterButtonClass,
  filterFieldClass,
  filterInputClass,
  filterPrimaryButtonClass,
} from "./filterStyles";

const defaultVisibility: VisibilityState = {
  select: true,
  cardName: true,
  wantedQty: true,
  manualQty: false,
  deckNeededQty: false,
  available: true,
  missing: true,
  source: true,
  decks: true,
  set: false,
  rarity: false,
  manaCost: false,
  typeLine: false,
  colorIdentity: false,
  price: true,
  priority: true,
  notes: false,
  actions: true,
};

function colorIdentityLabel(value: unknown) {
  if (Array.isArray(value)) return value.join("") || "Colorless";
  if (typeof value === "string") return value || "Colorless";
  return "Colorless";
}

function decksLabel(group: WishlistGroup) {
  const names = [...new Set(group.sources.decks.map((deck) => deck.deckName))];
  if (!names.length) return "—";
  const visible = names.slice(0, 2).join(", ");
  const rest = names.length - 2;
  return rest > 0 ? `${visible} +${rest} more` : visible;
}

function getRowId(group: WishlistGroup) {
  return group.key.replace(/[^a-zA-Z0-9_-]/g, "_");
}

function RowActionMenu({
  row,
  onDetails,
}: {
  row: WishlistTableRow;
  onDetails: () => void;
}) {
  const [removeError, remove] = useActionState(removeManualWishlistItem, "");
  const firstDeckNeed = row.sources.decks[0];
  const firstManual = row.sources.manual[0];

  return (
    <details className="relative inline-block text-left">
      <summary
        className="list-none rounded border border-zinc-700 px-2 py-1 text-zinc-200 marker:hidden hover:bg-zinc-800 focus:outline-none focus:ring-2 focus:ring-sky-600"
        aria-label={`Actions for ${row.card.name}`}
      >
        ⋯
      </summary>
      <div className="absolute right-0 z-40 mt-1 w-56 rounded border border-zinc-700 bg-zinc-950 p-1 shadow-xl">
        <button
          type="button"
          onClick={onDetails}
          className="block w-full rounded px-3 py-2 text-left text-sm hover:bg-zinc-800"
        >
          View details
        </button>
        <ManualWishlistForm>
          <input type="hidden" name="cardId" value={row.card.id} />
          <input type="hidden" name="quantity" value="1" />
          <BrowseSubmitButton pendingLabel="Adding..." className="block w-full rounded px-3 py-2 text-left text-sm hover:bg-zinc-800">
            Quick add manual quantity
          </BrowseSubmitButton>
        </ManualWishlistForm>
        {firstManual ? (
          <form action={remove}>
            {removeError && <p role="alert">{removeError}</p>}
            <input type="hidden" name="revision" value={wishlistRevision(firstManual.updatedAt) ?? ""} />
            <input type="hidden" name="wishlistItemId" value={firstManual.id} />
            <SubmitButton pendingLabel="Removing..." confirmMessage={`Remove the manual wish for ${row.card.name}?`} className="block w-full rounded px-3 py-2 text-left text-sm text-red-200 hover:bg-red-950/40">
              Remove manual wishlist entry
            </SubmitButton>
          </form>
        ) : null}
        {firstDeckNeed ? (
          <Link
            href={`/decks/${firstDeckNeed.deckId}`}
            className="block rounded px-3 py-2 text-sm hover:bg-zinc-800"
          >
            View deck
          </Link>
        ) : null}
        {row.inventory.ownedTotal > 0 ? (
          <Link
            href={`/inventory?q=${encodeURIComponent(row.card.name)}`}
            className="block rounded px-3 py-2 text-sm hover:bg-zinc-800"
          >
            View in inventory
          </Link>
        ) : null}
      </div>
    </details>
  );
}

function WishlistPrintingPicker({
  label,
  action,
  hiddenFields,
  defaultQuery,
}: {
  label: string;
  action: (fd: FormData) => void | Promise<void>;
  hiddenFields: Record<string, string>;
  defaultQuery: string;
}) {
  const [query, setQuery] = useState(defaultQuery);
  const { data: response, results, options, search, loading: pending, error } = useWishlistPrintingSearch(query);
  const [choice, setSelected] = useState<DeckCardSearchResult | null>(null);
  const selected = results.find(row => row.cardId === choice?.cardId) ?? results[0] ?? null;
  const message = error || response?.message || "Search for a card name or printing.";

  return (
    <div className="space-y-2 rounded border border-zinc-800 p-3">
      <h4 className="font-medium">{label}</h4>
      <div className="flex flex-wrap items-end gap-2">
        <label className={cn(filterFieldClass, "text-zinc-400")}>
          Printing search
          <CardNameSearch aria-label="Printing search" options={options} onPick={setSelected}
            value={query}
            onValue={value => { setSelected(null); setQuery(value); }}
            className={cn(filterInputClass, "mt-1 block min-w-56")}
            placeholder="Card name or Scryfall query"
          />
        </label>
        <button
          type="button"
          disabled={pending}
          onClick={() => search(false)}
          className={filterPrimaryButtonClass}
        >
          Search local
        </button>
        <button
          type="button"
          disabled={pending}
          onClick={() => search(true)}
          className={filterButtonClass}
        >
          Search Scryfall
        </button>
      </div>
      <p className="text-xs text-zinc-500">
        {pending ? "Searching…" : message}
      </p>
      {results.length ? (
        <form action={action} className="grid gap-2 md:grid-cols-[1fr_auto]">
          {Object.entries(hiddenFields).map(([name, value]) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))}
          <input type="hidden" name="cardId" value={selected?.cardId || ""} />
          <div className="min-w-0 space-y-2">
            <PrintingPicker
              label="Wishlist printings"
              selectedKey={selected?.cardId}
              onChoose={setSelected}
              stock={{ scope: "personal" }}
              options={results.map(result => ({
                key: result.cardId, cardId: result.cardId, item: result,
                name: result.name, setCode: result.setCode, number: result.collectorNumber,
                image: result.imageUri, finish: result.finishes.join(" / "),
                details: <>{result.ownedOtherPrintingQuantity} owned in other printings
                  {" \u00b7 "}{result.priceLabel}</>,
              }))}
            />
            {selected && <p className="text-sm" aria-live="polite">
              Selected: {selected.name} ({selected.setCode.toUpperCase()} #{selected.collectorNumber})
            </p>}
          </div>
          <SubmitButton
            pendingLabel="Changing…"
            className={cn(
              filterPrimaryButtonClass,
              "border-emerald-700 text-emerald-100 hover:bg-emerald-950/40",
            )}
            disabled={!selected}
          >
            Change printing
          </SubmitButton>
        </form>
      ) : null}
    </div>
  );
}

function WishlistDetailDrawer({
  row,
  onClose,
}: {
  row: WishlistTableRow;
  onClose: () => void;
}) {
  const [removeError, remove] = useActionState(removeManualWishlistItem, "");
  return (
    <CardDetailDrawer label={row.card.name} onClose={onClose}>
        {removeError && <p role="alert">{removeError}</p>}
        <div className="mb-4 flex items-start justify-between gap-4">
          <div>
            <h2 className="text-xl font-bold text-sky-100">{row.card.name}</h2>
            <p className="text-sm text-zinc-400">
              {row.sourceLabel} · need {row.needQuantity} · ready{" "}
              {row.readyQuantity} · get {row.getQuantity}
            </p>
          </div>
          <button
            onClick={onClose}
            className="rounded border border-zinc-700 px-3 py-1"
          >
            Close
          </button>
        </div>

        <section className="grid gap-4 md:grid-cols-[220px_1fr]">
          <div className="rounded border border-zinc-800 bg-zinc-900 p-2">
            {row.card.imageUri ? (
              <img
                src={row.card.imageUri}
                alt={row.card.name}
                className="w-full rounded"
              />
            ) : (
              <div className="flex aspect-[63/88] items-center justify-center text-sm text-zinc-400">
                No image
              </div>
            )}
          </div>
          <div className="space-y-3 text-sm">
            <h3 className="font-semibold">Card summary</h3>
            <p>
              <b>Mana Cost:</b> <CardManaCost card={row.card} showFaceNames />
            </p>
            <p>
              <b>Type Line:</b> {row.card.typeLine}
            </p>
            <p>
              <b>Set:</b> {row.card.setCode.toUpperCase()} #
              {row.card.collectorNumber}
            </p>
            <p>
              <b>Rarity:</b> {row.card.rarity}
            </p>
            <p>
              <b>Color Identity:</b>{" "}
              <ColorIdentityIcons value={row.colorIdentityLabel} />
            </p>
            <p>
              <b>Price:</b> {row.priceLabel}
            </p>
            <p>
              <b>Source:</b> {row.sourceLabel}
            </p>
          </div>
        </section>

        <section className="mt-4 space-y-2">
          <h3 className="font-semibold">Quantity summary</h3>
          <p className="text-sm text-zinc-400">
            Ready counts uncommitted copies that can fill deck needs. Manual
            requests remain in Get until completed.
          </p>
          <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
            <Metric label="Need" value={row.needQuantity} />
            <Metric label="Ready" value={row.readyQuantity} />
            <Metric label="Get" value={row.getQuantity} />
            <Metric label="Manual Qty" value={row.manualQuantity} />
            <Metric label="Deck Needed Qty" value={row.deckQuantity} />
          </div>
        </section>

        <section className="mt-4 space-y-3">
          <h3 className="font-semibold">Manual wishlist controls</h3>
          {row.sources.manual.length ? (
            row.sources.manual.map((item) => (
              <form
                key={item.id}
                action={updateManualWishlistItem}
                className="grid gap-2 rounded border border-zinc-800 p-3 sm:grid-cols-2 lg:grid-cols-3"
              >
                <input type="hidden" name="wishlistItemId" value={item.id} />
                <input type="hidden" name="revision" value={wishlistRevision(item.updatedAt) ?? ""} />
                <label className={cn(filterFieldClass, "text-zinc-400")}>
                  Qty
                  <input
                    name="quantity"
                    type="number"
                    min="1"
                    defaultValue={item.quantity}
                    className={cn(filterInputClass, "mt-1 w-full")}
                  />
                </label>
                <label className={cn(filterFieldClass, "text-zinc-400")}>
                  Priority
                  <input
                    name="priority"
                    defaultValue={item.priority || ""}
                    placeholder="Priority"
                    className={cn(filterInputClass, "mt-1 w-full")}
                  />
                </label>
                <label className={cn(filterFieldClass, "text-zinc-400")}>
                  Notes
                  <input
                    name="notes"
                    defaultValue={item.notes || ""}
                    placeholder="Notes"
                    className={cn(filterInputClass, "mt-1 w-full")}
                  />
                </label>
                {([
                  ["desiredFinish", "Finish"],
                  ["desiredCondition", "Condition"],
                  ["desiredLanguage", "Language"],
                ] as const).map(([field, label]) => (
                  <label key={field} className={cn(filterFieldClass, "text-zinc-400")}>
                    {label}
                    <input name={field} defaultValue={item[field] ?? ""} className={cn(filterInputClass, "mt-1 w-full")} />
                  </label>
                ))}
                <SubmitButton
                  pendingLabel="Saving…"
                  className="rounded border px-3 py-2"
                >
                  Save
                </SubmitButton>
                <SubmitButton
                  formAction={remove}
                    confirmMessage={`Remove the manual wish for ${row.card.name}?`}
                  pendingLabel="Removing…"
                  className="rounded border border-red-800 px-3 py-2 text-red-200"
                >
                  Remove
                </SubmitButton>
              </form>
            ))
          ) : (
            <ManualWishlistForm
              className="grid gap-2 rounded border border-zinc-800 p-3 md:grid-cols-[90px_130px_1fr_auto]"
            >
              <input type="hidden" name="cardId" value={row.card.id} />
              <label className={cn(filterFieldClass, "text-zinc-400")}>
                Qty
                <input
                  name="quantity"
                  type="number"
                  min="1"
                  defaultValue="1"
                  className={cn(filterInputClass, "mt-1 w-full")}
                />
              </label>
              <label className={cn(filterFieldClass, "text-zinc-400")}>
                Priority
                <input
                  name="priority"
                  placeholder="Priority"
                  className={cn(filterInputClass, "mt-1 w-full")}
                />
              </label>
              <label className={cn(filterFieldClass, "text-zinc-400")}>
                Notes
                <input
                  name="notes"
                  placeholder="Notes"
                  className={cn(filterInputClass, "mt-1 w-full")}
                />
              </label>
              <BrowseSubmitButton
                pendingLabel="Adding…"
                className={cn(
                  filterPrimaryButtonClass,
                  "border-emerald-700 text-emerald-100 hover:bg-emerald-950/40",
                )}
              >
                Add manual quantity
              </BrowseSubmitButton>
            </ManualWishlistForm>
          )}
        </section>

        <section className="mt-4 space-y-3">
          <h3 className="font-semibold">Needed for decks</h3>
          {row.sources.decks.length ? (
            row.sources.decks.map((need) => (
              <div
                key={need.deckCardId}
                className="space-y-3 rounded border border-zinc-800 p-3 text-sm"
              >
                <div>
                  <Link
                    href={`/decks/${need.deckId}`}
                    className="font-medium text-sky-200"
                  >
                    {need.deckName}
                  </Link>
                  <p className="text-zinc-400">
                    {need.section.toLowerCase()} · required{" "}
                    {need.requiredQuantity} · committed to this deck{" "}
                    {need.committedQuantity} · committed to other decks{" "}
                    {need.committedToOtherDecks} · missing{" "}
                    {need.missingQuantity}
                  </p>
                  <p className="text-zinc-500">
                    Selected printing: {need.selectedPrinting?.name} —{" "}
                    {need.selectedPrinting?.setCode.toUpperCase()} #
                    {need.selectedPrinting?.collectorNumber}; available exact{" "}
                    {need.availableExact}, other printings {need.availableOther}
                  </p>
                </div>
                {need.commitOptions.length ? (
                  <form
                    action={commitDeckCardToDeck}
                    className="grid gap-2 md:grid-cols-[1fr_90px_auto]"
                  >
                    <input type="hidden" name="deckId" value={need.deckId} />
                    <input
                      type="hidden"
                      name="deckCardId"
                      value={need.deckCardId}
                    />
                    <label className={cn(filterFieldClass, "text-zinc-400")}>
                      Source location
                      <select
                        name="inventoryItemId"
                        className={cn(filterInputClass, "mt-1 w-full")}
                      >
                        {need.commitOptions.map((option) => (
                          <option
                            key={option.inventoryItemId}
                            value={option.inventoryItemId}
                          >
                            {option.locationName}: {option.quantity}{" "}
                            {option.exact ? "exact" : "other printing"}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className={cn(filterFieldClass, "text-zinc-400")}>
                      Qty
                      <input
                        name="quantity"
                        type="number"
                        min="1"
                        max={need.missingQuantity}
                        defaultValue="1"
                        className={cn(filterInputClass, "mt-1 w-full")}
                      />
                    </label>
                    <SubmitButton
                      pendingLabel="Committing…"
                      className={cn(
                        filterPrimaryButtonClass,
                        "border-emerald-700 text-emerald-100 hover:bg-emerald-950/40",
                      )}
                    >
                      Commit available copy
                    </SubmitButton>
                  </form>
                ) : (
                  <p className="text-zinc-500">
                    No available uncommitted copies to commit.
                  </p>
                )}
                <div className="flex flex-wrap gap-2">
                  <form action={switchWishlistDeckCardToOwnedPrinting}>
                    <input type="hidden" name="deckId" value={need.deckId} />
                    <input
                      type="hidden"
                      name="deckCardId"
                      value={need.deckCardId}
                    />
                    <SubmitButton
                      pendingLabel="Switching…"
                      className={filterPrimaryButtonClass}
                    >
                      Use owned printing for this deck card
                    </SubmitButton>
                  </form>
                  <form action={switchWishlistDeckCardToCheapestPrinting}>
                    <input type="hidden" name="deckId" value={need.deckId} />
                    <input
                      type="hidden"
                      name="deckCardId"
                      value={need.deckCardId}
                    />
                    <SubmitButton
                      pendingLabel="Switching…"
                      className="rounded border border-violet-700 px-3 py-2 text-violet-100"
                    >
                      Use cheapest printing for this deck card
                    </SubmitButton>
                  </form>
                  <Link
                    href={`/decks/${need.deckId}`}
                    className={filterButtonClass}
                  >
                    View deck
                  </Link>
                </div>
                <WishlistPrintingPicker
                  label="Change deck card printing"
                  action={changeWishlistDeckCardPrinting}
                  hiddenFields={{
                    deckId: need.deckId,
                    deckCardId: need.deckCardId,
                  }}
                  defaultQuery={row.card.name}
                />
              </div>
            ))
          ) : (
            <p className="text-zinc-400">No deck-derived needs.</p>
          )}
        </section>

        <section className="mt-4 space-y-3">
          <h3 className="font-semibold">Inventory availability breakdown</h3>
          <div className="grid gap-3 md:grid-cols-2">
            <div className="rounded border border-zinc-800 p-3">
              <h4 className="font-medium">Uncommitted inventory</h4>
              {row.inventoryBreakdown.availableByLocation.length ? (
                row.inventoryBreakdown.availableByLocation.map((part) => (
                  <p key={part.name} className="text-sm text-zinc-300">
                    {part.name}: {part.quantity}
                  </p>
                ))
              ) : (
                <p className="text-sm text-zinc-500">No available copies.</p>
              )}
            </div>
            <div className="rounded border border-zinc-800 p-3">
              <h4 className="font-medium">Committed to decks</h4>
              {row.inventoryBreakdown.committedByDeck.length ? (
                row.inventoryBreakdown.committedByDeck.map((part) => (
                  <p key={part.name} className="text-sm text-zinc-300">
                    {part.name}: {part.quantity}
                  </p>
                ))
              ) : (
                <p className="text-sm text-zinc-500">No committed copies.</p>
              )}
            </div>
            <div className="rounded border border-zinc-800 p-3">
              <h4 className="font-medium">Exact selected printing owned</h4>
              <p className="text-sm text-zinc-300">
                Owned {row.inventoryBreakdown.exactOwned}; available{" "}
                {row.inventoryBreakdown.exactAvailable}
              </p>
            </div>
            <div className="rounded border border-zinc-800 p-3">
              <h4 className="font-medium">Owned in other printings</h4>
              <p className="text-sm text-zinc-300">
                Owned {row.inventoryBreakdown.otherPrintingOwned}; available{" "}
                {row.inventoryBreakdown.otherPrintingAvailable}
              </p>
              {row.inventoryBreakdown.otherPrintings.map((printing) => (
                <p key={printing.cardId} className="text-sm text-zinc-400">
                  {printing.name} — {printing.setCode.toUpperCase()} #
                  {printing.collectorNumber}: {printing.quantity} owned,{" "}
                  {printing.available} available
                </p>
              ))}
            </div>
          </div>
        </section>

        <section className="mt-4 space-y-3">
          <h3 className="font-semibold">Printing tools</h3>
          {row.sources.manual.length ? (
            row.sources.manual.map((item) => (
              <div
                key={item.id}
                className="space-y-3 rounded border border-zinc-800 p-3"
              >
                <h4 className="font-medium">Manual wishlist printing</h4>
                <div className="flex flex-wrap gap-2">
                  <form action={switchManualWishlistToOwnedPrinting}>
                    <input
                      type="hidden"
                      name="wishlistItemId"
                      value={item.id}
                    />
                    <SubmitButton
                      pendingLabel="Switching…"
                      className={filterPrimaryButtonClass}
                    >
                      Use owned printing
                    </SubmitButton>
                  </form>
                  <form action={switchManualWishlistToCheapestPrinting}>
                    <input
                      type="hidden"
                      name="wishlistItemId"
                      value={item.id}
                    />
                    <SubmitButton
                      pendingLabel="Switching…"
                      className="rounded border border-violet-700 px-3 py-2 text-violet-100"
                    >
                      Use cheapest printing
                    </SubmitButton>
                  </form>
                </div>
                <WishlistPrintingPicker
                  label="Change wishlist printing"
                  action={changeManualWishlistPrinting}
                  hiddenFields={{ wishlistItemId: item.id }}
                  defaultQuery={row.card.name}
                />
              </div>
            ))
          ) : (
            <p className="text-sm text-zinc-400">
              Add a manual wishlist entry above to manage wishlist printing
              preferences.
            </p>
          )}
        </section>
    </CardDetailDrawer>
  );
}

function Metric({ label, value }: { label: string; value: string | number }) {
  return (
    <div className="rounded bg-zinc-900 p-2">
      <div className="text-xs uppercase text-zinc-500">{label}</div>
      <div className="font-semibold text-zinc-100">{value}</div>
    </div>
  );
}

export function WishlistCardSizeField() {
  const explicitSize = useSearchParams().get("cardSize");
  return explicitSize ? <input type="hidden" name="cardSize" value={normalizeCollectionCardSize(explicitSize)} /> : null;
}

export function WishlistTable({
  lastRemoval,
  groups,
  totalRows,
  totalCards,
  page,
  pageSize,
  cardSize: initialCardSize,
  query,
}: {
  lastRemoval?: { token: string; count: number; remainingMs: number };
  groups: WishlistGroup[];
  totalRows: number;
  totalCards: number;
  page: number;
  pageSize: number;
  cardSize: CollectionCardSize;
  query: Record<string, string | undefined>;
}) {
  const [activeViewMode, setActiveViewMode] = useCardView("wishlistViewMode");
  const explicitSize = useSearchParams().get("cardSize");
  const [savedSize, saveSize] = useViewPreference("wishlistCardSize");
  const cardSize = explicitSize ? normalizeCollectionCardSize(explicitSize) : savedSize ?? initialCardSize;
  const [sorting, setSorting] = useState<SortingState>([]);
  const [savedColumns, setColumnVisibility] = useViewPreference("wishlistColumns");
  const columnVisibility = savedColumns ?? defaultVisibility;
  const [selection, setSelection] = useState(new Map<string, WishlistSelectionRow>());
  const [detailRow, setDetailRow] = useState<WishlistTableRow | null>(null);

  const data = useMemo<WishlistTableRow[]>(
    () =>
      groups.map((group) => {
        return {
          ...group,
          deckNamesLabel: decksLabel(group),
          deckNamesTitle: group.sources.decks
            .map((deck) => deck.deckName)
            .join(", "),
          priorityLabel:
            group.sources.manual
              .map((item) => item.priority)
              .filter(Boolean)
              .join(", ") || "—",
          notesLabel:
            group.sources.manual
              .map((item) => item.notes)
              .filter(Boolean)
              .join(" · ") || "—",
          colorIdentityLabel: colorIdentityLabel(
            (group.card as any).colorIdentity,
          ),
          priceLabel: formatMoney(group.estimatedPrice),
          setLabel: `${group.card.setCode.toUpperCase()} #${group.card.collectorNumber}`,
        };
      }),
    [groups],
  );

  function selectRows(rows: WishlistGroup[], checked: boolean) {
    setSelection(current => {
      const next = new Map(current);
      for (const row of rows) {
        if (checked) next.set(row.key, wishlistSelectionRow(row));
        else next.delete(row.key);
      }
      return next;
    });
  }

  const columns = useMemo<ColumnDef<InventoryRow>[]>(
    () => [
      {
        id: "select",
        header: ({ table }) => {
          const data = table.getCoreRowModel().rows.map(row => ownerWishFromRow(row.original));
          return <input
            type="checkbox"
            aria-label="Select this page of wishlist rows"
            checked={data.length > 0 && data.every(row => selection.has(row.key))}
            onChange={event => selectRows(data, event.target.checked)}
          />;
        },
        cell: ({ row }) => (
          <input
            type="checkbox"
            aria-label={`Select ${ownerWishFromRow(row.original).card.name}`}
            checked={selection.has(ownerWishFromRow(row.original).key)}
            onChange={event => selectRows([ownerWishFromRow(row.original)], event.target.checked)}
          />
        ),
        enableSorting: false,
      },
      {
        id: "cardName",
        accessorFn: (row) => ownerWishFromRow(row).card.name,
        header: "Card Name",
        cell: ({ row }) => (
          <button
            className="text-left text-sky-200 underline"
            onClick={() => setDetailRow(ownerWishFromRow(row.original))}
          >
            {ownerWishFromRow(row.original).card.name}
          </button>
        ),
      },
      {
        id: "wantedQty",
        accessorFn: (row) => ownerWishFromRow(row).needQuantity,
        header: "Need",
      },
      { id: "manualQty", accessorFn: (row) => ownerWishFromRow(row).manualQuantity, header: "Manual Qty" },
      {
        id: "deckNeededQty",
        accessorFn: (row) => ownerWishFromRow(row).deckQuantity,
        header: "Deck Needed Qty",
      },
      {
        id: "available",
        accessorFn: (row) => ownerWishFromRow(row).readyQuantity,
        header: "Ready",
      },
      {
        id: "missing",
        accessorFn: (row) => ownerWishFromRow(row).getQuantity,
        header: "Get",
      },
      { id: "source", accessorFn: (row) => ownerWishFromRow(row).sourceLabel, header: "Source" },
      {
        id: "decks",
        accessorFn: (row) => ownerWishFromRow(row).deckNamesLabel,
        header: "Decks",
        cell: ({ row }) => (
          <span title={ownerWishFromRow(row.original).deckNamesTitle}>
            {ownerWishFromRow(row.original).deckNamesLabel}
          </span>
        ),
      },
      {
        id: "set",
        accessorFn: (row) => ownerWishFromRow(row).setLabel,
        header: "Set",
        cell: ({ row }) => (
          <SetSymbol
            setCode={ownerWishFromRow(row.original).card.setCode}
            setName={ownerWishFromRow(row.original).card.setName}
            rarity={ownerWishFromRow(row.original).card.rarity}
          />
        ),
      },
      { id: "rarity", accessorFn: (row) => ownerWishFromRow(row).card.rarity, header: "Rarity" },
      {
        id: "manaCost",
        accessorFn: (row) => ownerWishFromRow(row).card.manaCost || "",
        header: "Mana Cost",
        cell: ({ row }) => <CardManaCost card={ownerWishFromRow(row.original).card} />,
      },
      {
        id: "typeLine",
        accessorFn: (row) => ownerWishFromRow(row).card.typeLine,
        header: "Type Line",
      },
      {
        id: "colorIdentity",
        accessorFn: (row) => ownerWishFromRow(row).colorIdentityLabel,
        header: "Color Identity",
        cell: ({ row }) => (
          <ColorIdentityIcons value={ownerWishFromRow(row.original).colorIdentityLabel} />
        ),
      },
      {
        id: "price",
        accessorFn: (row) => ownerWishFromRow(row).estimatedPrice ?? -1,
        header: "Price",
        cell: ({ row }) => ownerWishFromRow(row.original).priceLabel,
      },
      { id: "priority", accessorFn: (row) => ownerWishFromRow(row).priorityLabel, header: "Priority" },
      { id: "notes", accessorFn: (row) => ownerWishFromRow(row).notesLabel, header: "Notes" },
      {
        id: "actions",
        header: "Actions",
        cell: ({ row }) => (
          <RowActionMenu
            row={ownerWishFromRow(row.original)}
            onDetails={() => setDetailRow(ownerWishFromRow(row.original))}
          />
        ),
        enableSorting: false,
      },
    ],
    [selection],
  );

  // eslint-disable-next-line react-hooks/incompatible-library -- TanStack Table manages its own stable table instance API.
  const table = useReactTable({
    data,
    columns,
    state: { sorting, columnVisibility },
    onSortingChange: setSorting,
    onColumnVisibilityChange: (updater) => {
      setColumnVisibility(typeof updater === "function" ? updater(columnVisibility) : updater);
    },
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  const sizeClass = collectionCardGridClass(cardSize);

  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm text-zinc-400">View:</span>
          <CardViewSwitch value={activeViewMode} onChange={setActiveViewMode} />
          {activeViewMode === "binder" ? (
            <>
              <span className="ml-2 text-sm text-zinc-400">Card Size:</span>
              {(["small", "medium", "large"] as const).map((size) => (
                <button
                  key={size}
                  type="button"
                  className={`border px-2 py-1 capitalize ${cardSize === size ? "bg-zinc-800" : ""}`}
                  onClick={() => {
                    saveSize(size);
                    if (explicitSize) {
                      const url = new URL(window.location.href);
                      url.searchParams.set("cardSize", size);
                      window.history.replaceState(null, "", url);
                    }
                  }}
                >
                  {size[0].toUpperCase() + size.slice(1)}
                </button>
              ))}
            </>
          ) : null}
        </div>
        <p className="text-sm text-zinc-400">
          Showing {(page - 1) * pageSize + (data.length ? 1 : 0)}–
          {(page - 1) * pageSize + data.length} of {totalRows}
        </p>
      </div>
      <WishlistBulkActions selection={selection} setSelection={setSelection} totalRows={totalRows}
        query={query} lastRemoval={lastRemoval} />
      {activeViewMode !== "binder" ? (
        <>
          <details>
            <summary className="cursor-pointer text-sm text-zinc-300">
              Columns
            </summary>
            <div className="mt-2 grid grid-cols-2 gap-2 md:grid-cols-4">
              {table.getAllLeafColumns().map((column) => (
                <label key={column.id} className="text-sm">
                  <input
                    type="checkbox"
                    checked={column.getIsVisible()}
                    onChange={column.getToggleVisibilityHandler()}
                  />{" "}
                  {column.columnDef.header as string}
                </label>
              ))}
            </div>
          </details>
          <div className="overflow-x-auto border border-zinc-800">
            <table data-card-view={activeViewMode} className="w-full text-sm">
              <thead className="bg-zinc-950">
                {table.getHeaderGroups().map((headerGroup) => (
                  <tr key={headerGroup.id}>
                    {headerGroup.headers.map((header) => (
                      <th
                        key={header.id}
                        className="border-b border-zinc-800 p-2 text-left align-middle"
                        onClick={header.column.getToggleSortingHandler()}
                      >
                        {flexRender(
                          header.column.columnDef.header,
                          header.getContext(),
                        )}
                        {{ asc: " ↑", desc: " ↓" }[
                          header.column.getIsSorted() as string
                        ] ?? null}
                      </th>
                    ))}
                  </tr>
                ))}
              </thead>
              <tbody>
                {table.getRowModel().rows.map((row) => (
                  <tr
                    key={getRowId(row.original)}
                    className="border-b border-zinc-800 hover:bg-zinc-900/70"
                  >
                    {row.getVisibleCells().map((cell) => (
                      <td key={cell.id} className="p-2 align-middle">
                        {flexRender(
                          cell.column.columnDef.cell,
                          cell.getContext(),
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
            {data.length === 0 ? (
              <p className="p-6 text-zinc-400">
                No wishlist needs match this view.
              </p>
            ) : null}
          </div>
        </>
      ) : (
        <div className={`grid gap-3 ${sizeClass}`}>
          {data.map((row) => (
            <article
              key={getRowId(row)}
              className="relative rounded border border-zinc-800 bg-zinc-950 p-3 hover:bg-zinc-900/70"
            >
              <label className="inline-flex items-center gap-2 pb-2 text-sm">
                <input type="checkbox" aria-label={`Select ${row.card.name}`} checked={selection.has(row.key)}
                  onChange={event => selectRows([row], event.target.checked)} /> Select
              </label>
              <div className="absolute right-2 top-2">
                <RowActionMenu row={row} onDetails={() => setDetailRow(row)} />
              </div>
              <button
                type="button"
                onClick={() => setDetailRow(row)}
                className="block w-full text-left"
              >
                {row.card.imageUri ? (
                  <img
                    src={row.card.imageUri}
                    alt={row.card.name}
                    loading="lazy"
                    decoding="async"
                    width={265}
                    height={370}
                    className="mb-3 aspect-[63/88] w-full rounded object-cover"
                  />
                ) : (
                  <div className="mb-3 flex aspect-[63/88] items-center justify-center rounded bg-zinc-900 text-sm text-zinc-400">
                    No image
                  </div>
                )}
                <h3 className="font-semibold text-sky-100">{row.card.name}</h3>
                <p className="text-sm text-zinc-400">{row.card.typeLine}</p>
                <div className="mt-2 grid grid-cols-2 gap-2 text-xs">
                  <Metric label="Need" value={row.needQuantity} />
                  <Metric label="Ready" value={row.readyQuantity} />
                  <Metric label="Get" value={row.getQuantity} />
                  <Metric label="Source" value={row.sourceLabel} />
                </div>
                <div className="mt-2 flex items-center justify-between text-sm">
                  <span className="rounded-full border border-zinc-700 px-2 py-0.5">
                    {row.sourceLabel}
                  </span>
                  <span>{row.priceLabel}</span>
                </div>
              </button>
            </article>
          ))}
          {data.length === 0 ? (
            <p className="rounded border border-zinc-800 p-6 text-zinc-400 sm:col-span-2 lg:col-span-4">
              No wishlist needs match this view.
            </p>
          ) : null}
        </div>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded border border-zinc-800 p-3 text-sm">
        <span>
          Page {page} of {totalPages}
        </span>
        <div className="flex gap-2">
          <Link
            href={hrefFor({ page: Math.max(1, page - 1) })}
            className={`rounded border px-3 py-1 ${page <= 1 ? "pointer-events-none opacity-50" : ""}`}
          >
            Previous
          </Link>
          <Link
            href={hrefFor({ page: Math.min(totalPages, page + 1) })}
            className={`rounded border px-3 py-1 ${page >= totalPages ? "pointer-events-none opacity-50" : ""}`}
          >
            Next
          </Link>
        </div>
      </div>
      <div className="rounded border border-dashed border-zinc-800 p-3 text-sm text-zinc-500">
        Infinite scroll sentinel: paginated mode is active; use Next to load the
        next wishlist page without duplicate rows.
      </div>
      {detailRow ? (
        <WishlistDetailDrawer
          row={detailRow}
          onClose={() => setDetailRow(null)}
        />
      ) : null}
    </section>
  );
}
