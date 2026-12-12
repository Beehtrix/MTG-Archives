"use client";

import { CardNameSearch, cardSearchUrl, useCardSearch } from "../CardNameSearch";
import { useState } from "react";
import { PrintingPicker } from "../PrintingPicker";

type Printing = {
  id: string;
  name: string;
  setCode: string;
  collectorNumber: string;
  lang: string | null;
  imageUri?: string | null;
};
export const printingLabel = (card: Printing) =>
  `${card.name} · ${card.setCode.toUpperCase()} #${card.collectorNumber} · ${card.lang ?? "EN"}`;
export function SeasonPrintingPicker({
  leagueId,
  onPick,
  initialQuery = "",
  name = "cardId",
}: {
  leagueId: string;
  initialQuery?: string;
  name?: string;
  onPick?: (printing: Printing) => void;
}) {
  const [query, setQuery] = useState(initialQuery);
  const [focused, setFocused] = useState(false);
  const [selected, setSelected] = useState<Printing | null>(null);
  const { data: cards, error, loading } = useCardSearch<Printing[]>(focused && !selected && query.trim().length >= 2
    ? cardSearchUrl("season", query, new URLSearchParams({ leagueId })) : null);
  function select(card: Printing) {
    if (onPick) { onPick(card); setQuery(""); }
    else { setSelected(card); setQuery(printingLabel(card)); }
  }
  return (
    <div className="space-y-1">
      <label className="block">
        Find a printing
        <CardNameSearch aria-label="Find a printing" className="block w-full" value={query}
          placeholder="Card name | set | collector number" onPick={select}
          options={(cards ?? []).map(card => ({ key: card.id, item: card, label: printingLabel(card) }))}
          onValue={value => { setFocused(true); setSelected(null); setQuery(value); }}
          onFocus={() => setFocused(true)} />
      </label>
      {selected && <p>{printingLabel(selected)}</p>}
      <input type="hidden" name={name} value={selected?.id ?? ""} />
      {error && <p role="alert">{error}</p>}
      {loading && <p role="status">Searching printings…</p>}
      {cards?.length === 0 && <p role="status">No matching printings in the catalog.</p>}
      <PrintingPicker label="Season printings" selectedKey={selected?.id} stock={{ scope: "season", leagueId }}
        onChoose={select}
        options={(cards ?? []).map(card => ({
          key: card.id, cardId: card.id, item: card, name: card.name, setCode: card.setCode,
          number: card.collectorNumber, language: card.lang, image: card.imageUri,
        }))} />
    </div>
  );
}

type Entry = {
  cardId: string;
  quantity: number;
  finish: "NONFOIL" | "FOIL" | "ETCHED";
  label: string;
};
export function OpeningEntries({
  leagueId,
  initial,
}: {
  leagueId: string;
  initial: Entry[];
}) {
  const [rows, setRows] = useState(initial);
  return (
    <div className="space-y-2">
      <SeasonPrintingPicker
        leagueId={leagueId}
        onPick={(card) =>
          setRows([
            ...rows,
            {
              cardId: card.id,
              label: printingLabel(card),
              quantity: 1,
              finish: "NONFOIL",
            },
          ])
        }
      />
      {rows.map((row, index) => (
        <div key={index} className="flex flex-wrap items-center gap-2">
          <span>{row.label}</span>
          <label>
            Quantity{" "}
            <input
              type="number"
              min="1"
              max="999"
              className="w-20"
              required
              value={row.quantity}
              onChange={(e) =>
                setRows(
                  rows.map((r, i) =>
                    i === index
                      ? { ...r, quantity: Number(e.target.value) }
                      : r,
                  ),
                )
              }
            />
          </label>
          <label>
            Finish{" "}
            <select
              value={row.finish}
              onChange={(e) =>
                setRows(
                  rows.map((r, i) =>
                    i === index
                      ? { ...r, finish: e.target.value as Entry["finish"] }
                      : r,
                  ),
                )
              }
            >
              <option value="NONFOIL">Nonfoil</option>
              <option value="FOIL">Foil</option>
              <option value="ETCHED">Etched</option>
            </select>
          </label>
          <button
            type="button"
            onClick={() => setRows(rows.filter((_, i) => i !== index))}
          >
            Remove
          </button>
        </div>
      ))}
      <input
        type="hidden"
        name="entries"
        value={JSON.stringify(
          rows.map(({ cardId, finish, quantity }) => ({
            cardId,
            finish,
            quantity,
          })),
        )}
      />
    </div>
  );
}
