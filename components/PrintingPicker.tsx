"use client";

import { useEffect, useId, useState, type KeyboardEvent, type ReactNode } from "react";
import { filterSelectClass } from "./filterStyles";

type Quantities = { owned: number; available: number };
type StockScope = { scope: "personal" | "season" | "pool"; leagueId?: string };

export type PrintingChoice<T> = {
  key: string;
  cardId: string;
  item: T;
  name: string;
  setCode: string;
  number: string;
  language?: string | null;
  finish?: string;
  image?: string | null;
  details?: ReactNode;
  counts?: Quantities;
};

function Thumbnail({ src, name }: { src: string; name: string }) {
  const [failed, setFailed] = useState("");
  if (failed === src) return <span className="text-xs">Printing image could not load.</span>;
  return <img src={src} alt={name} width={63} height={88} loading="lazy"
    className="h-[88px] w-[63px] shrink-0 object-contain" onError={() => setFailed(src)} />;
}

function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (!(event.target instanceof HTMLButtonElement)) return;
  const keys = ["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft", "Home", "End"];
  if (!keys.includes(event.key)) return;
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button"));
  const index = buttons.indexOf(event.target);
  if (index < 0) return;
  event.preventDefault();
  const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
    : (index + (keys.indexOf(event.key) < 2 ? 1 : -1) + buttons.length) % buttons.length;
  buttons[next].focus();
}

export function PrintingPicker<T>({
  label, options, selectedKey, onChoose, stock, filterSets = true, radioName,
}: {
  label: string;
  options: PrintingChoice<T>[];
  selectedKey?: string | null;
  onChoose: (item: T) => void;
  stock?: StockScope;
  filterSets?: boolean;
  radioName?: string;
}) {
  const [set, setSet] = useState("");
  const filterId = useId();
  const sets = [...new Set(options.map(option => option.setCode))].sort();
  const selectedSet = sets.includes(set) ? set : "";
  const visible = selectedSet ? options.filter(option => option.setCode === selectedSet) : options;
  const ids = [...new Set(options.filter(option => !option.counts).map(option => option.cardId))];
  const request = stock && ids.length ? JSON.stringify({ ...stock, ids }) : null;
  const [reply, setReply] = useState<{ request: string; counts?: Record<string, Quantities> }>();
  useEffect(() => {
    if (!request) return;
    const controller = new AbortController();
    async function load(body: string) {
      try {
        const response = await fetch("/api/cards/printing-stock", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body, signal: controller.signal, cache: "no-store",
        });
        if (!response.ok) throw Error();
        const counts: Record<string, Quantities> = await response.json();
        if (!controller.signal.aborted) setReply({ request: body, counts });
      } catch {
        if (!controller.signal.aborted) setReply({ request: body });
      }
    }
    void load(request);
    return () => controller.abort();
  }, [request]);
  const current = reply?.request === request ? reply : undefined;
  if (!options.length) return null;
  return <div className="min-w-0 space-y-2">
    {filterSets && sets.length > 1 && <label htmlFor={filterId} className="block text-xs">
      Filter by set
      <select id={filterId} value={selectedSet} className={filterSelectClass}
        onChange={event => setSet(event.target.value)}>
        <option value="">All sets</option>
        {sets.map(code => <option key={code} value={code}>{code.toUpperCase()}</option>)}
      </select>
    </label>}
    {request && !current && <p role="status" className="text-xs">Checking stock…</p>}
    {current && !current.counts && <p role="status" className="text-xs">Stock counts unavailable.</p>}
    <div role="group" aria-label={label} onKeyDown={moveFocus}
      className="grid max-h-96 gap-2 overflow-y-auto sm:grid-cols-2">
      {visible.map(option => {
        const counts = option.counts ?? (current?.counts ? current.counts[option.cardId] ?? { owned: 0, available: 0 } : undefined);
        const content = <>
          {option.image && <Thumbnail src={option.image} name={option.name} />}
          <span className="min-w-0 break-words">
            <strong className="block">{option.name}</strong>
            <span className="block">{[option.setCode.toUpperCase() + " #" + option.number, option.language?.toUpperCase(), option.finish].filter(Boolean).join(" · ")}</span>
            {option.details && <span className="block text-xs">{option.details}</span>}
            {counts && <span className="block text-xs">{stock?.scope === "pool" ? "League pool" : stock?.scope === "season" ? "Your season stock" : stock ? "Your stock" : "Hunt storage"} · {counts.owned} owned · {counts.available} available</span>}
          </span>
        </>;
        const rowClass = "flex min-w-0 items-center gap-2 rounded border p-2 text-left text-sm " +
          (selectedKey === option.key ? "border-cyan-400" : "border-[var(--app-border)]");
        if (radioName) return <label key={option.key} className={rowClass}>
          <input type="radio" name={radioName} checked={selectedKey === option.key}
            aria-label={option.name + " · " + option.setCode.toUpperCase() + " #" + option.number + " (" + (option.language ?? "unknown") + ")"}
            onChange={() => onChoose(option.item)} onKeyDown={event => {
              if (event.key === "Enter") { event.preventDefault(); onChoose(option.item); }
            }} />
          {content}
        </label>;
        return <button type="button" key={option.key} aria-pressed={selectedKey === option.key}
          className={rowClass} onClick={() => onChoose(option.item)}>{content}</button>;
      })}
    </div>
  </div>;
}
