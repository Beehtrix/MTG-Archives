"use client";

import { CardNameSearch, cardSearchUrl, useCardSearch } from "./CardNameSearch";

import { useActionState, useEffect, useMemo, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import { SubmitButton } from "@/components/feedback/SubmitButton";
import { TradeValueSummary } from "@/components/TradeValueSummary";
import { TradeDeckPicker } from "@/components/TradeDeckPicker";
import type { TradeDeckReview } from "@/lib/trade-deck-view";
import { formatTradeMoney } from "@/lib/trade-value";
import {
  TRADE_PAIRING_ADD_EVENT,
  TRADE_PAIRING_MIME,
  parseTradePairingPayload,
  tradePairingSideMime,
  type TradePairingPayload,
  type TradePairingSide,
} from "@/lib/trade-pairing";
import {
  initialTradeProposalActionState,
  hasTradeContents,
  type TradeProposalActionState,
} from "@/lib/trade-proposal";
import {
  cn,
  filterButtonClass,
  filterFieldClass,
  filterInputClass,
  filterPrimaryButtonClass,
  filterTextareaClass,
} from "@/components/filterStyles";

export type TradeBuilderItem = {
  id: string;
  cardName: string;
  setCode: string;
  collectorNumber: string;
  condition: string;
  foilStatus: string;
  quantity: number;
  available: number;
  imageUri?: string;
  typeLine?: string;
  colorIdentity?: unknown;
  priceLabel?: string;
  priceAmount?: number | null;
  priceProvider?: string;
  locationName?: string;
};

export type TradeDraftLine = {
  item: TradeBuilderItem;
  quantity: number;
};

type TradeBuilderProps = {
  createTradeAction: (
    previousState: TradeProposalActionState,
    formData: FormData,
  ) => Promise<TradeProposalActionState>;
  proposerPlayerId?: string;
  proposerOwnerId: string;
  receiverPlayerId: string;
  counterTradeId?: string;
  proposerName: string;
  receiverName: string;
  initialOfferedItem?: TradeBuilderItem | null;
  initialRequestedItem?: TradeBuilderItem | null;
  initialOfferedLines?: TradeDraftLine[];
  initialRequestedLines?: TradeDraftLine[];
  initialOfferedDecks?: TradeDeckReview[];
  initialRequestedDecks?: TradeDeckReview[];
  initialOfferedReviewDeckId?: string;
  allowWholeDecks?: boolean;
  leagueSeason?: { leagueId: string; month: number; roundName: string };
};

function formatItemMeta(item: TradeBuilderItem) {
  return `${item.setCode.toUpperCase()} #${item.collectorNumber} / ${item.foilStatus.toLowerCase()} / ${item.condition}`;
}

function colorIdentityLabel(value: unknown) {
  if (Array.isArray(value)) return value.map(String).join("") || "C";
  if (typeof value === "string") return value.replace(/[^A-Za-z]/g, "") || "C";
  return "C";
}

function addTradeLine(
  setter: Dispatch<SetStateAction<TradeDraftLine[]>>,
  item: TradeBuilderItem,
  oneForOne = false,
) {
  setter(current => {
    if (oneForOne) return [{ item, quantity: 1 }];
    return current.some(line => line.item.id === item.id) ? current : [...current, { item, quantity: 1 }];
  });
}

function TradeSlot({
  title,
  emptyLabel,
  lines,
  side,
  onAdd,
  onRemove,
  onQuantityChange,
}: {
  title: string;
  emptyLabel: string;
  lines: TradeDraftLine[];
  side: TradePairingSide;
  onAdd: (item: TradeBuilderItem) => void;
  onRemove: (inventoryItemId: string) => void;
  onQuantityChange: (inventoryItemId: string, quantity: number) => void;
}) {
  const [dragOver, setDragOver] = useState(false);
  return (
    <div
      onDragOver={(event) => {
        if (
          Array.from(event.dataTransfer.types).includes(
            tradePairingSideMime(side),
          )
        ) {
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
          setDragOver(true);
        }
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setDragOver(false);
        }
      }}
      onDrop={(event) => {
        setDragOver(false);
        const incoming = parseTradePairingPayload(
          event.dataTransfer.getData(TRADE_PAIRING_MIME),
        );
        if (!incoming || incoming.side !== side) return;
        event.preventDefault();
        onAdd(incoming.item);
      }}
      className={cn(
        "rounded-lg border bg-zinc-950/60 p-2.5 transition-all",
        dragOver
          ? "border-sky-500 bg-sky-950/35 shadow-lg shadow-sky-950/50"
          : "border-zinc-800",
      )}
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-zinc-100">{title}</h3>
        <div className="flex items-center gap-2">
          {dragOver ? (
            <span className="text-xs font-medium text-sky-200">
              Drop to add
            </span>
          ) : (
            <span className="text-[10px] uppercase tracking-wide text-zinc-600">
              Drop cards here
            </span>
          )}
          <span className="text-xs text-zinc-500">
            {lines.length} {lines.length === 1 ? "line" : "lines"}
          </span>
        </div>
      </div>
      {lines.length ? (
        <div className="max-h-64 space-y-2 overflow-y-auto">
          {lines.map(({ item, quantity }) => (
            <div
              key={item.id}
              className="grid grid-cols-[3rem_1fr_auto] gap-2 rounded border border-zinc-800 bg-zinc-950/70 p-2"
            >
              {item.imageUri ? (
                <img
                  src={item.imageUri}
                  alt=""
                  className="h-16 w-12 rounded object-cover"
                />
              ) : (
                <div className="flex h-16 w-12 items-center justify-center rounded border border-zinc-800 text-[10px] text-zinc-500">
                  No image
                </div>
              )}
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold text-zinc-100">
                  {item.cardName}
                </p>
                <p className="truncate text-xs text-zinc-400">
                  {formatItemMeta(item)}
                </p>
                <p className="truncate text-xs text-zinc-500">
                  {[
                    item.priceLabel ? `${item.priceLabel} each` : "",
                    typeof item.priceAmount === "number"
                      ? `${formatTradeMoney(item.priceAmount * quantity)} line`
                      : "Price unavailable",
                    item.locationName,
                  ]
                    .filter(Boolean)
                    .join(" / ")}
                </p>
              </div>
              <div className="flex flex-col items-end justify-between gap-1">
                <button
                  type="button"
                  onClick={() => onRemove(item.id)}
                  className="text-xs text-zinc-500 hover:text-red-200"
                  aria-label={`Remove ${item.cardName}`}
                >
                  Remove
                </button>
                <label className="text-[10px] uppercase text-zinc-500">
                  Qty
                  <input
                    type="number"
                    min={1}
                    max={item.available}
                    value={quantity}
                    onChange={(event) =>
                      onQuantityChange(item.id, Number(event.target.value))
                    }
                    className="ml-1 w-14 rounded border border-zinc-700 bg-zinc-900 px-1 py-0.5 text-right text-xs text-zinc-100"
                  />
                </label>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="flex min-h-20 items-center justify-center rounded border border-dashed border-zinc-700 bg-zinc-950/50 px-3 text-center text-sm text-zinc-500">
          {emptyLabel}
        </div>
      )}
    </div>
  );
}

function TradeInventorySearch({
  title,
  subtitle,
  ownerId,
  counterTradeId,
  leagueSeason,
  state,
  setState,
  selectedIds,
  onSelect,
}: {
  title: string;
  subtitle: string;
  ownerId: string;
  counterTradeId?: string;
  leagueSeason?: TradeBuilderProps["leagueSeason"];
  state: string;
  setState: (query: string) => void;
  selectedIds: string[];
  onSelect: (item: TradeBuilderItem) => void;
}) {
  const params = new URLSearchParams({ ownerId });
  if (counterTradeId) params.set("counterTradeId", counterTradeId);
  if (leagueSeason) {
    params.set("leagueId", leagueSeason.leagueId);
    params.set("month", String(leagueSeason.month));
  }
  const { data, loading, error } = useCardSearch<{ items: TradeBuilderItem[] }>(ownerId && state.trim().length >= 2
    ? cardSearchUrl(leagueSeason ? "seasonTrade" : "trade", state, params) : null);
  const items = data?.items ?? [];
  return (
    <details className="group overflow-hidden rounded-lg border border-zinc-800 bg-zinc-950/40">
      <summary className="flex cursor-pointer list-none flex-wrap items-start justify-between gap-2 p-3 hover:bg-zinc-900/60">
        <div>
          <h3 className="font-semibold text-zinc-100">{title}</h3>
          <p className="text-xs text-zinc-400">{subtitle}</p>
        </div>
        <span className="text-xs text-zinc-500">
          {loading
            ? "Searching..."
            : state.trim().length < 2
              ? "Type 2+ characters"
              : `${items.length} results`}
        </span>
      </summary>
      <div className="border-t border-zinc-800 p-3">
        <label className={filterFieldClass}>
          Search cards
          <CardNameSearch aria-label="Search cards" value={state} onValue={setState} onPick={onSelect}
            options={items.filter(item => item.available > 0).map(item => ({
              key: item.id, item, label: item.cardName,
              description: [item.setCode.toUpperCase(), "#" + item.collectorNumber, item.foilStatus, item.condition, item.locationName].join(" · "),
            }))}
            className={cn(filterInputClass, "mt-1 w-full")}
            placeholder="Card, set, collector number"
          />
        </label>
        <div className="mt-3 max-h-64 space-y-1 overflow-y-auto pr-1">
          {error ? (
            <p className="rounded border border-red-900 bg-red-950/30 p-3 text-sm text-red-200">
              {error}
            </p>
          ) : items.length ? (
            items.map((item) => {
              const selected = selectedIds.includes(item.id);
              const unavailable = item.available < 1;
              return (
                <button
                  key={item.id}
                  type="button"
                  disabled={unavailable}
                  onClick={() => onSelect(item)}
                  className={cn(
                    "grid w-full grid-cols-[2.5rem_1fr_auto] items-center gap-2 rounded border p-2 text-left transition-colors",
                    selected
                      ? "border-sky-600 bg-sky-950/40"
                      : "border-zinc-800 bg-zinc-950 hover:bg-zinc-900",
                    unavailable && "cursor-not-allowed opacity-45",
                  )}
                >
                  {item.imageUri ? (
                    <img
                      src={item.imageUri}
                      alt=""
                      className="h-14 w-10 rounded object-cover"
                    />
                  ) : (
                    <div className="h-14 w-10 rounded border border-zinc-800" />
                  )}
                  <span className="min-w-0">
                    <span className="block truncate text-sm font-medium text-zinc-100">
                      {item.cardName}
                    </span>
                    <span className="block truncate text-xs text-zinc-500">
                      {[formatItemMeta(item), item.locationName]
                        .filter(Boolean)
                        .join(" / ")}
                    </span>
                    <span className="block truncate text-xs text-zinc-600">
                      {[item.typeLine, item.priceLabel]
                        .filter(Boolean)
                        .join(" / ")}
                    </span>
                  </span>
                  <span className="flex flex-col items-end gap-1">
                    <span className="rounded border border-zinc-700 px-2 py-1 text-xs text-zinc-300">
                      {selected ? "Added" : item.available}
                    </span>
                    <span className="rounded border border-zinc-800 px-2 py-1 text-xs text-zinc-500">
                      {colorIdentityLabel(item.colorIdentity)}
                    </span>
                  </span>
                </button>
              );
            })
          ) : (
            <p className="rounded border border-zinc-800 p-3 text-sm text-zinc-500">
              {state.trim().length < 2
                ? "Start typing to search tradeable cards."
                : "No matching available cards."}
            </p>
          )}
        </div>
      </div>
    </details>
  );
}

export function TradeBuilder({
  createTradeAction,
  proposerPlayerId,
  proposerOwnerId,
  receiverPlayerId,
  counterTradeId,
  proposerName,
  receiverName,
  initialOfferedItem,
  initialRequestedItem,
  initialOfferedLines,
  initialRequestedLines,
  initialOfferedDecks,
  initialRequestedDecks,
  initialOfferedReviewDeckId,
  allowWholeDecks = true,
  leagueSeason,
}: TradeBuilderProps) {
  const review = useRef<HTMLDialogElement>(null);
  const give = allowWholeDecks || leagueSeason ? "You give" : `${proposerName} gives`;
  const receive = allowWholeDecks || leagueSeason ? "You receive" : `${proposerName} receives`;
  const [message, setMessage] = useState("");
  const [offerSearch, setOfferSearch] = useState("");
  const [requestSearch, setRequestSearch] =
    useState("");
  const [offered, setOffered] = useState<TradeDraftLine[]>(
    initialOfferedLines ?? (initialOfferedItem ? [{ item: initialOfferedItem, quantity: 1 }] : []),
  );
  const [requested, setRequested] = useState<TradeDraftLine[]>(
    initialRequestedLines ?? (initialRequestedItem ? [{ item: initialRequestedItem, quantity: 1 }] : []),
  );
  const [offeredDecks, setOfferedDecks] = useState<TradeDeckReview[]>(initialOfferedDecks ?? []);
  const [requestedDecks, setRequestedDecks] = useState<TradeDeckReview[]>(initialRequestedDecks ?? []);
  const [proposalState, submitProposal] = useActionState(
    async (previousState: TradeProposalActionState, formData: FormData) => {
      const result = await createTradeAction(previousState, formData);
      if (result.status === "success") {
        setMessage("");
        if (leagueSeason) {
          setOffered([]);
          setRequested([]);
        }
      }
      return result;
    },
    initialTradeProposalActionState,
  );
  useEffect(() => {
    const handlePairingAdd = (event: Event) => {
      const payload = (event as CustomEvent<TradePairingPayload>).detail;
      if (!payload?.item) return;
      addTradeLine(
        payload.side === "offered" ? setOffered : setRequested,
        payload.item,
        Boolean(leagueSeason),
      );
    };
    window.addEventListener(TRADE_PAIRING_ADD_EVENT, handlePairingAdd);
    return () =>
      window.removeEventListener(TRADE_PAIRING_ADD_EVENT, handlePairingAdd);
  }, [leagueSeason]);
  const canSubmit = Boolean(receiverPlayerId) && (leagueSeason ? offered.length === 1 && requested.length === 1 : hasTradeContents(offered.length + offeredDecks.length, requested.length + requestedDecks.length));
  const removeLine = (
    setter: Dispatch<SetStateAction<TradeDraftLine[]>>,
    inventoryItemId: string,
  ) =>
    setter((current) =>
      current.filter((line) => line.item.id !== inventoryItemId),
    );
  const changeQuantity = (
    setter: Dispatch<SetStateAction<TradeDraftLine[]>>,
    inventoryItemId: string,
    quantity: number,
  ) =>
    setter((current) =>
      current.map((line) =>
        line.item.id === inventoryItemId
          ? {
              ...line,
              quantity: Math.max(
                1,
                Math.min(
                  line.item.available,
                  Number.isFinite(quantity) ? Math.floor(quantity) : 1,
                ),
              ),
            }
          : line,
      ),
    );
  const disabledReason = useMemo(() => {
    if (!receiverPlayerId) return "Choose a trade partner first.";
    if (leagueSeason) return offered.length === 1 && requested.length === 1 ? "" : "Select one League copy on each side.";
    if (!hasTradeContents(offered.length + offeredDecks.length, requested.length + requestedDecks.length))
      return "Choose at least one available card or whole deck to offer or request. You can leave the other side empty for a gift.";
    return "";
  }, [offered, offeredDecks, receiverPlayerId, requested, requestedDecks, leagueSeason]);

  return (
    <form
      id="trade-builder"
      action={submitProposal}
      onSubmit={(event) => {
        if (review.current?.open) {
          review.current.close();
        } else {
          event.preventDefault();
          if (canSubmit) review.current?.showModal();
        }
      }}
      className="scroll-mt-3 space-y-3 rounded-xl border border-sky-900/70 bg-zinc-950/70 p-3 shadow-xl shadow-black/20"
    >
      <input type="hidden" name="receiverPlayerId" value={receiverPlayerId} />
      <input type="hidden" name="offeredDecksJson" value={JSON.stringify(offeredDecks.map(({ deckId, digest }) => ({ deckId, digest })))} />
      <input type="hidden" name="requestedDecksJson" value={JSON.stringify(requestedDecks.map(({ deckId, digest }) => ({ deckId, digest })))} />
      {counterTradeId ? (
        <input type="hidden" name="counterTradeId" value={counterTradeId} />
      ) : null}
      {proposerPlayerId ? (
        <input type="hidden" name="proposerPlayerId" value={proposerPlayerId} />
      ) : null}
      <input
        type="hidden"
        name="offeredLinesJson"
        value={JSON.stringify(
          offered.map((line) => ({
            inventoryItemId: line.item.id,
            quantity: line.quantity,
          })),
        )}
      />
      <input
        type="hidden"
        name="requestedLinesJson"
        value={JSON.stringify(
          requested.map((line) => ({
            inventoryItemId: line.item.id,
            quantity: line.quantity,
          })),
        )}
      />

      <div>
        {counterTradeId ? (
          <div className="mb-3 rounded-lg border border-amber-800 bg-amber-950/25 px-3 py-2 text-xs text-amber-100">
            Counter proposal: submitting this draft will decline and replace the
            original proposal.
          </div>
        ) : null}
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-semibold text-sky-100">Proposal draft</h2>
            <p className="text-xs text-zinc-400">
              {leagueSeason ? `Exchange one physical copy each with ${receiverName} for ${leagueSeason.roundName}.` : `Build a multi-card exchange or trade whole decks with ${receiverName}.`}
            </p>
          </div>
          <span className="rounded border border-zinc-800 px-2 py-1 text-xs text-zinc-400">
            {leagueSeason ? `${offered.length} offered / ${requested.length} requested` : [
              `${offered.length} card lines + ${offeredDecks.length} decks offered`,
              `${requested.length} card lines + ${requestedDecks.length} decks requested`,
            ].join(" / ")}
          </span>
        </div>
        <div className="space-y-2">
          <TradeSlot
            title={give}
            emptyLabel={leagueSeason ? "Choose a copy from your League inventory." : "Search your inventory and add one or more cards."}
            lines={offered}
            side="offered"
            onAdd={(item) => addTradeLine(setOffered, item, Boolean(leagueSeason))}
            onRemove={(id) => removeLine(setOffered, id)}
            onQuantityChange={(id, quantity) =>
              changeQuantity(setOffered, id, quantity)
            }
          />
          <TradeInventorySearch
          title="Add cards to give"
          subtitle={proposerName}
          ownerId={proposerOwnerId}
          counterTradeId={counterTradeId}
          leagueSeason={leagueSeason}
          state={offerSearch}
          setState={setOfferSearch}
          selectedIds={offered.map((line) => line.item.id)}
          onSelect={(item) => addTradeLine(setOffered, item, Boolean(leagueSeason))}
        />
          <TradeSlot
            title={receive}
            emptyLabel={leagueSeason ? "Choose a copy from your partner’s League inventory." : "Nothing requested. Leave this side empty to give a gift."}
            lines={requested}
            side="requested"
            onAdd={(item) => addTradeLine(setRequested, item, Boolean(leagueSeason))}
            onRemove={(id) => removeLine(setRequested, id)}
            onQuantityChange={(id, quantity) =>
              changeQuantity(setRequested, id, quantity)
            }
          />
          <TradeInventorySearch
          title="Add cards to receive"
          subtitle={receiverName}
          ownerId={receiverPlayerId}
          counterTradeId={counterTradeId}
          leagueSeason={leagueSeason}
          state={requestSearch}
          setState={setRequestSearch}
          selectedIds={requested.map((line) => line.item.id)}
          onSelect={(item) => addTradeLine(setRequested, item, Boolean(leagueSeason))}
        />
          {allowWholeDecks ? <div className="grid min-w-0 gap-2">
            <TradeDeckPicker ownerId={proposerOwnerId} side="offered" counterTradeId={counterTradeId} initialDeckId={initialOfferedReviewDeckId} selected={offeredDecks} onChange={setOfferedDecks} />
            <TradeDeckPicker ownerId={receiverPlayerId} side="requested" counterTradeId={counterTradeId} selected={requestedDecks} onChange={setRequestedDecks} />
          </div> : leagueSeason ? null : <p className="text-xs text-zinc-400">Propose whole-deck trades from the deck owner’s own account.</p>}
        </div>
      </div>

      {offeredDecks.length || requestedDecks.length ? <p className="text-xs text-zinc-400">The value comparison covers loose cards. Review whole-deck contents separately above.</p> : null}
      <TradeValueSummary
        leftLabel={`${proposerName} offers`}
        rightLabel={`${receiverName} offers`}
        leftLines={offered.map(({ item, quantity }) => ({
          quantity,
          priceAmount: item.priceAmount,
        }))}
        rightLines={requested.map(({ item, quantity }) => ({
          quantity,
          priceAmount: item.priceAmount,
        }))}
      />



      {!leagueSeason && <details className="rounded-lg border border-zinc-800">
        <summary className="cursor-pointer list-none px-3 py-2 text-sm text-zinc-300">
          Add message or notes
        </summary>
        <label
          className={cn(filterFieldClass, "block border-t border-zinc-800 p-3")}
        >
          Message / notes
          <textarea
            name="message"
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            className={cn(filterTextareaClass, "mt-1 w-full")}
            placeholder="Add context, condition notes, or negotiation details."
          />
        </label>
      </details>}
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-zinc-800 pt-3">
        <p className="text-xs text-zinc-500">
          {offered.reduce((sum, line) => sum + line.quantity, 0)} cards offered
          {" · "}
          {requested.reduce((sum, line) => sum + line.quantity, 0)} requested
          {offeredDecks.length || requestedDecks.length ? ` · ${offeredDecks.length} whole decks offered / ${requestedDecks.length} requested` : ""}
        </p>
        <button type="button" disabled={!canSubmit} className={filterPrimaryButtonClass}
          onClick={() => review.current?.showModal()}>Review proposal</button>
        <dialog ref={review} aria-labelledby="trade-review-title" className="action-review-dialog space-y-4">
          <h2 id="trade-review-title" className="text-xl font-semibold">Review proposal with {receiverName}</h2>
          {[{ label: give, lines: offered, decks: offeredDecks }, { label: receive, lines: requested, decks: requestedDecks }].map(group => (
            <section key={group.label}>
              <h3 className="font-semibold">{group.label}</h3>
              <ul>{group.lines.map(({ item, quantity }) => <li key={item.id}>{quantity} &times; {item.cardName} ({item.setCode.toUpperCase()} #{item.collectorNumber}) &middot; {item.foilStatus} &middot; {item.condition}</li>)}
                {group.decks.map(deck => <li key={deck.deckId}>{deck.name} &middot; whole deck, {deck.committedCopies} committed copies</li>)}
              </ul>
              {!group.lines.length && !group.decks.length && <p>Nothing &middot; one-sided gift</p>}
            </section>
          ))}
          {leagueSeason && <p>{leagueSeason.roundName} · One pair slot is used when the recipient accepts.</p>}
          {message && <p>{message}</p>}
          {counterTradeId && <p>Sending this counter replaces the original proposal.</p>}
          <div className="flex flex-wrap gap-3">
            <button autoFocus type="button" className={filterButtonClass} onClick={() => review.current?.close()}>Back to draft</button>
            <SubmitButton pendingLabel="Sending..." className={filterPrimaryButtonClass} disabled={!canSubmit}>Send proposal</SubmitButton>
          </div>
        </dialog>
      </div>
      {proposalState.status !== "idle" ? (
        <p
          role={proposalState.status === "error" ? "alert" : "status"}
          className={cn(
            "rounded-md border px-3 py-2 text-sm",
            proposalState.status === "error"
              ? "border-red-800 bg-red-950/35 text-red-100"
              : "border-emerald-800 bg-emerald-950/30 text-emerald-100",
          )}
        >
          {proposalState.message}{" "}
          {leagueSeason && proposalState.status === "success" && (
            <a className="underline" href={`/league/${leagueSeason.leagueId}/season?tab=trades&month=${leagueSeason.month}&view=active`}>View active trades</a>
          )}
        </p>
      ) : null}
      {disabledReason ? (
        <p className="text-sm text-amber-300">{disabledReason}</p>
      ) : null}
    </form>
  );
}
