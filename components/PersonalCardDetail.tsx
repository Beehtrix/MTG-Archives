"use client";

import { useEffect, useState } from "react";
import type { DetailTarget, PersonalCardDetail as Detail } from "@/lib/card-detail";
import { deckSectionLabel } from "@/lib/decks";
import { CardDetailDrawer } from "./CardDetailDrawer";
import { filterButtonClass } from "./filterStyles";

type Props = {
  target: Omit<DetailTarget, "finish"> & { finish?: DetailTarget["finish"] | "ANY" };
  catalogPrintings?: string[];
};

export function PersonalCardDetail({ target, catalogPrintings }: Props) {
  const params = new URLSearchParams({ name: target.name });
  if (target.cardId) params.set("cardId", target.cardId);
  if (target.scryfallId) params.set("scryfallId", target.scryfallId);
  if (target.oracleId) params.set("oracleId", target.oracleId);
  if (target.finish && target.finish !== "ANY") params.set("finish", target.finish);
  const query = params.toString();
  const [result, setResult] = useState<{ query: string; data?: Detail }>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      const response = await fetch("/api/cards/detail?" + query, { signal: controller.signal, cache: "no-store" });
      if (!response.ok) throw Error();
      const data: Detail = await response.json();
      if (!controller.signal.aborted) setResult({ query, data });
    }
    void load().catch(() => { if (!controller.signal.aborted) setResult({ query }); });
    return () => controller.abort();
  }, [query, attempt]);
  if (result?.query !== query) return <p role="status">Loading card details…</p>;
  if (!result.data) return <p role="alert">Could not load card details. <button type="button" className="underline" onClick={() => { setResult(undefined); setAttempt(n => n + 1); }}>Retry</button></p>;
  const { printings, copies, manual, trade, collector, decks } = result.data;
  const total = copies.reduce((sum, row) => sum + row.quantity, 0);
  return <section className="app-panel space-y-3 p-3 text-sm" aria-label="Your collection">
    <h3 className="font-semibold">Your collection</h3>
    <div>
      <h4 className="font-medium">Printings and prices</h4>
      {catalogPrintings?.length ? <ul className="max-h-44 overflow-auto">{catalogPrintings.map((label, index) => <li key={index}>{label}</li>)}</ul>
        : printings.length ? <ul className="max-h-44 overflow-auto">
        {printings.map(row => <li key={row.id}>{row.setCode.toUpperCase()} #{row.collectorNumber} · {row.prices.join(" / ") || "Price unavailable"}</li>)}
      </ul> : <p>No catalog printing available.</p>}
    </div>
    <div>
      <h4 className="font-medium">{total.toLocaleString()} {total === 1 ? "copy" : "copies"} owned</h4>
      <ul>{copies.map(row => <li key={JSON.stringify([row.locationId, row.section])}>{row.quantity} × {row.location}{row.section && " / " + row.section}</li>)}</ul>
    </div>
    <div><h4 className="font-medium">Wishlist</h4>
      <p>{manual} manually requested · {trade} requested in trades · {collector} set completion {collector === 1 ? "wish" : "wishes"} for this card name</p>
    </div>
    <div><h4 className="font-medium">Your deck lists</h4>
      {decks.length ? <ul>{decks.map(row => <li key={row.id}>{row.quantity} × {row.name} · {deckSectionLabel(row.section)}</li>)}</ul> : <p>No matching entries.</p>}
    </div>
  </section>;
}

export function CardDetailButton({ target, catalogPrintings }: Props) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="text-left underline" onClick={() => setOpen(true)}>{target.name}</button>
    {open && <CardDetailDrawer label={target.name} onClose={() => setOpen(false)}>
      <header className="mb-4 flex items-start justify-between gap-3">
        <h2 className="text-xl font-semibold">{target.name}</h2>
        <button type="button" className={filterButtonClass} onClick={() => setOpen(false)}>Close</button>
      </header>
      <PersonalCardDetail target={target} catalogPrintings={catalogPrintings} />
    </CardDetailDrawer>}
  </>;
}
