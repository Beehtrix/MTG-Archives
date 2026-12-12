"use client";

import { useState, useTransition } from "react";
import Papa from "papaparse";
import {
  applyWishlistChange,
  getMatchingWishes,
  restoreRemovedWishes,
} from "@/app/wishlist/bulk-actions";
import type {
  WishlistChange,
  WishlistSelectionRow,
} from "@/lib/wishlist-selection";
import { filterButtonClass, filterInputClass } from "./filterStyles";
import { SubmitButton } from "./feedback/SubmitButton";

export function WishlistBulkActions({
  selection,
  setSelection,
  totalRows,
  query,
  lastRemoval,
}: {
  selection: Map<string, WishlistSelectionRow>;
  setSelection: (next: Map<string, WishlistSelectionRow>) => void;
  totalRows: number;
  query: Record<string, string | undefined>;
  lastRemoval?: { token: string; count: number };
}) {
  const [priority, setPriority] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [message, setMessage] = useState("");
  const [pending, start] = useTransition();
  const rows = Array.from(selection.values());
  const wishes = rows.flatMap((row) => row.wishes);

  function run(operation: () => Promise<void>) {
    setMessage("");
    start(async () => {
      try {
        await operation();
      } catch {
        setMessage(
          "The request could not be confirmed. Refresh to check the current wishes.",
        );
      }
    });
  }
  function change(input: WishlistChange) {
    run(async () => {
      const result = await applyWishlistChange(wishes, input);
      if (result.error) {
        setMessage(result.error);
        return;
      }
      setSelection(new Map());
      setMessage(
        `${input.action === "remove" ? "Removed" : "Updated"} ${wishes.length} manual wishes.`,
      );
    });
  }
  function exportCsv() {
    const csv = Papa.unparse(
      {
        fields: [
          "Card",
          "Set",
          "Collector number",
          "Manual quantity",
          "Deck need",
          "Ready",
          "Missing",
        ],
        data: rows.map((row) => [
          row.name,
          row.set,
          row.collector,
          row.manual,
          row.decks,
          row.ready,
          row.missing,
        ]),
      },
      { escapeFormulae: true },
    );
    const url = URL.createObjectURL(
      new Blob([csv], { type: "text/csv;charset=utf-8" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = "wishlist-selection.csv";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  if (!rows.length && !lastRemoval && !message && !pending) return null;
  return (
    <fieldset
      disabled={pending}
      aria-label="Wishlist bulk actions"
      className="min-w-0 space-y-3 rounded border border-sky-800 p-3 text-sm"
    >
      {rows.length > 0 && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <strong>{rows.length} selected</strong>
            {rows.length < totalRows && (
              <button
                className={filterButtonClass}
                onClick={() =>
                  run(async () => {
                    const matches = await getMatchingWishes(query);
                    setSelection(new Map(matches.map((row) => [row.key, row])));
                  })
                }
              >
                Select all {totalRows} matching rows
              </button>
            )}
            <button
              className={filterButtonClass}
              onClick={() => setSelection(new Map())}
            >
              Clear selection
            </button>
            <button className={filterButtonClass} onClick={exportCsv}>
              Export CSV
            </button>
          </div>
          {wishes.length > 0 && (
            <>
              <p>
                {wishes.length} manual wishes can be edited. Deck needs come
                from their decklists.
              </p>
              <div className="flex flex-wrap items-end gap-2">
                <label>
                  Priority
                  <input
                    className={filterInputClass}
                    value={priority}
                    onChange={(e) => setPriority(e.target.value)}
                  />
                </label>
                <button
                  className={filterButtonClass}
                  onClick={() => change({ action: "priority", priority })}
                >
                  {priority.trim() ? "Set priority" : "Clear priority"}
                </button>
              </div>
              <div className="flex flex-wrap items-end gap-2">
                <label>
                  Quantity per wish
                  <input
                    type="number"
                    min={1}
                    max={999}
                    className={filterInputClass}
                    value={quantity}
                    onChange={(e) => setQuantity(e.target.value)}
                  />
                </label>
                <button
                  className={filterButtonClass}
                  disabled={
                    !Number.isInteger(Number(quantity)) ||
                    +quantity < 1 ||
                    +quantity > 999
                  }
                  onClick={() =>
                    change({ action: "quantity", quantity: Number(quantity) })
                  }
                >
                  Set quantity
                </button>
                <SubmitButton
                  type="button"
                  className={filterButtonClass}
                  pendingLabel="Removing…"
                  confirmMessage={`Remove ${wishes.length} manual wishes? You can undo the most recent removal.`}
                  onClick={() => change({ action: "remove" })}
                >
                  Remove manual wishes
                </SubmitButton>
              </div>
            </>
          )}
        </>
      )}
      {lastRemoval && (
        <button
          className={filterButtonClass}
          onClick={() =>
            run(async () => {
              const result = await restoreRemovedWishes(lastRemoval.token);
              setMessage(
                result.error || `Restored ${lastRemoval.count} manual wishes.`,
              );
            })
          }
        >
          Undo removal of {lastRemoval.count} manual wishes
        </button>
      )}
      <p role="status">{pending ? "Working…" : message}</p>
    </fieldset>
  );
}
