"use client";

import type { FormEvent } from "react";
import { useId, useState } from "react";
import { CardNameSearch, inventoryNameSearchUrl, useCardSearch } from "./CardNameSearch";
import { matchingCardNames } from "@/lib/card-name-suggestions";
import { useInventoryWorkspace } from "./InventoryWorkspace";
import {
  cn,
  filterButtonClass,
  filterInputClass,
  filterPanelClass,
  filterPrimaryButtonClass,
} from "./filterStyles";

type InventoryQuickCardNameSearchProps = {
  actionPath: string;
  params: Record<string, string | string[] | undefined>;
  suggestionsEndpoint?: string;
  suggestionNames?: string[];
};

type AutocompleteOption = {
  value: string;
  label: string;
  description?: string;
};

const OMITTED_PARAMS = new Set(["cardName", "page"]);
const INVENTORY_SCROLL_STORAGE_KEY = "mtg-inventory-scroll-y";

function paramEntries(params: InventoryQuickCardNameSearchProps["params"]) {
  return Object.entries(params).flatMap(([key, value]) => {
    if (OMITTED_PARAMS.has(key) || value === undefined) return [];
    const values = Array.isArray(value) ? value : [value];
    return values.map((entry) => [key, String(entry)] as const);
  });
}

function first(
  params: InventoryQuickCardNameSearchProps["params"],
  key: string,
) {
  const value = params[key];
  if (Array.isArray(value)) return value[0] || "";
  return value ? String(value) : "";
}

export function InventoryQuickCardNameSearch(props: InventoryQuickCardNameSearchProps) {
  return <QuickCardNameForm key={first(props.params, "cardName")} {...props} />;
}

function QuickCardNameForm({
  actionPath,
  params,
  suggestionNames,
  suggestionsEndpoint = actionPath.startsWith("/public")
    ? "/api/public/inventory/filter-suggestions"
    : "/api/inventory/filter-suggestions",
}: InventoryQuickCardNameSearchProps) {
  const inputId = useId();
  const entries = paramEntries(params);
  const cardName = first(params, "cardName");
  const workspace = useInventoryWorkspace();
  const [localValue, setLocalValue] = useState(cardName);
  const value = workspace?.cardName ?? localValue;
  const setValue = workspace?.setCardName ?? setLocalValue;
  const search = new URLSearchParams();
  for (const [key, val] of entries) search.append(key, val);
  const { data } = useCardSearch<{ suggestions: AutocompleteOption[] }>(
    !suggestionNames && value.trim() ? inventoryNameSearchUrl(suggestionsEndpoint, value, search) : null,
  );
  const suggestions: AutocompleteOption[] = suggestionNames ? matchingCardNames(suggestionNames, value) : data?.suggestions ?? [];
  const clearParams = new URLSearchParams();
  entries.forEach(([key, entryValue]) => clearParams.append(key, entryValue));
  clearParams.set("page", "1");
  const clearHref = `${actionPath}?${clearParams.toString()}`;

  function buildUrl(nextCardName: string) {
    const next = new URLSearchParams();
    const filters = workspace
      ? document.getElementById("inventory-workspace-filters")
      : null;
    if (filters instanceof HTMLFormElement) {
      new FormData(filters).forEach((value, key) => {
        const clean = String(value).trim();
        if (clean && key !== "cardName") next.append(key, clean);
      });
    } else entries.forEach(([key, entryValue]) => next.append(key, entryValue));
    const clean = nextCardName.trim();
    if (clean) next.set("cardName", clean);
    next.set("page", "1");
    const query = next.toString();
    return query ? `${actionPath}?${query}` : actionPath;
  }

  function navigateWithCardName(nextCardName: string) {
    window.sessionStorage.setItem(
      INVENTORY_SCROLL_STORAGE_KEY,
      String(window.scrollY),
    );
    const href = buildUrl(nextCardName);
    if (workspace) window.location.assign(href);
    else window.location.replace(href);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    navigateWithCardName(value);
  }

  return (
    <section
      className={
        workspace ? "inventory-quick-search" : cn(filterPanelClass, "space-y-2")
      }
    >
      <form
        action={actionPath}
        method="get"
        className="relative flex flex-col gap-2 sm:flex-row sm:items-end"
        onSubmit={handleSubmit}
      >
        <input type="hidden" name="page" value="1" />
        {entries.map(([key, entryValue], index) => (
          <input
            key={`${key}-${entryValue}-${index}`}
            type="hidden"
            name={key}
            value={entryValue}
          />
        ))}
        <label
          className="block flex-1 text-xs font-medium text-zinc-300 sm:relative"
          htmlFor={inputId}
        >
          Quick card name search
          <CardNameSearch id={inputId} name="cardName" aria-label="Quick card name search" value={value} onValue={setValue}
            onPick={navigateWithCardName}
            options={suggestions.map(item => ({ ...item, key: item.value, item: item.value }))}
            placeholder="Search card name…" className={cn(filterInputClass, "mt-1 w-full")} />
        </label>
        <div className="flex gap-2">
          <button className={filterPrimaryButtonClass}>Search</button>
          {cardName ? (
            <a className={filterButtonClass} href={clearHref}>
              Clear
            </a>
          ) : null}
        </div>
      </form>
    </section>
  );
}
