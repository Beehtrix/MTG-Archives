"use client";

import { useMemo, useRef, useState } from "react";
import { SetSymbol } from "@/components/mtg/CardSymbols";
import { ManaCost } from "@/components/mtg/ManaCost";
import { PrintingPicker } from "./PrintingPicker";
import {
  cn,
  filterPrimaryButtonClass,
  filterSelectClass,
} from "@/components/filterStyles";
import type {
  DeckCardSearchResponse,
  DeckCardSearchResult,
} from "@/lib/deck-search";
import {
  filterExactCardPrintings,
  getPrintingSetOptions,
} from "@/lib/deck-printing-options";

export function DeckPrintingChooser({
  cardName,
  selectedCardId,
  onSelect,
  showOwnership = false,
  cardSearchEndpoint = "/api/decks/card-search",
}: {
  cardName: string;
  selectedCardId?: string | null;
  onSelect: (result: DeckCardSearchResult | null) => void;
  showOwnership?: boolean;
  cardSearchEndpoint?: string;
}) {
  const [results, setResults] = useState<DeckCardSearchResult[]>([]);
  const [selectedSet, setSelectedSet] = useState("");
  const [status, setStatus] = useState(
    `Find available printings of ${cardName}.`,
  );
  const [loading, setLoading] = useState(false);
  const requestId = useRef(0);
  const leagueId = new URL(cardSearchEndpoint, "http://localhost").searchParams.get("leagueId");
  const setOptions = useMemo(
    () => getPrintingSetOptions(results, cardName),
    [cardName, results],
  );
  const visibleResults = useMemo(
    () => filterExactCardPrintings(results, cardName, selectedSet),
    [cardName, results, selectedSet],
  );

  async function search() {
    const id = ++requestId.current;
    setLoading(true);
    setSelectedSet("");
    onSelect(null);
    setStatus(`Finding printings of ${cardName}…`);
    try {
      const params = new URLSearchParams({
        q: cardName,
        scryfall: "1",
        limit: "175",
      });
      const response = await fetch(
        `${cardSearchEndpoint}${cardSearchEndpoint.includes("?") ? "&" : "?"}${params.toString()}`,
      );
      if (!response.ok) throw new Error("Printing search failed.");
      const json = (await response.json()) as DeckCardSearchResponse;
      if (requestId.current !== id) return;
      const exactResults = filterExactCardPrintings(json.results, cardName);
      setResults(exactResults);
      setStatus(
        exactResults.length
          ? `${exactResults.length} ${exactResults.length === 1 ? "printing" : "printings"} found.`
          : `No printings of ${cardName} were found.`,
      );
    } catch (error) {
      if (requestId.current !== id) return;
      setResults([]);
      setStatus(
        error instanceof Error ? error.message : "Printing search failed.",
      );
    } finally {
      if (requestId.current === id) setLoading(false);
    }
  }

  function changeSet(nextSet: string) {
    setSelectedSet(nextSet);
    if (
      selectedCardId &&
      !filterExactCardPrintings(results, cardName, nextSet).some(
        (result) => result.cardId === selectedCardId,
      )
    ) {
      onSelect(null);
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <p className="text-sm text-zinc-300">
          Printings for <strong className="text-zinc-100">{cardName}</strong>
        </p>
        <button
          type="button"
          onClick={search}
          disabled={loading}
          className={cn(filterPrimaryButtonClass, "shrink-0")}
        >
          {loading ? "Finding printings…" : "Find printings"}
        </button>
      </div>
      <p className="text-xs text-zinc-400" aria-live="polite">
        {status}
      </p>
      {results.length ? (
        <label className="block text-xs font-medium text-zinc-200">
          Filter by set
          <select
            value={selectedSet}
            onChange={(event) => changeSet(event.target.value)}
            className={cn(filterSelectClass, "mt-1 w-full")}
          >
            <option value="">All sets ({setOptions.length})</option>
            {setOptions.map((set) => (
              <option key={set.code} value={set.code}>
                {set.name} ({set.code.toUpperCase()})
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <PrintingPicker label="Deck printings" selectedKey={selectedCardId} onChoose={onSelect} filterSets={false}
        stock={leagueId ? { scope: "pool", leagueId } : { scope: "personal" }}
        options={visibleResults.map(result => ({
          key: result.cardId, cardId: result.cardId, item: result, name: result.name,
          setCode: result.setCode, number: result.collectorNumber, image: result.imageUri,
          details: <><ManaCost value={result.manaCost} /> <SetSymbol setCode={result.setCode} setName={result.setName} rarity={result.rarity} /> {result.typeLine} · {result.setName} · {result.rarity} · {result.priceLabel}
            {showOwnership && <> · {result.ownedOtherPrintingQuantity} owned in other printings {result.locationSummary}</>}</>,
        }))} />
    </div>
  );
}
