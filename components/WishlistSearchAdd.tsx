"use client";

import { BrowseSubmitButton } from "./feedback/BrowseSubmitButton";
import { ManualWishlistForm } from "./ManualWishlistForm";

import { CardNameSearch } from "./CardNameSearch";
import { useWishlistPrintingSearch } from "./PrintingSearch";

import { useState } from "react";
import type {
  DeckCardSearchResult,
} from "@/lib/deck-search";
import {
  cn,
  filterButtonClass,
  filterFieldClass,
  filterInputClass,
  filterPrimaryButtonClass,
  filterSelectClass,
} from "@/components/filterStyles";

export function WishlistSearchAdd() {
  const [query, setQuery] = useState("");
  const { data: response, results, options, search, loading: pending, error } = useWishlistPrintingSearch(query);
  const [choice, setSelected] = useState<DeckCardSearchResult | null>(null);
  const selected = results.find(row => row.cardId === choice?.cardId) ?? results[0] ?? null;
  const message = error || response?.message || "Search for a card name or printing.";

  return (
    <details className="group rounded border border-zinc-800">
      <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-3 p-4 hover:bg-zinc-900/50">
        <span className="text-xl font-semibold">
          Add a manual wishlist card
        </span>
        <span className="text-sm text-zinc-400">
          Search a printing, then set quantity and preferences.
        </span>
      </summary>
      <div className="space-y-3 border-t border-zinc-800 p-4">
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            search(false);
          }}
        >
          <label className={filterFieldClass}>
            Card search
            <CardNameSearch aria-label="Card search" options={options} onPick={setSelected}
              value={query}
              onValue={value => { setSelected(null); setQuery(value); }}
              className={cn(filterInputClass, "mt-1 block min-w-72")}
              placeholder="Card name or Scryfall query, e.g. command tower set:c20"
            />
          </label>
          <button
            type="submit"
            disabled={pending}
            className={filterPrimaryButtonClass}
          >
            Search local
          </button>
          <button
            type="button"
            onClick={() => search(true)}
            disabled={pending}
            className={filterButtonClass}
          >
            Search Scryfall
          </button>
          <p className="text-sm text-zinc-400" role="status">
            {pending ? "Searching…" : message}
          </p>
        </form>
        {response?.results.length ? (
          <ManualWishlistForm
            className="grid gap-3 rounded border border-zinc-800 bg-zinc-950 p-3 lg:grid-cols-[1fr_96px_120px_1fr_auto]"
          >
            <label className={cn(filterFieldClass, "lg:col-span-2")}>
              Selected printing
              <select
                value={selected?.cardId || ""}
                onChange={(event) =>
                  setSelected(
                    response.results.find(
                      (result) => result.cardId === event.target.value,
                    ) ?? null,
                  )
                }
                className={cn(filterSelectClass, "mt-1 w-full")}
              >
                {response.results.map((result) => (
                  <option key={result.cardId} value={result.cardId}>
                    {result.name} — {result.setCode.toUpperCase()} #
                    {result.collectorNumber} · owned {result.ownedExactQuantity}{" "}
                    (+{result.ownedOtherPrintingQuantity} other) ·{" "}
                    {result.priceLabel}
                  </option>
                ))}
              </select>
            </label>
            <input type="hidden" name="cardId" value={selected?.cardId || ""} />
            <input
              type="hidden"
              name="scryfallId"
              value={selected?.scryfallId || ""}
            />
            <input
              type="hidden"
              name="cardName"
              value={selected?.name || query}
            />
            <label className={filterFieldClass}>
              Quantity
              <input
                name="quantity"
                type="number"
                min="1"
                defaultValue="1"
                className={cn(filterInputClass, "mt-1 w-full")}
              />
            </label>
            <label className={filterFieldClass}>
              Priority
              <input
                name="priority"
                placeholder="High"
                className={cn(filterInputClass, "mt-1 w-full")}
              />
            </label>
            <label className={filterFieldClass}>
              Notes
              <input
                name="notes"
                placeholder="Promo, budget, etc."
                className={cn(filterInputClass, "mt-1 w-full")}
              />
            </label>
            <div className="grid grid-cols-3 gap-2 lg:col-span-4">
              <input
                name="desiredFinish"
                placeholder="Finish"
                className={filterInputClass}
              />
              <input
                name="desiredCondition"
                placeholder="Condition"
                className={filterInputClass}
              />
              <input
                name="desiredLanguage"
                placeholder="Language"
                className={filterInputClass}
              />
            </div>
            <BrowseSubmitButton
              pendingLabel="Adding to wishlist..."
              disabled={!selected}
              className={cn(
                filterPrimaryButtonClass,
                "border-emerald-700 text-emerald-100 hover:bg-emerald-950/40",
              )}
            >
              Add wishlist
            </BrowseSubmitButton>
            {selected ? (
              <div className="text-xs text-zinc-400 lg:col-span-5">
                {selected.setName} · {selected.rarity} · finishes:{" "}
                {selected.finishes.join(", ") || "unknown"} · locations:{" "}
                {selected.locationSummary || "not owned"}
              </div>
            ) : null}
          </ManualWishlistForm>
        ) : null}
      </div>
    </details>
  );
}
