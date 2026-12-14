"use client";

import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ActionRequirements, actionRequirementsReady, type ActionRequirement } from "./ActionRequirements";
import { CardDetailDrawer } from "./CardDetailDrawer";
import { cn, filterButtonClass, filterInputClass, filterPrimaryButtonClass, filterTextareaClass } from "./filterStyles";
import {
  addToRequestList,
  issuesByKey,
  parseStoredRequestList,
  requestListStorageKey,
  requestListText,
  requestListTotals,
  requestPayload,
  requestTargetForRow,
  resolveIssue,
  serializeRequestList,
  setRequestQuantity,
  type RequestableRow,
  type RequestLineIssue,
  type RequestListItem,
} from "@/lib/card-request-list";

type RequestContext = {
  items: RequestListItem[];
  add: (row: RequestableRow) => void;
  setQuantity: (key: string, quantity: number) => void;
  open: () => void;
};

const CardRequestContext = createContext<RequestContext | null>(null);
const LOCAL_CHANGE = "mtg-card-request-change";

// The saved list is read from browser storage after hydration and kept in
// step with other tabs; the server always renders an empty list.
function subscribe(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(LOCAL_CHANGE, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(LOCAL_CHANGE, onChange);
  };
}

function readStored(key: string) {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function cardLabel(count: number) {
  return `${count} ${count === 1 ? "card" : "cards"}`;
}

/**
 * Lets a visitor to an owner's personalized collection link build a list of
 * wanted cards and send it with their name. The list survives navigation and
 * reloads in this browser only.
 */
export function CardRequestProvider({ username, ownerName, submitPath, children }: {
  username: string;
  ownerName: string;
  submitPath: string;
  children: ReactNode;
}) {
  const storageKey = requestListStorageKey(username);
  const [drawerOpen, setDrawerOpen] = useState(false);
  // Used only when the browser refuses storage, such as some private windows.
  const [memoryList, setMemoryList] = useState<string | null>(null);
  const stored = useSyncExternalStore(subscribe, () => readStored(storageKey), () => undefined);
  const loaded = stored !== undefined;
  const raw = stored ?? memoryList;
  const items = useMemo(() => parseStoredRequestList(raw ?? null), [raw]);

  const update = useCallback((change: (current: RequestListItem[]) => RequestListItem[]) => {
    const next = change(parseStoredRequestList(readStored(storageKey) ?? memoryList));
    const serialized = next.length ? serializeRequestList(next) : null;
    try {
      if (serialized) window.localStorage.setItem(storageKey, serialized);
      else window.localStorage.removeItem(storageKey);
    } catch {
      setMemoryList(serialized);
    }
    window.dispatchEvent(new Event(LOCAL_CHANGE));
  }, [storageKey, memoryList]);

  const context = useMemo<RequestContext>(() => ({
    items,
    add: (row) => update((current) => addToRequestList(current, row)),
    setQuantity: (key, quantity) => update((current) => setRequestQuantity(current, key, quantity)),
    open: () => setDrawerOpen(true),
  }), [items, update]);

  const totals = requestListTotals(items);
  return <CardRequestContext.Provider value={context}>
    {children}
    {loaded && totals.lines ? <div aria-hidden="true" className="h-20" /> : null}
    {loaded && totals.lines && !drawerOpen ? (
      <div className="card-request-bar" role="region" aria-label="Your card request">
        <p className="min-w-0 text-sm"><strong>{cardLabel(totals.cards)}</strong> in your request for {ownerName}</p>
        <button type="button" className={filterPrimaryButtonClass} onClick={() => setDrawerOpen(true)}>
          Review and send
        </button>
      </div>
    ) : null}
    {drawerOpen ? <CardRequestDrawer ownerName={ownerName} submitPath={submitPath} items={items} update={update}
      onClose={() => setDrawerOpen(false)} /> : null}
  </CardRequestContext.Provider>;
}

/** Add button, or a quantity stepper once the card is in the request. */
export function CardRequestRowControl({ row, wide = false }: { row: RequestableRow; wide?: boolean }) {
  const context = useContext(CardRequestContext);
  if (!context) return null;
  const target = requestTargetForRow(row);
  if (target.max < 1) return null;
  const item = context.items.find((entry) => entry.key === target.key);
  if (!item)
    return <button type="button" className={cn(filterButtonClass, "min-h-9 px-3 py-1", wide && "w-full")}
      aria-label={`Add ${row.cardName} to your request`} onClick={() => context.add(row)}>
      Add
    </button>;
  return <QuantityStepper item={item} onChange={(quantity) => context.setQuantity(item.key, quantity)} wide={wide} />;
}

function QuantityStepper({ item, onChange, wide = false }: { item: RequestListItem; onChange: (quantity: number) => void; wide?: boolean }) {
  const atMax = item.quantity >= item.max;
  // Above the limit only after stock changed; the problem line explains that instead.
  const showLimit = item.quantity === item.max;
  return <div className={cn("inline-flex flex-wrap items-center gap-1", wide && "w-full justify-center")}>
    <button type="button" className={cn(filterButtonClass, "min-h-9 min-w-9 px-2 py-1")}
      aria-label={item.quantity === 1 ? `Remove ${item.cardName} from your request` : `One fewer ${item.cardName}`}
      onClick={() => onChange(item.quantity - 1)}>−</button>
    <span className="min-w-[4.5rem] text-center text-sm" aria-live="polite">
      <span className="font-semibold">{item.quantity}</span> requested
    </span>
    <button type="button" className={cn(filterButtonClass, "min-h-9 min-w-9 px-2 py-1")}
      aria-label={`One more ${item.cardName}`} aria-describedby={showLimit ? `max-${item.key}` : undefined}
      disabled={atMax} onClick={() => onChange(item.quantity + 1)}>+</button>
    {showLimit ? <span id={`max-${item.key}`} className="basis-full text-center text-xs text-[var(--app-muted)]">
      {item.max === 1 ? "Only 1 listed" : `All ${item.max} listed`}
    </span> : null}
  </div>;
}

type SendState =
  | { kind: "editing"; error?: string; issues: Map<string, RequestLineIssue> }
  | { kind: "sending" }
  | { kind: "sent"; reference: string; items: RequestListItem[] };

function CardRequestDrawer({ ownerName, submitPath, items, update, onClose }: {
  ownerName: string;
  submitPath: string;
  items: RequestListItem[];
  update: (change: (current: RequestListItem[]) => RequestListItem[]) => void;
  onClose: () => void;
}) {
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const [website, setWebsite] = useState("");
  const [state, setState] = useState<SendState>({ kind: "editing", issues: new Map() });
  const [copied, setCopied] = useState(false);
  const startedAt = useRef(0);
  useEffect(() => { startedAt.current = Date.now(); }, []);
  const nameId = useId();
  const issues = state.kind === "editing" ? state.issues : new Map<string, RequestLineIssue>();
  const openIssues = items.filter((item) => {
    const issue = issues.get(item.key);
    return issue && (issue.reason === "not_listed" || item.quantity > issue.available);
  });
  const totals = requestListTotals(items);

  const requirements: ActionRequirement[] = [
    {
      key: "cards",
      state: totals.lines ? "done" : "blocked",
      label: totals.lines ? `${cardLabel(totals.cards)} chosen` : "Add at least one card",
      summary: "Add at least one card to send a request.",
      detail: totals.lines ? undefined : "Close this panel and choose Add next to the cards you want.",
      fix: totals.lines ? undefined : { label: "Choose cards", onClick: onClose },
    },
    {
      key: "name",
      state: name.trim() ? "done" : "blocked",
      label: name.trim() ? "Name entered" : "Enter your name",
      summary: "Enter your name so the store knows whose list this is.",
      fix: name.trim() ? undefined : { label: "Enter name", onClick: () => document.getElementById(nameId)?.focus() },
    },
    ...(openIssues.length ? [{
      key: "availability",
      state: "blocked" as const,
      label: openIssues.length === 1 ? "1 card is no longer available in that quantity"
        : `${openIssues.length} cards are no longer available in those quantities`,
      summary: "Fix the cards marked below to send your request.",
      detail: "Lower the quantity or remove the card, then send again.",
    }] : []),
  ];
  const ready = actionRequirementsReady(requirements);

  async function send() {
    if (!ready || state.kind === "sending") return;
    const sending = items;
    setState({ kind: "sending" });
    try {
      const response = await fetch(submitPath, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(requestPayload(sending, name, note, website, startedAt.current)),
      });
      const result = await response.json().catch(() => ({}));
      if (response.status === 201 && typeof result.reference === "string") {
        update(() => []);
        setState({ kind: "sent", reference: result.reference, items: sending });
        return;
      }
      setState({
        kind: "editing",
        error: typeof result.error === "string" ? result.error : "We couldn't send your request. Try again.",
        issues: Array.isArray(result.issues) ? issuesByKey(sending, result.issues) : new Map(),
      });
    } catch {
      setState({ kind: "editing", error: "We couldn't reach the store's site. Check your connection and try again.", issues });
    }
  }

  if (state.kind === "sent") {
    const sentTotals = requestListTotals(state.items);
    return <CardDetailDrawer label="Request sent" onClose={onClose} className="card-request-drawer">
      <div className="space-y-4" data-card-request-sent>
        <h2 className="text-xl font-bold">Request sent to {ownerName}</h2>
        <p>Your reference is <strong className="font-mono text-lg tracking-wider" data-card-request-reference>{state.reference}</strong>.
          Mention it when you contact or visit {ownerName}.</p>
        <p className="text-sm text-[var(--app-muted)]">{ownerName} will gather these {cardLabel(sentTotals.cards)} for you.
          Cards aren’t held for you, so a card can still sell before the store gathers your request.</p>
        <ul className="divide-y divide-[var(--app-border)] rounded border border-[var(--app-border)]">
          {state.items.map((item) => <li key={item.key} className="flex justify-between gap-3 p-2 text-sm">
            <span className="min-w-0"><span className="font-medium">{item.cardName}</span>
              <span className="block text-xs text-[var(--app-muted)]">{item.printing}</span></span>
            <span className="shrink-0">×{item.quantity}</span>
          </li>)}
        </ul>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={filterButtonClass} onClick={async () => {
            try {
              await navigator.clipboard.writeText(`Reference ${state.reference}\n${requestListText(state.items)}`);
              setCopied(true);
            } catch {
              setCopied(false);
            }
          }}>{copied ? "Copied" : "Copy list"}</button>
          <button type="button" className={filterPrimaryButtonClass} onClick={onClose}>Done</button>
        </div>
      </div>
    </CardDetailDrawer>;
  }

  const sending = state.kind === "sending";
  return <CardDetailDrawer label="Your card request" onClose={onClose} className="card-request-drawer">
    <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); void send(); }}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-xl font-bold">Your card request</h2>
          <p className="text-sm text-[var(--app-muted)]">{totals.lines ? `${cardLabel(totals.cards)} for ${ownerName}` : `No cards yet for ${ownerName}`}</p>
        </div>
        <button type="button" className={filterButtonClass} onClick={onClose}>Keep browsing</button>
      </div>

      {items.length ? <ul className="divide-y divide-[var(--app-border)] rounded border border-[var(--app-border)]" aria-label="Cards in your request">
        {items.map((item) => {
          const issue = issues.get(item.key);
          const problem = issue && (issue.reason === "not_listed" || item.quantity > issue.available) ? issue : undefined;
          return <li key={item.key} className="flex flex-wrap items-center gap-3 p-2" data-card-request-line={item.key}
            data-issue={problem?.reason}>
            {item.imageSmall ? <img src={item.imageSmall} alt="" width={40} height={56} loading="lazy" className="h-14 w-10 shrink-0 rounded object-cover" /> : null}
            <div className="min-w-0 flex-1 basis-40">
              <p className="font-medium break-words">{item.cardName}</p>
              <p className="text-xs text-[var(--app-muted)]">{item.printing}</p>
              {problem ? <p className="mt-1 text-sm text-amber-500">
                {problem.reason === "not_listed" ? "No longer listed." : `Only ${problem.available} available now.`}{" "}
                <button type="button" className="underline" onClick={() => update((current) => resolveIssue(current, item.key, problem))}>
                  {problem.reason === "not_listed" ? "Remove" : `Change to ${problem.available}`}
                </button>
              </p> : null}
            </div>
            <QuantityStepper item={problem?.reason === "not_enough" ? { ...item, max: problem.available } : item} onChange={(quantity) => update((current) => setRequestQuantity(current, item.key, quantity))} />
            <button type="button" className="text-sm underline" onClick={() => update((current) => setRequestQuantity(current, item.key, 0))}
              aria-label={`Remove ${item.cardName}`}>Remove</button>
          </li>;
        })}
      </ul> : null}

      <label className="block space-y-1">
        <span className="text-sm font-medium">Your name</span>
        <input id={nameId} className={cn(filterInputClass, "w-full")} value={name} maxLength={80} autoComplete="name"
          onChange={(event) => setName(event.target.value)} />
      </label>
      <label className="block space-y-1">
        <span className="text-sm font-medium">Note for {ownerName} <span className="font-normal text-[var(--app-muted)]">(optional)</span></span>
        <textarea className={cn(filterTextareaClass, "w-full")} value={note} maxLength={1000} rows={3}
          placeholder="For example, when you plan to pick them up"
          onChange={(event) => setNote(event.target.value)} />
      </label>
      {/* Left empty by people; automated form fillers tend to complete it. */}
      <div aria-hidden="true" className="card-request-trap">
        <label>Website<input tabIndex={-1} autoComplete="off" value={website} onChange={(event) => setWebsite(event.target.value)} /></label>
      </div>

      {state.kind === "editing" && state.error ? <p role="alert" className="text-sm text-amber-500">{state.error}</p> : null}
      <ActionRequirements label="Before sending" action="send your request" items={requirements} hideDone />
      <p className="text-xs text-[var(--app-muted)]">Only {ownerName} sees your name and note. Sending doesn’t hold cards.</p>
      <button type="submit" className={cn(filterPrimaryButtonClass, "w-full sm:w-auto")} disabled={!ready || sending}>
        {sending ? "Sending…" : "Send request"}
      </button>
    </form>
  </CardDetailDrawer>;
}
