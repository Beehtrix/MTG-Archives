"use client";

import { useEffect, useId, useState, type InputHTMLAttributes, type Ref } from "react";

type Scope = "inventory" | "publicInventory" | "memberInventory" | "publicWishlist" | "leagueInventory" |
  "catalog" | "catalogNames" | "leagueDeck" | "season" | "trade" | "seasonTrade";

export function cardSearchUrl(scope: Scope, query: string, params = new URLSearchParams()) {
  const search = new URLSearchParams(params);
  search.set("searchScope", scope);
  search.set("q", query.trim());
  return "/api/cards/search?" + search.toString();
}

export function inventoryNameSearchUrl(endpoint: string, query: string, filters: URLSearchParams) {
  const url = new URL(endpoint, "http://localhost");
  const [, , visibility, area, member] = url.pathname.split("/");
  const params = new URLSearchParams(filters);
  url.searchParams.forEach((value, key) => params.set(key, value));
  // Preserve explicitly supplied suggestion providers outside the inventory API.
  if (!url.pathname.endsWith("/filter-suggestions")) {
    params.set("kind", "cardName");
    params.set("q", query.trim());
    params.set("limit", "12");
    return url.pathname + "?" + params.toString();
  }
  if (visibility === "public") {
    if (member && member !== "filter-suggestions") params.set("member", decodeURIComponent(member));
    return cardSearchUrl(area === "wishlist" ? "publicWishlist" : params.has("member") ? "memberInventory" : "publicInventory", query, params);
  }
  return cardSearchUrl(url.searchParams.has("leagueId") ? "leagueInventory" : "inventory", query, params);
}

// Binding the response to the full URL hides previous owners, filters and
// queries during the debounce as well as during an in-flight request.
export function useCardSearch<T>(url: string | null, attempt = 0) {
  const [reply, setReply] = useState<{ url: string; attempt: number; data?: T; error?: string }>();
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const response = await fetch(url, { signal: controller.signal, cache: "no-store" });
        if (!response.ok) throw Error("Card search unavailable. Try again.");
        const data: T = await response.json();
        if (!controller.signal.aborted) setReply({ url, attempt, data });
      } catch {
        if (!controller.signal.aborted) setReply({ url, attempt, error: "Card search unavailable. Try again." });
      }
    }, 200);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [url, attempt]);
  const current = reply?.url === url && reply?.attempt === attempt ? reply : undefined;
  return { data: current?.data, loading: Boolean(url && !current), error: current?.error ?? "" };
}

export type CardNameOption<T> = { key: string; label: string; description?: string; item: T };
type InputProps<T> = Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onSelect" | "onChange"> & {
  value: string; onValue: (value: string) => void; options: CardNameOption<T>[];
  onPick: (item: T, via: "keyboard" | "pointer") => void;
  ref?: Ref<HTMLInputElement>;
};

export function CardNameSearch<T>({ value, onValue, options, onPick, ...props }: InputProps<T>) {
  const listId = useId();
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const active = Math.min(index, options.length - 1);
  const expanded = open && options.length > 0;
  function pick(item: T, via: "keyboard" | "pointer") { setOpen(false); onPick(item, via); }
  return <span className="relative block min-w-0">
    <input {...props} value={value} autoComplete="off" role="combobox" aria-autocomplete="list"
      aria-expanded={expanded} aria-controls={expanded ? listId : undefined}
      aria-activedescendant={expanded ? listId + "-" + active : undefined}
      onFocus={e => { setOpen(true); props.onFocus?.(e); }} onBlur={e => { setOpen(false); props.onBlur?.(e); }}
      onChange={event => { onValue(event.target.value); setIndex(0); setOpen(true); }}
      onKeyDown={event => {
        if (event.nativeEvent.isComposing) return;
        if ((event.key === "ArrowDown" || event.key === "ArrowUp") && options.length) {
          event.preventDefault(); setOpen(true);
          const next = (active + (event.key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
          setIndex(next); document.getElementById(listId + "-" + next)?.scrollIntoView({ block: "nearest" });
        } else if (event.key === "Enter" && expanded) {
          event.preventDefault(); pick(options[active].item, "keyboard");
        } else if (event.key === "Escape" && open) {
          event.preventDefault(); event.stopPropagation(); setOpen(false);
        }
      }} />
    {expanded && <span id={listId} role="listbox" className="absolute inset-x-0 top-full z-40 mt-1 block max-h-64 overflow-auto rounded border border-[var(--app-border)] bg-[var(--app-surface)] p-1 shadow-lg">
      {options.map((option, i) => <button key={option.key} id={listId + "-" + i} type="button" role="option"
        aria-selected={i === active} tabIndex={-1} className={"block w-full rounded px-2 py-1 text-left " + (i === active ? "bg-[var(--app-surface-3)]" : "")}
        onMouseDown={event => event.preventDefault()} onClick={() => pick(option.item, "pointer")}>
        <span className="block">{option.label}</span>
        {option.description && <small className="block">{option.description}</small>}
      </button>)}
    </span>}
  </span>;
}
