"use client";

import { useState } from "react";
import type { DeckCardSearchResponse } from "@/lib/deck-search";
import { cardSearchUrl, useCardSearch } from "./CardNameSearch";

export function usePrintingSearch(query: string, options: {
  endpoint?: string; includeScryfall?: boolean; localOnly?: boolean; attempt?: number;
} = {}) {
  const url = new URL(options.endpoint ?? "/api/decks/card-search", "http://localhost");
  const league = url.pathname === "/api/league/card-search";
  if (options.includeScryfall) url.searchParams.set("scryfall", "1");
  if (options.localOnly) url.searchParams.set("localOnly", "1");
  const search = useCardSearch<DeckCardSearchResponse>(query.trim().length >= 2
    ? cardSearchUrl(league ? "leagueDeck" : "catalog", query, url.searchParams) : null, options.attempt);
  const results = search.data?.results ?? [];
  return { ...search, results, options: results.map(item => ({
    key: item.cardId, item, label: item.name,
    description: [item.setCode.toUpperCase(), "#" + item.collectorNumber, item.priceLabel].join(" · "),
  })) };
}

// Wishlist screens can broaden a local suggestion search on
// submit. Bind that choice to its query so new keystrokes start locally.
export function useWishlistPrintingSearch(query: string) {
  const [submitted, setSubmitted] = useState({ query: "", remote: false, attempt: 0 });
  const current = submitted.query === query;
  const result = usePrintingSearch(query, {
    localOnly: !current, includeScryfall: current && submitted.remote, attempt: submitted.attempt,
  });
  return { ...result, search: (remote: boolean) => setSubmitted(previous => ({
    query, remote, attempt: previous.attempt + 1,
  })) };
}
