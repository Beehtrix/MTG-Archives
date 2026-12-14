"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { FoilStatus } from "@prisma/client";
import { CardNameSearch, cardSearchUrl, useCardSearch } from "./CardNameSearch";
import { PrintingPicker } from "./PrintingPicker";
import { StorageDestinationPicker } from "./StorageDestinationPicker";
import { ActionRequirements, type ActionRequirement } from "./ActionRequirements";
import { captureUuid } from "@/lib/acquisition-browser-queue";
import type { StorageLocation } from "@/lib/storage-sections";
import type { QuickAddName, QuickAddPrinting } from "@/lib/quick-add-catalog";
import {
  quickAddFinishMissing, quickAddLanguage, readQuickAddLocation, finishLabel,
  type QuickAddEntry,
} from "@/lib/quick-add-client";
import {
  cn, filterButtonClass, filterFieldClass, filterInputClass, filterSelectClass,
} from "./filterStyles";

const subscribeHydration = () => () => {};
const conditions = ["NM", "LP", "MP", "HP", "DMG"];

export function QuickAddCards(props: { userId: string; locations: StorageLocation[] }) {
  const hydrated = useSyncExternalStore(subscribeHydration, () => true, () => false);
  if (!hydrated) return <p role="status">Loading quick add…</p>;
  return <QuickAddForm {...props} />;
}

function QuickAddForm({ userId, locations }: { userId: string; locations: StorageLocation[] }) {
  const locationKey = `quick-add-location:${userId}`;
  const recentKey = `quick-add-recent:${userId}`;
  const [destination, setDestination] = useState(() => readQuickAddLocation(
    (() => { try { return localStorage.getItem(locationKey); } catch { return null; } })(), locations));
  const [finish, setFinish] = useState<FoilStatus>(FoilStatus.NONFOIL);
  const [condition, setCondition] = useState("NM");
  const [language, setLanguage] = useState("");
  const [quantity, setQuantity] = useState(1);
  const [query, setQuery] = useState("");
  const [chosenName, setChosenName] = useState<string | null>(null);
  const [blocked, setBlocked] = useState<{ printing: QuickAddPrinting; available: FoilStatus[] } | null>(null);
  const [recent, setRecent] = useState<QuickAddEntry[]>(() => {
    try { return JSON.parse(sessionStorage.getItem(recentKey) ?? "[]") as QuickAddEntry[]; } catch { return []; }
  });
  const [scryfallAttempt, setScryfallAttempt] = useState(0);
  const [scryfallStatus, setScryfallStatus] = useState("");
  const nameRef = useRef<HTMLInputElement>(null);
  const printingsRef = useRef<HTMLDivElement>(null);
  const locationRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    try { localStorage.setItem(locationKey, JSON.stringify(destination)); } catch { /* storage may be unavailable */ }
  }, [destination, locationKey]);
  useEffect(() => {
    try { sessionStorage.setItem(recentKey, JSON.stringify(recent.slice(0, 50))); } catch { /* storage may be unavailable */ }
  }, [recent, recentKey]);

  const location = locations.find(l => l.id === destination.locationId);
  const names = useCardSearch<{ names: QuickAddName[] }>(
    !chosenName && query.trim().length >= 2 ? cardSearchUrl("catalogNames", query) : null, scryfallAttempt);
  const printings = useCardSearch<{ printings: QuickAddPrinting[] }>(
    chosenName ? "/api/cards/printings?name=" + encodeURIComponent(chosenName) : null);
  const nameOptions = (names.data?.names ?? []).map(entry => ({
    key: entry.name, item: entry.name, label: entry.name,
    description: entry.printings === 1 ? "1 printing" : `${entry.printings} printings`,
  }));
  const printingList = printings.data?.printings ?? [];

  // Put the keyboard on the first printing as soon as the list arrives.
  useEffect(() => {
    if (chosenName && printingList.length) printingsRef.current?.querySelector<HTMLButtonElement>("button[aria-pressed]")?.focus();
  }, [chosenName, printingList.length]);

  const patch = useCallback((requestId: string, changes: Partial<QuickAddEntry>) =>
    setRecent(list => list.map(entry => entry.requestId === requestId ? { ...entry, ...changes } : entry)), []);

  const save = useCallback(async (entry: QuickAddEntry) => {
    patch(entry.requestId, { status: "saving", error: undefined });
    try {
      const response = await fetch("/api/inventory/quick-add", {
        method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store",
        body: JSON.stringify({
          requestId: entry.requestId, cardId: entry.cardId, locationId: entry.locationId,
          locationSection: entry.section || undefined, quantity: entry.quantity,
          foilStatus: entry.finish, condition: entry.condition, language: entry.language,
        }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw Error(result.error || "The card could not be added. Try again.");
      patch(entry.requestId, { status: "added", stackQuantity: result.afterQuantity ?? undefined });
    } catch (cause) {
      patch(entry.requestId, { status: "failed", error: cause instanceof Error ? cause.message : "The card could not be added. Try again." });
    }
  }, [patch]);

  const undo = useCallback(async (entry: QuickAddEntry) => {
    patch(entry.requestId, { status: "undoing", error: undefined });
    try {
      const response = await fetch("/api/inventory/quick-add/undo", {
        method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store",
        body: JSON.stringify({ requestId: entry.requestId }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw Error(result.error || "Undo failed. Try again.");
      patch(entry.requestId, { status: "undone" });
    } catch (cause) {
      patch(entry.requestId, { status: "added", error: cause instanceof Error ? cause.message : "Undo failed. Try again." });
    }
  }, [patch]);

  function startNext() {
    setQuery(""); setChosenName(null); setBlocked(null); setQuantity(1); setScryfallStatus("");
    window.setTimeout(() => nameRef.current?.focus(), 0);
  }

  function add(printing: QuickAddPrinting, finishOverride?: FoilStatus) {
    if (!location) { locationRef.current?.querySelector<HTMLElement>("input, button")?.focus(); return; }
    const useFinish = finishOverride ?? finish;
    const available = quickAddFinishMissing(printing.finishes, useFinish);
    if (available) { setBlocked({ printing, available }); return; }
    const entry: QuickAddEntry = {
      requestId: captureUuid(), cardId: printing.cardId, name: printing.name,
      setCode: printing.setCode, collectorNumber: printing.collectorNumber, imageUri: printing.imageUri,
      locationId: location.id, locationName: location.name, section: destination.section,
      quantity, finish: useFinish, condition, language: quickAddLanguage(language, printing.lang),
      status: "saving",
    };
    setRecent(list => [entry, ...list].slice(0, 50));
    void save(entry);
    startNext();
  }

  function again(entry: QuickAddEntry) {
    const copy: QuickAddEntry = { ...entry, requestId: captureUuid(), quantity: 1, status: "saving", error: undefined, stackQuantity: undefined };
    setRecent(list => [copy, ...list].slice(0, 50));
    void save(copy);
  }

  // Ctrl/Cmd+Z undoes the latest saved addition unless the user is editing text.
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key.toLowerCase() !== "z" || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target && (target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement && target.value))) return;
      const latest = recent.find(entry => entry.status === "added");
      if (!latest) return;
      event.preventDefault();
      void undo(latest);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [recent, undo]);

  async function searchScryfall() {
    setScryfallStatus("Searching Scryfall…");
    try {
      const params = new URLSearchParams({ searchScope: "catalog", q: query.trim(), scryfall: "1", limit: "60" });
      const response = await fetch("/api/cards/search?" + params, { cache: "no-store" });
      if (!response.ok) throw Error();
      setScryfallStatus("");
      setScryfallAttempt(value => value + 1);
    } catch {
      setScryfallStatus("Scryfall search is unavailable. Check the spelling or try again later.");
    }
  }

  const requirements: ActionRequirement[] = [{
    key: "location", state: location ? "done" : "blocked",
    label: location ? `Adding to ${location.name}${destination.section ? `, section ${destination.section}` : ""}` : "Choose a location",
    detail: location ? undefined : locations.length ? "Every card you pick is saved there." : "You have no storage locations yet.",
    summary: location ? undefined : "Choose a location to add cards.",
    fix: location ? undefined : locations.length
      ? { label: "Choose location", onClick: () => locationRef.current?.querySelector<HTMLElement>("input, button")?.focus() }
      : { label: "Create a location", href: "/locations" },
  }];
  const savedCopies = recent.filter(entry => entry.status === "added").reduce((sum, entry) => sum + entry.quantity, 0);

  return <div className="space-y-4">
    <div ref={locationRef} className="space-y-2">
      <StorageDestinationPicker locations={locations} locationId={destination.locationId}
        onLocationChange={locationId => setDestination({ locationId, section: "" })}
        section={destination.section} onSectionChange={section => setDestination(current => ({ ...current, section }))}
        incomingQuantity={quantity} locationField="quickAddLocationId" sectionField="quickAddSection" />
    </div>
    <ActionRequirements label="Ready to add cards" action="add cards" items={requirements} hideDone />

    <fieldset className="grid grid-cols-2 gap-2 sm:grid-cols-4">
      <legend className="sr-only">Card details used for each pick</legend>
      <label className={filterFieldClass}>Finish
        <select value={finish} onChange={event => { setFinish(event.target.value as FoilStatus); setBlocked(null); }} className={cn(filterSelectClass, "mt-1 w-full")}>
          <option value={FoilStatus.NONFOIL}>Nonfoil</option>
          <option value={FoilStatus.FOIL}>Foil</option>
          <option value={FoilStatus.ETCHED}>Etched</option>
        </select>
      </label>
      <label className={filterFieldClass}>Condition
        <select value={condition} onChange={event => setCondition(event.target.value)} className={cn(filterSelectClass, "mt-1 w-full")}>
          {conditions.map(value => <option key={value} value={value}>{value}</option>)}
        </select>
      </label>
      <label className={filterFieldClass}>Language
        <input value={language} placeholder="English" maxLength={10} onChange={event => setLanguage(event.target.value.toUpperCase())}
          aria-describedby="quick-add-language-hint" className={cn(filterInputClass, "mt-1 w-full")} />
      </label>
      <label className={filterFieldClass}>Copies per pick
        <input type="number" min={1} max={999} value={quantity}
          onChange={event => setQuantity(Math.max(1, Math.min(999, Math.trunc(Number(event.target.value)) || 1)))}
          className={cn(filterInputClass, "mt-1 w-full")} />
      </label>
      <p id="quick-add-language-hint" className="col-span-2 text-xs text-[var(--app-muted)] sm:col-span-4">
        Leave language blank for English, or the printing&apos;s own language when it isn&apos;t English. Copies per pick goes back to 1 after each add.
      </p>
    </fieldset>

    <div className="space-y-2">
      {!chosenName ? <label className={cn(filterFieldClass, "block")}>Card name
        <CardNameSearch ref={nameRef} aria-label="Card name" value={query} options={nameOptions} autoFocus={Boolean(location)}
          onValue={value => { setQuery(value); setScryfallStatus(""); }}
          onPick={name => { setChosenName(name); setBlocked(null); }}
          placeholder="Start typing a card name" className={cn(filterInputClass, "mt-1 w-full")} />
      </label> : <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">Pick the printing of {chosenName}</h2>
        <button type="button" className={filterButtonClass} onClick={startNext}>Change card name</button>
      </div>}
      <p aria-live="polite" className="text-sm text-[var(--app-muted)]">
        {!chosenName && names.loading ? "Searching names…" : ""}
        {!chosenName && names.error}
        {chosenName && printings.loading ? "Loading printings…" : ""}
        {chosenName && printings.error}
        {chosenName && printings.data && !printingList.length ? "No paper printings found for this name." : ""}
        {chosenName && printingList.length ? `${printingList.length} printings. Arrow keys move, Enter adds, Escape goes back.` : ""}
      </p>
      {!chosenName && names.data && query.trim().length >= 2 && !nameOptions.length && <div className="flex flex-wrap items-center gap-2 text-sm">
        <span>No cards in the local catalog match “{query.trim()}”.</span>
        <button type="button" className={filterButtonClass} onClick={() => void searchScryfall()}>Search Scryfall</button>
        {scryfallStatus && <span role="status">{scryfallStatus}</span>}
      </div>}
      {blocked && <div className="rounded border border-amber-500/60 p-3">
        <ActionRequirements label="Before adding this printing" action="add this printing" items={[{
          key: "finish", state: "blocked",
          label: `${blocked.printing.setCode.toUpperCase()} #${blocked.printing.collectorNumber} has no ${finishLabel(finish).toLowerCase()} version`,
          summary: `Choose a finish this printing comes in to add it.`,
          detail: `It comes in ${blocked.available.map(value => finishLabel(value).toLowerCase()).join(" and ")}.`,
          fix: { label: `Add as ${finishLabel(blocked.available[0]).toLowerCase()}`, onClick: () => { setFinish(blocked.available[0]); add(blocked.printing, blocked.available[0]); } },
        }]} />
      </div>}
      {chosenName && <div ref={printingsRef} onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); startNext(); } }}>
        <PrintingPicker label={`Printings of ${chosenName}`} options={printingList.map(printing => ({
          key: printing.cardId, cardId: printing.cardId, item: printing, name: printing.name,
          setCode: printing.setCode, number: printing.collectorNumber,
          language: printing.lang && printing.lang !== "en" ? printing.lang : null,
          image: printing.imageUri,
          details: [printing.setName, printing.rarity, printing.releasedAt?.slice(0, 4),
            printing.finishes.map(value => value.toLowerCase()).join("/")].filter(Boolean).join(" · "),
        }))} onChoose={printing => add(printing)} />
      </div>}
    </div>

    <section aria-labelledby="quick-add-recent" className="space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="quick-add-recent" className="text-lg font-semibold">Added this session</h2>
        <p className="text-sm text-[var(--app-muted)]">{savedCopies} {savedCopies === 1 ? "copy" : "copies"} saved<span className="hidden sm:inline"> · Ctrl+Z undoes the latest</span></p>
      </div>
      {!recent.length && <p className="text-sm text-[var(--app-muted)]">Cards you add appear here with Undo.</p>}
      <ul className="space-y-1">
        {recent.map(entry => <li key={entry.requestId} data-status={entry.status}
          className="flex min-w-0 flex-wrap items-center gap-2 rounded border border-[var(--app-border)] p-2 text-sm">
          {entry.imageUri && <img src={entry.imageUri} alt="" width={32} height={45} loading="lazy" className="h-[45px] w-8 shrink-0 rounded object-cover" />}
          <span className="min-w-0 flex-1 basis-48 break-words">
            <strong className={entry.status === "undone" ? "line-through" : ""}>{entry.quantity > 1 ? `${entry.quantity} × ` : ""}{entry.name}</strong>
            <span className="block text-xs text-[var(--app-muted)]">
              {entry.setCode.toUpperCase()} #{entry.collectorNumber} · {finishLabel(entry.finish)} · {entry.condition} · {entry.language} · {entry.locationName}{entry.section ? `, ${entry.section}` : ""}
            </span>
            <span role="status" className={"block text-xs " + (entry.error ? "text-amber-500" : "")}>
              {entry.status === "saving" ? "Saving…" : entry.status === "undoing" ? "Undoing…" : entry.status === "undone" ? "Undone." :
                entry.status === "failed" ? `Not saved: ${entry.error}` :
                  `Added${entry.stackQuantity ? ` · ${entry.stackQuantity} in this stack now` : ""}.${entry.error ? ` ${entry.error}` : ""}`}
            </span>
          </span>
          {entry.status === "failed" && <button type="button" className={filterButtonClass} onClick={() => void save(entry)}>Retry</button>}
          {entry.status === "added" && <>
            <button type="button" className={filterButtonClass} onClick={() => void undo(entry)} aria-label={`Undo adding ${entry.name}`}>Undo</button>
            <button type="button" className={filterButtonClass} onClick={() => again(entry)} aria-label={`Add another ${entry.name}`}>+1</button>
          </>}
        </li>)}
      </ul>
    </section>
  </div>;
}
