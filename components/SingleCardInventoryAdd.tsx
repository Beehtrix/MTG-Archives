"use client";

import { CardNameSearch } from "./CardNameSearch";
import { usePrintingSearch } from "./PrintingSearch";

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { StorageDestinationPicker } from "./StorageDestinationPicker";
import type { StorageLocation } from "@/lib/storage-sections";
import { z } from "zod";
import { captureUuid } from "@/lib/acquisition-browser-queue";
import { FoilStatus } from "@prisma/client";
import { SubmitButton } from "@/components/feedback/SubmitButton";
import { SetSymbol } from "@/components/mtg/CardSymbols";
import { ManaCost } from "@/components/mtg/ManaCost";
import { addSingleCardToInventory } from "@/app/imports/actions";
import type { DeckCardSearchResult } from "@/lib/deck-search";
import {
  cn,
  filterFieldClass,
  filterInputClass,
  filterPrimaryButtonClass,
  filterSelectClass,
  filterTextareaClass,
} from "@/components/filterStyles";

export type ManualAddLocation = { id: string; name: string };

const draftSchema = z.object({
  requestId: z.string().uuid().optional(),
  query: z.string(), quantity: z.number(), includeScryfall: z.boolean(),
  selected: z.object({ cardId: z.string(), name: z.string(), setCode: z.string(), collectorNumber: z.string().nullable() }).nullable(),
  foilStatus: z.nativeEnum(FoilStatus), condition: z.string(), language: z.string(),
  locationId: z.string(), section: z.string(), notes: z.string(),
});
type Draft = z.infer<typeof draftSchema>;

type ManualAddProps = {
  locations: ManualAddLocation[];
  userId: string;
  receipt?: string;
  storageLocations?: StorageLocation[];
  defaultLocationId?: string;
  added?: boolean;
  embedded?: boolean;
  sectionSuggestions?: string[];
};

const subscribeHydration = () => () => {};

export function SingleCardInventoryAdd(props: ManualAddProps) {
  const hydrated = useSyncExternalStore(subscribeHydration, () => true, () => false);
  if (!hydrated) return <p role="status">Loading card entry...</p>;
  return <ManualAddForm key={JSON.stringify([props.userId, props.receipt, props.defaultLocationId])} {...props} />;
}

function ManualAddForm({
  locations,
  userId,
  receipt,
  storageLocations = [],
  defaultLocationId,
  added,
  embedded = false,
  sectionSuggestions = [],
}: ManualAddProps) {
  const storageKey = `manual-add:${userId}`;
  const [draft, setDraft] = useState<Draft>(() => {
    let restored: Draft = {
      query: "", quantity: 1, includeScryfall: false, selected: null, foilStatus: FoilStatus.NONFOIL,
      condition: "NM", language: "EN", locationId: defaultLocationId ?? "", section: "", notes: "",
    };
    try {
      if (!receipt || sessionStorage.getItem(storageKey + ":receipt") === receipt) {
        const parsed = draftSchema.safeParse(JSON.parse(sessionStorage.getItem(storageKey) ?? "null"));
        if (parsed.success) restored = parsed.data;
      }
    } catch { /* An unavailable or outdated draft should still allow a new entry. */ }
    return { ...restored, requestId: restored.requestId ?? captureUuid() };
  });
  useEffect(() => {
    try {
      sessionStorage.setItem(storageKey, JSON.stringify(draft));
      if (receipt) sessionStorage.setItem(storageKey + ":receipt", receipt);
    } catch { /* Storage may be unavailable. */ }
  }, [draft, storageKey, receipt]);
  const update = (changes: Partial<Draft>) => setDraft(previous => ({ ...previous, ...changes }));
  const { query, quantity, includeScryfall, selected } = draft;
  const [submitted, setSubmitted] = useState({ query: "", attempt: 0 });
  const { data: response, options, results, error, loading } = usePrintingSearch(query, {
    includeScryfall, localOnly: submitted.query !== query && !includeScryfall, attempt: submitted.attempt,
  });
  const status = loading ? "Searching printings…" : error || response?.message || "";
  function search() { setSubmitted(current => ({ query, attempt: current.attempt + 1 })); }
  function pick(result: DeckCardSearchResult) {
    update({ selected: { cardId: result.cardId, name: result.name, setCode: result.setCode, collectorNumber: result.collectorNumber } });
  }

  const selectedLabel = useMemo(
    () =>
      selected
        ? `${selected.name} — ${selected.setCode.toUpperCase()} #${selected.collectorNumber}`
        : "No printing selected",
    [selected],
  );

  return (
    <section
      className={cn(
        "space-y-3",
        !embedded && "rounded border border-sky-900 bg-sky-950/10 p-4",
      )}
    >
      {!embedded || added ? (
        <div className="flex flex-wrap items-center justify-between gap-2">
          {!embedded ? (
            <h2 className="text-xl font-semibold">Add one card</h2>
          ) : null}
          {added ? (
            <span className="rounded border border-emerald-700 px-2 py-1 text-sm text-emerald-100">
              Card added to inventory.
            </span>
          ) : null}
        </div>
      ) : null}
      <form onSubmit={(event) => { event.preventDefault(); void search(); }} className="grid gap-2 md:grid-cols-[1fr_auto]">
        <label className={filterFieldClass}>
          Search by card name or printing
          <CardNameSearch aria-label="Search by card name or printing" options={options} onPick={pick}
            value={query} onValue={value => update({query:value, selected:null})}
            className={cn(filterInputClass, "mt-1 w-full")}
            placeholder="Card name or Scryfall query, e.g. command tower set:c20"
          />
        </label>
        <button
          type="submit"
          disabled={loading}
          className={cn(filterPrimaryButtonClass, "self-end")}
        >
          {loading ? "Searching…" : "Search"}
        </button>
      </form>
      <label className="flex items-center gap-2 text-sm text-[var(--app-text)]">
        <input
          type="checkbox"
          checked={includeScryfall}
          onChange={(event) => update({includeScryfall:event.target.checked})}
        />
        Include Scryfall fallback for plain-name searches
      </label>
      <p className="text-sm app-muted" aria-live="polite">
        {status}
      </p>
      <div className="max-h-80 space-y-2 overflow-auto">
        {results.map((result) => (
          <button
            key={result.cardId}
            type="button"
            aria-pressed={selected?.cardId === result.cardId}
            onClick={() => pick(result)}
            className={`grid w-full gap-3 rounded border p-2 text-left md:grid-cols-[56px_1fr] ${selected?.cardId === result.cardId ? "border-[var(--app-accent)] bg-[var(--app-accent-soft)]" : "border-[var(--app-border)] bg-[var(--app-surface)]"}`}
          >
            {result.imageUri ? (
              <img
                src={result.imageUri}
                alt=""
                className="h-20 w-14 rounded object-cover"
              />
            ) : (
              <span className="h-20 w-14 rounded bg-zinc-800" />
            )}
            <span className="space-y-1">
              <span className="flex flex-wrap items-center gap-2">
                <strong>{result.name}</strong>
                <ManaCost value={result.manaCost} />
                <SetSymbol
                  setCode={result.setCode}
                  setName={result.setName}
                  rarity={result.rarity}
                />
              </span>
              <span className="block text-xs text-[var(--app-text)]">
                {result.typeLine}
              </span>
              <span className="block text-xs app-muted">
                {result.setName} · {result.setCode.toUpperCase()} #
                {result.collectorNumber} · {result.rarity} · {result.priceLabel}{" "}
                · {result.finishes.join(", ") || "finish unknown"}
              </span>
            </span>
          </button>
        ))}
      </div>
      <form
        action={addSingleCardToInventory}
        className="grid gap-3 rounded border border-zinc-800 p-3 md:grid-cols-3"
      >
        <datalist id="manual-location-sections">
          {sectionSuggestions.map((section) => (
            <option key={section} value={section} />
          ))}
        </datalist>
        <input type="hidden" name="requestId" value={draft.requestId ?? ""} />
        <input type="hidden" name="cardId" value={selected?.cardId ?? ""} />
        <p className="text-sm text-[var(--app-text)] md:col-span-3">
          Selected: <span className="text-[var(--app-text)]">{selectedLabel}</span>
        </p>
        <label className={filterFieldClass}>
          Quantity
          <input
            name="quantity"
            type="number"
            min={1}
            value={quantity}
            onChange={(event) => update({quantity:Number(event.target.value)})}
            className={cn(filterInputClass, "mt-1 w-full")}
          />
        </label>
        <label className={filterFieldClass}>
          Finish
          <select
            name="foilStatus"
            value={draft.foilStatus}
            onChange={event => update({foilStatus:event.target.value as FoilStatus})}
            className={cn(filterSelectClass, "mt-1 w-full")}
          >
            <option value={FoilStatus.NONFOIL}>Nonfoil</option>
            <option value={FoilStatus.FOIL}>Foil</option>
            <option value={FoilStatus.ETCHED}>Etched</option>
          </select>
        </label>
        <label className={filterFieldClass}>
          Condition
          <input
            name="condition"
            value={draft.condition}
            onChange={event => update({condition:event.target.value})}
            className={cn(filterInputClass, "mt-1 w-full")}
          />
        </label>
        <label className={filterFieldClass}>
          Language
          <input
            name="language"
            value={draft.language}
            onChange={event => update({language:event.target.value})}
            className={cn(filterInputClass, "mt-1 w-full")}
          />
        </label>
        <div className="md:col-span-3">
          <StorageDestinationPicker
            locations={
              storageLocations.length
                ? storageLocations
                : locations.map((l) => ({ ...l, sections: [] }))
            }
            locationId={draft.locationId}
            onLocationChange={locationId => update({locationId})}
            section={draft.section}
            onSectionChange={section => update({section})}
            incomingQuantity={quantity}
            locationField="locationId"
            sectionField="locationSection"
          />
        </div>
        <label className={cn(filterFieldClass, "md:col-span-3")}>
          Notes
          <textarea
            name="notes"
            rows={2}
            value={draft.notes}
            onChange={event => update({notes:event.target.value})}
            className={cn(filterTextareaClass, "mt-1 w-full")}
          />
        </label>
        <SubmitButton
          pendingLabel="Adding…"
          disabled={!selected || locations.length === 0}
          className={cn(filterPrimaryButtonClass, "md:col-span-3")}
        >
          Add selected printing to inventory
        </SubmitButton>
      </form>
    </section>
  );
}
