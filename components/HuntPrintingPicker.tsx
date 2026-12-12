"use client";
import { useEffect, useRef, useState } from "react";
import { PrintingPicker } from "./PrintingPicker";
import { replacementRequestId } from "@/lib/hunt-replacements";
import type { CardHuntInput, buildCardHunt } from "@/lib/card-hunt-service";
import { filterButtonClass, filterInputClass } from "./filterStyles";
type Option = NonNullable<
  Awaited<ReturnType<typeof buildCardHunt>>["lines"][number]["printingOptions"]
>[number];
export function HuntPrintingPicker({
  input,
  requestId,
  name,
  current,
  onChoose,
  onClose,
}: {
  input: CardHuntInput;
  requestId: string;
  name: string;
  current?: { id?: string; cardId?: string | null; finish?: string };
  onChoose: (option: Option | null, returnTo?: "SOURCE" | "UNASSIGNED") => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null),
    [options, setOptions] = useState<Option[]>([]),
    [query, setQuery] = useState(""),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true);
  const previousSwap = input.adjustments?.replacements?.find(choice =>
    choice.outgoingId === current?.id && (choice.requestId === requestId ||
      replacementRequestId(choice.requestId, choice.outgoingId) === requestId));
  const [returnTo, setReturnTo] = useState<"SOURCE" | "UNASSIGNED">(previousSwap?.returnTo ?? "SOURCE");
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    const controller = new AbortController();
    void fetch("/api/card-hunt", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...input, printingRequestId: requestId }),
      signal: controller.signal,
    })
      .then(async (response) => {
        const result = await response.json();
        if (!response.ok)
          throw Error(result.error || "Could not read available printings.");
        if (!controller.signal.aborted) {
          setOptions(
            result.lines.find(
              (row: { request: { id: string } }) =>
                row.request.id === requestId,
            )?.printingOptions ?? [],
          );
          setLoading(false);
        }
      })
      .catch((cause) => {
        if (!controller.signal.aborted) {
          setError(
            cause instanceof Error
              ? cause.message
              : "Could not read printings.",
          );
          setLoading(false);
        }
      });
    return () => {
      controller.abort();
      node.close();
    };
  }, [input, requestId]);
  return (
    <dialog
      ref={dialog}
      aria-label={`Owned printings of ${name}`}
      onCancel={onClose}
      className="m-auto max-h-[90dvh] w-[min(50rem,94vw)] overflow-auto rounded border border-[var(--app-border)] bg-[var(--app-surface)] p-4 text-[var(--app-text)] backdrop:bg-black/70"
    >
      <div className="flex flex-wrap justify-between gap-2">
        <h2 className="text-lg font-semibold">
          Select another printing: {name}
        </h2>
        <button type="button" className={filterButtonClass} onClick={onClose}>
          Close
        </button>
      </div>
      <p className="my-3 text-sm text-[var(--app-muted)]">
        Your available storage only. Quantities are shared across this hunt.
        Pulled copies stay fixed; the remaining request uses your choice.
      </p>
      <label className="block text-sm">
        Find a set or finish
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className={`${filterInputClass} my-2 w-full`}
        />
      </label>
      {loading && <p role="status">Checking owned printings…</p>}
      {error && <p role="alert">{error}</p>}
      {!current && <button
        type="button"
        className={filterButtonClass}
        onClick={() => onChoose(null)}
      >
        Use hunt preferences instead
      </button>}
      {current?.finish && <label className="my-3 flex items-center gap-2">
        Return old copy to
        <select className={filterInputClass} value={returnTo}
          onChange={event => setReturnTo(event.target.value === "SOURCE" ? "SOURCE" : "UNASSIGNED")}>
          <option value="SOURCE">Replacement’s box and section</option>
          <option value="UNASSIGNED">Unassigned inventory</option>
        </select>
      </label>}
      <PrintingPicker label="Hunt printings" onChoose={option => onChoose(option, returnTo)}
        options={options.filter(option => !current || option.cardId !== current.cardId || option.finish !== (current.finish ?? "NONFOIL"))
          .filter(option => [option.setCode, option.collectorNumber, option.finish].join(" ").toLowerCase().includes(query.toLowerCase()))
          .map(option => ({
            key: JSON.stringify([option.cardId, option.finish]), cardId: option.cardId,
            item: option, name, setCode: option.setCode, number: option.collectorNumber,
            image: option.card?.imageUri, finish: option.finish,
            counts: { owned: option.owned, available: option.available },
          }))} />
      {!loading && !options.length && (
        <p>No available owned printings in the current location scope.</p>
      )}
    </dialog>
  );
}
