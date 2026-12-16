"use client";
import { useCallback, useEffect, useMemo, useState, useRef } from "react";
import type {
  readPairedScanBatch,
  pairedCatalogChoices,
} from "@/lib/paired-scan-service";
import type { PairedDecision } from "@/lib/paired-scan-policy";
import type { acquisitionProgressDto } from "@/lib/acquisition-api";
import type { StorageLocation } from "@/lib/storage-sections";
import type { AcquisitionOpenerChoice } from "@/lib/acquisition-review";
import { ActionRequirements, actionRequirementsReady, type ActionRequirement } from "./ActionRequirements";
import { AcquisitionBatchProgress } from "./AcquisitionBatchProgress";
import { acquisitionBatchProgress, type AcquisitionNextStep } from "@/lib/acquisition-batch-progress";
import type { AcquisitionReviewFilter } from "@/lib/acquisition-review-display";
import { ScanToolbar, ScanGroup, ScanCardWorkspace } from "./ScanToolbar";
import { AcquisitionCommitControls } from "./AcquisitionCommitControls";
import { useVisiblePolling } from "./useVisiblePolling";
import { AcquisitionBatchDefaults } from "./AcquisitionReviewControls";
import {
  AcquisitionScanImage,
  AcquisitionEvidenceFields,
} from "./AcquisitionScanInspection";
import { AcquisitionCardRegionEditor } from "./AcquisitionCardRegionEditor";
import { AcquisitionPrintingDetails } from "./AcquisitionPrintingDetails";
import { BulkCleanup } from "./BulkCleanup";
import { acquisitionReferenceBoundary } from "@/lib/acquisition-printing";
import type { TokenReverse } from "@/lib/token-scan-sides";
import {
  artStampSchema,
  scanProfileLabels,
  type ArtStamp,
} from "@/lib/paired-scan-profile";
import {
  filterButtonClass as button,
  filterPrimaryButtonClass as primary,
  filterInputClass as input,
  filterPanelClass as panel,
} from "./filterStyles";
type State = Awaited<ReturnType<typeof readPairedScanBatch>>;
type Choice = ReturnType<typeof pairedCatalogChoices>[number];
type Progress = ReturnType<typeof acquisitionProgressDto>;
type CheckedReview = { body: object; draftKey: string };
function matchesEntry(entry: State["entries"][number], filter: string, settled: boolean) {
  return filter === "ignored"
    ? entry.ignored
    : filter === "added"
      ? entry.committed
      : !entry.ignored &&
        !entry.committed &&
        (filter === "confirmed"
          ? entry.confirmed && settled
          : filter === "waiting" ? entry.confirmed && !settled
          : filter === "pending"
            ? !entry.confirmed
            : true);
}
type Draft = {
  fingerprint: string | null;
  revision: number;
  front: Choice | null;
  back: Choice | null;
  stamp: ArtStamp;
  artworkSide: "FRONT" | "BACK";
  language: string;
  finish: "UNKNOWN" | "NONFOIL" | "FOIL" | "ETCHED";
  condition: "" | "NM" | "LP" | "MP" | "HP" | "DMG";
  openerPlayerId: string | null;
  photos: string[];
  tokenMode?: "DOUBLE" | "SINGLE_FRONT" | "SINGLE_BACK";
  reverse?: TokenReverse;
};
async function call<T>(
  url: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const r = await fetch(
    url,
    body
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }
      : { cache: "no-store", signal },
  );
  const value = await r.json();
  if (!r.ok)
    throw Object.assign(
      Error(value.error ?? "Capture request failed. Retry the saved request."),
      { status: r.status },
    );
  return value;
}
export function PairedScanReview({
  batchId,
  userId,
  locations,
  openerChoices,
  bulkCleanupEnabled,
  connection,
}: {
  batchId: string;
  userId: string;
  locations: StorageLocation[];
  openerChoices: AcquisitionOpenerChoice[];
  bulkCleanupEnabled: boolean;
  connection?: React.ReactNode;
}) {
  const prefix = `mtg-paired:${userId}:${batchId}:`,
    pendingKey = prefix + "request";
  const [page, setPage] = useState(0),
    [state, setState] = useState<State | null>(null),
    [progress, setProgress] = useState<Progress | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [pending, setPending] = useState<object | null>(null),
    [rejected, setRejected] = useState(false),
    [blocked, setBlocked] = useState(new Set<string>()),
    [storageReady, setStorageReady] = useState(false),
    [selection, setSelection] = useState<string[]>([]),
    [preview, setPreview] = useState<{ id: number; all: boolean }>(),
    [clearNonce, setClearNonce] = useState(0);
  const [excessPlan, setExcessPlan] = useState<{ total: number; ids: string[] } | null>(null);
  const [imageHeight, setImageHeight] = useState(280);
  const [tools, setTools] = useState<string | null>(null);
  const [toolbarCard, setToolbarCard] = useState<string | null>(null);
  const [editorHost, setEditorHost] = useState<HTMLDivElement | null>(null);
  const pendingEntry = useRef<number | null>(null);
  const revealEntry = useCallback((loadedPage?: number) => {
    if (pendingEntry.current === null || pendingEntry.current !== loadedPage) return;
    const card = document.getElementById("paired-card-" + loadedPage);
    if (card) {
      card.scrollIntoView({ block: "start" });
      card.focus({ preventScroll: true });
    }
    pendingEntry.current = null;
  }, []);
  function goToEntry(target: number) {
    pendingEntry.current = target;
    setTools(null);
    setPage(target);
    if (state?.page === target) requestAnimationFrame(() => revealEntry(target));
  }
  useEffect(() => revealEntry(state?.page), [state, revealEntry]);
  const [layout, setLayout] = useState<"focus" | "list">("focus");
  const [mode, setMode] = useState<"simple" | "advanced">("simple");
  const [filter, setFilter] = useState("all");
  const inFlight = useRef(false);
  const [checkedReviews, setCheckedReviews] = useState(
    new Map<string, CheckedReview>(),
  );
  const registerReview = useCallback(
    (id: string, review: CheckedReview | null) => {
      setCheckedReviews((previous) => {
        const next = new Map(previous);
        if (review) next.set(id, review);
        else next.delete(id);
        return next;
      });
    },
    [],
  );
  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        const value = Number(localStorage.getItem(`mtg-paired-size:${userId}`));
        if (value >= 200 && value <= 440) setImageHeight(value);
        setLayout(
          localStorage.getItem(`mtg-acquisition-review-layout:${userId}`) ===
            "list"
            ? "list"
            : "focus",
        );
        setMode(
          localStorage.getItem(`mtg-acquisition-review-mode:${userId}`) ===
            "advanced"
            ? "advanced"
            : "simple",
        );
      } catch {
        /* Optional preference. */
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [userId]);
  const scanDrafts = useCallback(() => {
    try {
      const ids = new Set<string>();
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i)!;
        if (key.startsWith(prefix + "draft:")) {
          const d = JSON.parse(localStorage.getItem(key)!);
          for (const id of d.photos ?? []) ids.add(id);
        }
      }
      setBlocked(ids);
      setStorageReady(true);
    } catch {
      setStorageReady(false);
      setError(
        "Browser storage is unavailable. Enable storage before editing or adding cards.",
      );
    }
  }, [prefix]);
  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        const saved = localStorage.getItem(pendingKey);
        if (saved) setPending(JSON.parse(saved));
      } catch {
        setStorageReady(false);
      }
      scanDrafts();
    }, 0);
    const listener = () => scanDrafts();
    window.addEventListener("storage", listener);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("storage", listener);
    };
  }, [pendingKey, scanDrafts]);
  const load = useCallback(
    async (signal: AbortSignal) => {
      try {
        const [s, p] = await Promise.all([
          call<State>(
            `/api/acquisition/${batchId}/paired?page=${page}`,
            undefined,
            signal,
          ),
          call<Progress>(`/api/acquisition/${batchId}`, undefined, signal),
        ]);
        if (!signal.aborted) {
          setState(s);
          setProgress(p);
        }
      } catch (e) {
        if (!signal.aborted) setError((e as Error).message);
      }
    },
    [batchId, page],
  );
  const refresh = useVisiblePolling(load, 4000);
  const matchingEntries = (state?.entries ?? []).filter((entry) =>
    matchesEntry(entry, filter, !!state?.scanner?.reconciliation),
  );
  const previousEntry = [...matchingEntries]
    .reverse()
    .find((entry) => entry.page < (state?.page ?? page));
  const nextEntry = matchingEntries.find(
    (entry) => entry.page > (state?.page ?? page),
  );
  async function act(body: object, draftKey?: string, nextPage?: number) {
    if (inFlight.current || busy || (pending && body !== pending)) return false;
    inFlight.current = true;
    setBusy(true);
    setError("");
    setRejected(false);
    try {
      const frozen = pending ?? {
        ...body,
        ...(draftKey ? { clientDraftKey: draftKey } : {}),
        ...(nextPage !== undefined ? { clientNextPage: nextPage } : {}),
      };
      localStorage.setItem(pendingKey, JSON.stringify(frozen));
      setPending(frozen);
      const { clientDraftKey, clientDraftKeys, clientNextPage, ...request } =
        frozen as Record<string, unknown>;
      const result = await call<{ revision?: number }>(
        `/api/acquisition/${batchId}/paired`,
        request,
      );
      if (
        typeof clientDraftKey === "string" &&
        clientDraftKey.startsWith(prefix + "draft:")
      )
        if (
          ["region", "rerun"].includes(String(request.action)) &&
          typeof result.revision === "number"
        ) {
          const saved = localStorage.getItem(clientDraftKey);
          if (saved)
            localStorage.setItem(
              clientDraftKey,
              JSON.stringify({
                ...JSON.parse(saved),
                revision: result.revision,
              }),
            );
        } else localStorage.removeItem(clientDraftKey);
      localStorage.removeItem(pendingKey);
      if (Array.isArray(clientDraftKeys))
        for (const key of clientDraftKeys) {
          if (typeof key === "string" && key.startsWith(prefix + "draft:"))
            localStorage.removeItem(key);
        }
      setPending(null);
      setCheckedReviews(new Map());
      scanDrafts();
      await refresh();
      setClearNonce((n) => n + 1);
      if (typeof clientNextPage === "number") goToEntry(clientNextPage);
      return true;
    } catch (e) {
      setError((e as Error).message);
      setRejected(
        (e as { status?: number }).status === 409 ||
          (e as { status?: number }).status === 403,
      );
      return false;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  if (!state || !progress)
    return <p role="status">{error || "Loading paired scans…"}</p>;
  const destination = locations.find((l) => l.id === state.locationId),
    scanner = state.scanner,
    settled = !!scanner?.reconciliation,
    feeding = scanner && ["QUEUED", "STARTED"].includes(scanner.status);
  const counts = {
    toReview: state.total - state.confirmed - state.committed - state.ignored,
    waiting: settled ? 0 : state.confirmed,
    ready: settled ? state.confirmed : 0,
    added: state.committed,
    ignored: state.ignored,
    countUncertain: 0,
  };
  function showFilter(value: string) {
    setFilter(value);
    const key = value === "waiting" ? "confirmed" : value;
    if (key in state!.firstPage) {
      const target = state!.firstPage[key as keyof State["firstPage"]];
      if (target >= 0) goToEntry(target);
    }
  }
  const progressFilter: AcquisitionReviewFilter = filter === "pending" ? "awaiting"
    : filter === "confirmed" ? "ready" : filter === "added" || filter === "ignored" ? filter : "all";
  const excess = bulkCleanupEnabled ? excessPlan?.total ?? 0 : 0;
  const steps = acquisitionBatchProgress({ phase: "REVIEW", scanner: true, counts, excess });
  if (!settled) {
    steps.stage = "capture";
    steps.next = { kind: "capture", label: feeding ? "Show scanner status" : "Settle interrupted capture",
      detail: "Paired reviews can be saved after the helper finishes and the transport is clear." };
  } else if (state.unresolvedImages) {
    steps.stage = "review";
    steps.next = { kind: "review", label: "Review pairing", detail: "Match the missing sides against the physical cards in Pairing." };
  }
  function followStep(next: AcquisitionNextStep) {
    if (next.kind === "review") {
      if (state!.unresolvedImages) setTools("Pairing");
      else { showFilter("pending"); setTools("Review"); }
    } else if (next.kind === "bulk") setTools("Send to bulk");
    else if (next.kind === "capture") setTools("Capture");
    else setTools("Inventory");
  }
  const requirements: ActionRequirement[] = [
    { key: "capture", state: settled ? "done" : "blocked", label: "Finish and settle capture",
      fix: settled ? undefined : { label: "Open capture", onClick: () => setTools("Capture") } },
    { key: "confirmed", state: state.confirmed ? "done" : "blocked", label: "Confirm a paired item",
      fix: state.confirmed ? undefined : { label: "Open review", onClick: () => {
        setFilter("pending");
        if (state.firstPage.pending >= 0) setPage(state.firstPage.pending);
        setTools("Review");
      } } },
    { key: "drafts", state: storageReady ? "done" : "blocked", label: "Make saved drafts available",
      detail: storageReady ? undefined : "Allow browser storage for this site, then reload to check saved drafts." },
    { key: "request", state: pending ? "blocked" : busy ? "waiting" : "done", label: "Finish the current request",
      detail: pending ? "Use Retry saved request in the toolbar." : undefined },
  ];
  return (
    <div
      className="scan-workspace space-y-4 min-w-0"
      style={
        { "--paired-image-height": `${imageHeight}px` } as React.CSSProperties
      }
    >
        <div className="flex flex-wrap items-center gap-3 justify-between">
          <div>
            <h2 className="text-xl font-semibold">
              Batch {state.batchNumber} · {scanProfileLabels[state.profile]}
            </h2>
            <p>
              Destination:{" "}
              <strong>
                {destination?.name ?? "Unavailable box"}
                {state.section ? ` / ${state.section}` : ""}
              </strong>
            </p>
          </div>
        </div>
        <p className="text-sm">
          {state.confirmed} confirmed · {state.committed} saved to Inventory
          {state.unresolvedImages
            ? ` · ${state.unresolvedImages} images missing a paired side`
            : ""}
          . Each confirmed pair counts as one physical copy.
        </p>
        <p className="text-sm font-medium">Batch defaults: {progress.defaults.finish.toLowerCase()} · {progress.defaults.condition ?? "condition unset"}</p>
      <ScanToolbar active={tools} onChange={setTools} footer={<>
        <AcquisitionBatchProgress {...steps} counts={counts} filter={progressFilter}
          waitingFilter={{ active: filter === "waiting", select: () => showFilter(filter === "waiting" ? "all" : "waiting") }}
          pages={1} scanner nextHref={`/imports/scan?input=scanner${scanner ? "&continue=" + scanner.id : ""}#new-scan-batch`}
          onNext={followStep} onFilter={value => showFilter(value === "awaiting" ? "pending" : value === "ready" ? "confirmed" : value)}
          excess={excess} onBulk={() => setTools("Send to bulk")} onInventory={() => setTools("Inventory")} />
        {pending && (
        <div className={panel + " space-y-2"}>
          <p role="alert">
            A saved request is awaiting acknowledgement. Retry it before making
            another change.
          </p>
          <button
            className={primary}
            disabled={busy}
            onClick={() => void act(pending)}
          >
            Retry saved request
          </button>
          {rejected && (
            <button
              className={button}
              disabled={busy}
              onClick={() => {
                localStorage.removeItem(pendingKey);
                setPending(null);
                setRejected(false);
                void refresh();
              }}
            >
              Discard rejected request and refresh
            </button>
          )}
        </div>
      )}</>}>
        <ScanGroup label="Capture">
          <section id="scan-capture" tabIndex={-1} className={panel} aria-label="Capture controls">
            <h3 className="font-semibold">Capture controls</h3>
            <p className="text-sm my-2">
              {state.total} physical review entries · {state.repairSources.length}{" "}
              available source images. Each duplex item retains both scans.
            </p>
            {feeding && (
              <>
                <p role="status">
                  Scanner {scanner.status.toLowerCase()}. Review waits until capture
                  finishes.
                </p>
                <button
                  className={button}
                  disabled={busy}
                  onClick={async () => {
                    try {
                      await call("/api/scanners/runs", {
                        action: "stop",
                        runId: scanner.id,
                      });
                      await refresh();
                    } catch (e) {
                      setError((e as Error).message);
                    }
                  }}
                >
                  Stop scanner batch
                </button>
              </>
            )}
            {!feeding && !settled && (
              <TransportClear
                busy={busy || !!pending}
                onConfirm={(reason) =>
                  void act({
                    action: "settle",
                    requestKey: crypto.randomUUID(),
                    reason,
                    transportAndHopperClear: true,
                  })
                }
              />
            )}
            {settled && (
              <a
                className={button}
                href={`/imports/scan?input=scanner&continue=${scanner!.id}#new-scan-batch`}
              >
                New scanner batch
              </a>
            )}
          </section>
          {connection}
        </ScanGroup>
        <ScanGroup label="Review">
          <nav
            className="flex flex-wrap gap-3 items-center"
            aria-label="Paired item navigation"
          >
            <button
              className={button}
              disabled={!previousEntry || busy}
              onClick={() => previousEntry && goToEntry(previousEntry.page)}
            >
              Previous
            </button>
            <form className="flex items-center gap-2" onSubmit={event => {
              event.preventDefault();
              const target = Number(new FormData(event.currentTarget).get("item")) - 1;
              if (Number.isInteger(target) && target >= 0 && target < state.total) goToEntry(target);
            }}>
              <label>Item <input key={state.page} name="item" aria-label="Item number"
                className={input + " w-24"} type="number" min={1} max={Math.max(1, state.total)}
                defaultValue={state.total ? state.page + 1 : ""} required disabled={busy || !state.total} /></label>
              <button type="submit" className={button} disabled={busy || !state.total}>Go to card</button>
            </form>
            <span>of {state.total} review entries</span>
            <button
              className={button}
              disabled={!nextEntry || busy}
              onClick={() => nextEntry && goToEntry(nextEntry.page)}
            >
              Next
            </button>
          </nav>
          <label className="flex flex-wrap items-center gap-2">
            Show cards
            <select
              className={input}
              value={filter}
              onChange={(e) => showFilter(e.target.value)}
            >
              <option value="all">Active cards</option>
              <option value="pending">Pending</option>
              {!settled && <option value="waiting">Waiting on capture</option>}
              <option value="confirmed">Ready to preview</option>
              <option value="added">Added to Inventory</option>
              <option value="ignored">Ignored</option>
            </select>
          </label>
          <p className="text-sm">
            Cards {state.entries[0] ? state.entries[0].page + 1 : 0}–
            {(state.entries.at(-1)?.page ?? -1) + 1} of {state.total}. Filters cover
            these 12 entries. Open a card to review or correct both sides.
          </p>
          <nav className="flex flex-wrap gap-2" aria-label="Saved-card pages">
            <button
              className={button}
              disabled={busy || page < 12}
              onClick={() => goToEntry(Math.max(0, Math.floor(page / 12) * 12 - 12))}
            >
              Previous cards
            </button>
            <button
              className={button}
              disabled={busy || Math.floor(page / 12) * 12 + 12 >= state.total}
              onClick={() => goToEntry(Math.floor(page / 12) * 12 + 12)}
            >
              Next cards
            </button>
          </nav>
          {state.item && matchingEntries.some(entry => entry.slotId === state.item?.slotId) && <button
            type="button" className={button} aria-expanded={toolbarCard === state.item.slotId}
            onClick={() => setToolbarCard(toolbarCard === state.item!.slotId ? null : state.item!.slotId)}>
            {toolbarCard === state.item.slotId ? "Close" : "Open"} card {state.page + 1} controls
          </button>}
          <div ref={setEditorHost} tabIndex={-1} />

          <div className="scan-toolbar-options">
            <div
              role="group"
              aria-label="Review layout"
              className="flex flex-wrap gap-2"
            >
              {(["focus", "list"] as const).map((value) => (
                <button
                  key={value}
                  className={layout === value ? primary : button}
                  aria-pressed={layout === value}
                  disabled={busy}
                  onClick={() => {
                    setLayout(value);
                    try {
                      localStorage.setItem(
                        `mtg-acquisition-review-layout:${userId}`,
                        value,
                      );
                    } catch {
                      /* Optional preference. */
                    }
                  }}
                >
                  {value === "focus" ? "1 column" : "2 columns"}
                </button>
              ))}
            </div>
            <div role="group" aria-label="Review mode" className="flex gap-2">
              {(["simple", "advanced"] as const).map((value) => (
                <button
                  key={value}
                  className={mode === value ? primary : button}
                  aria-pressed={mode === value}
                  onClick={() => {
                    setMode(value);
                    try {
                      localStorage.setItem(
                        `mtg-acquisition-review-mode:${userId}`,
                        value,
                      );
                    } catch {
                      /* Optional preference. */
                    }
                  }}
                >
                  {value === "simple" ? "Simple" : "Advanced"}
                </button>
              ))}
            </div>
            <label className="flex flex-wrap gap-3 items-center text-sm">
              Image size
              <input
                aria-label="Paired image size"
                type="range"
                min={200}
                max={440}
                step={20}
                value={imageHeight}
                onChange={(e) => {
                  const value = Number(e.target.value);
                  setImageHeight(value);
                  try {
                    localStorage.setItem(`mtg-paired-size:${userId}`, String(value));
                  } catch {
                    /* Optional view preference. */
                  }
                }}
              />
              <span>{imageHeight}px</span>
              <button
                className={button}
                disabled={imageHeight === 280}
                onClick={() => {
                  setImageHeight(280);
                  try {
                    localStorage.setItem(`mtg-paired-size:${userId}`, "280");
                  } catch {
                    /* Optional preference. */
                  }
                }}
              >
                Reset card size
              </button>
            </label>
          </div>

          <button
            className={primary}
            disabled={
              busy ||
              !!pending ||
              !storageReady ||
              !settled ||
              !checkedReviews.size
            }
            onClick={() => {
              const checked = [...checkedReviews.values()];
              void act({
                action: "confirm-many",
                reviews: checked.map((review) => ({
                  ...review.body,
                  requestKey: crypto.randomUUID(),
                })),
                clientDraftKeys: checked.map((review) => review.draftKey),
              });
            }}
          >
            Confirm {checkedReviews.size} checked items
          </button>
          <p className="text-sm">
            Check both scans and the printing for each item. This saves the
            checked reviews; add confirmed items to Inventory when ready.
          </p>
        </ScanGroup>
        {bulkCleanupEnabled && <ScanGroup label="Send to bulk">
          <BulkCleanup
            onPlan={setExcessPlan}
            actorId={userId}
            enabled={bulkCleanupEnabled}
            batchId={batchId}
            revision={progress.revision}
            refresh={refresh}
            blockedPhotos={blocked}
            draftsReady={storageReady && !pending && settled}
            canUsePhotos={(ids) =>
              storageReady && !pending && !ids.some((id) => blocked.has(id))
            }
            onInspect={(position) => {
              const index = state.positions.indexOf(position - 1);
              if (index >= 0) {
                setFilter("all");
                goToEntry(index);
              }
            }}
          />
        </ScanGroup>}
        <ScanGroup label="Pairing">
          <section className={panel} id="scan-pair-repair" tabIndex={-1}>
            <h3 className="font-semibold">Repair pairing</h3>
            <p className="text-sm my-3">
              Use the physical cards to verify the images. Unpair an incorrect pair
              first, then choose the two images that belong to one item. This never
              guesses from scan order.
            </p>
            <PairRepair
              state={state}
              batchId={batchId}
              disabled={busy || !!pending || !settled}
              onAction={act}
            />
          </section>
        </ScanGroup>
        <ScanGroup label="Inventory">
          <ActionRequirements items={requirements} label="Paired inventory requirements" action="add confirmed pairs" hideDone />
          <button
            className={primary}
            disabled={!actionRequirementsReady(requirements)}
            onClick={() => {
              setPreview({ id: Date.now(), all: true });
            }}
          >
            Add {state.confirmed} confirmed to Inventory
          </button>
          <section id="paired-inventory-addition">
            <AcquisitionCommitControls
              progress={progress}
              locations={locations}
              selected={selection}
              onSelect={setSelection}
              refresh={refresh}
              blockedPhotos={blocked}
              draftsReady={storageReady && !pending && settled}
              canUsePhotos={(ids) =>
                storageReady && !pending && !ids.some((id) => blocked.has(id))
              }
              previewRequest={preview}
            />
          </section>
        </ScanGroup>
        <ScanGroup label="Batch">
          <a
            className={button}
            href={`/imports/batches?q=${state.batchNumber}&view=all`}
          >
            Manage batch
          </a>
          <div id="scan-defaults" tabIndex={-1}>
            <AcquisitionBatchDefaults
              key={batchId}
              batchId={batchId}
              defaults={progress.defaults}
              revision={progress.defaultsRevision}
              openerChoices={openerChoices}
              refresh={() => void refresh()}
            />
          </div>
        </ScanGroup>
      </ScanToolbar>
      {error && <p role="alert">{error}</p>}
        <section aria-label="Saved cards" className={panel + " space-y-3"}>
          {!matchingEntries.length && <p>No cards in this view.</p>}
          <div className="scan-card-grid" data-columns={layout === "list" ? 2 : 1}>
            {matchingEntries.map((entry) => (
              <ScanCardWorkspace destination={tools === "Review" && state.item?.slotId === entry.slotId && toolbarCard === entry.slotId ? editorHost : null}
                key={`${entry.slotId}:${clearNonce}`}>
                <PairListEntry
                  batchId={batchId}
                  page={entry.page}
                  compact={layout === "list"}
                  canNext={matchingEntries.some(candidate => candidate.page > entry.page)}
                  draftKey={prefix + "draft:" + entry.slotId}
                  openerChoices={openerChoices}
                  disabled={busy || !!pending || !settled || !storageReady}
                  advanced={mode === "advanced"}
                  onDraft={scanDrafts}
                  onAction={(body, key, next) => act(body, key,
                    next ? matchingEntries.find(candidate => candidate.page > entry.page)?.page : undefined)}
                  onReady={registerReview}
                  defaults={progress.defaults}
                />
              </ScanCardWorkspace>
            ))}
          </div>
        </section>
    </div>
  );
}
function PairListEntry({
  batchId,
  page,
  compact,
  canNext,
  draftKey,
  openerChoices,
  disabled,
  advanced,
  onDraft,
  onAction,
  onReady,
  defaults,
}: {
  batchId: string;
  page: number;
  compact: boolean;
  canNext: boolean;
  draftKey: string;
  openerChoices: AcquisitionOpenerChoice[];
  disabled: boolean;
  advanced: boolean;
  onDraft: () => void;
  onAction: (
    body: object,
    draftKey?: string,
    next?: boolean,
  ) => Promise<boolean>;
  onReady: (id: string, review: CheckedReview | null) => void;
  defaults: Progress["defaults"];
}) {
  const target = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false),
    [state, setState] = useState<State | null>(null),
    [error, setError] = useState("");
  useEffect(() => {
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "200px" },
    );
    if (target.current) observer.observe(target.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const next = await call<State>(
          `/api/acquisition/${batchId}/paired?page=${page}&entry=1`,
          undefined,
          controller.signal,
        );
        if (controller.signal.aborted) return;
        setState(next);
        setError("");
        if (
          next.evidence.some((e) =>
            ["WAITING", "PENDING", "RUNNING"].includes(e.status),
          )
        )
          timer = setTimeout(load, 4000);
      } catch {
        if (!controller.signal.aborted) {
          setError("Could not load this item; reconnecting.");
          timer = setTimeout(load, 4000);
        }
      }
    }
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [visible, batchId, page]);
  return (
    <div ref={target} id={"paired-card-" + page} tabIndex={-1} className="min-w-0 min-h-40 scroll-mt-[var(--scan-toolbar-offset)]">
      <h4 className="font-semibold my-2">Card {page + 1}</h4>
      {state?.item ? (
        <PairItem
          state={{ ...state, defaults: defaults as State["defaults"] }}
          batchId={batchId}
          draftKey={draftKey}
          openerChoices={openerChoices}
          disabled={disabled}
          advanced={advanced}
          canNext={canNext}
          onDraft={onDraft}
          onAction={onAction}
          onReady={onReady}
          compact={compact}
        />
      ) : (
        <p role="status">{error || "Loading saved card…"}</p>
      )}
    </div>
  );
}
function TransportClear({
  busy,
  onConfirm,
}: {
  busy: boolean;
  onConfirm: (reason: string) => void;
}) {
  const [checked, setChecked] = useState(false),
    [reason, setReason] = useState("");
  return (
    <fieldset className="space-y-2">
      <legend className="font-semibold">Settle interrupted capture</legend>
      <p>
        Keep the cards with their scans. Pairing and recognition remain
        unresolved until you review them.
      </p>
      <label className="flex gap-2">
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => setChecked(e.target.checked)}
        />
        The helper has finished; I removed remaining cards and checked that the
        hopper and transport are clear.
      </label>
      <label className="block">
        What happened?
        <input
          className={input + " block w-full"}
          maxLength={500}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </label>
      <button
        className={button}
        disabled={busy || !checked || !reason.trim()}
        onClick={() => onConfirm(reason)}
      >
        Acknowledge clear transport
      </button>
    </fieldset>
  );
}
function PairItem({
  state,
  batchId,
  draftKey,
  disabled,
  openerChoices,
  onDraft,
  onAction,
  advanced,
  canNext,
  onReady,
  compact = false,
}: {
  state: State;
  batchId: string;
  draftKey: string;
  disabled: boolean;
  openerChoices: AcquisitionOpenerChoice[];
  onDraft: () => void;
  onAction: (
    body: object,
    draftKey?: string,
    next?: boolean,
  ) => Promise<boolean>;
  advanced: boolean;
  canNext: boolean;
  onReady?: (id: string, review: CheckedReview | null) => void;
  compact?: boolean;
}) {
  const item = state.item!;
  const savedReview = item.review as Partial<Draft> | null,
    defaults = state.defaults as Partial<Draft> | null;
  const initial = useMemo<Draft>(
    () => ({
      fingerprint: item.sourceFingerprint,
      revision: item.revision,
      front: null,
      back: null,
      stamp: item.saved?.profile === "ART" ? item.saved.stamp : "UNSTAMPED",
      artworkSide:
        item.saved?.profile === "ART" ? item.saved.artworkSide : "FRONT",
      language:
        savedReview?.language ??
        defaults?.language ??
        state.evidence.find((e) => e.suggestedChoice?.language)?.suggestedChoice
          ?.language ??
        "en",
      finish: savedReview?.finish ?? defaults?.finish ?? "NONFOIL",
      condition: savedReview?.condition ?? defaults?.condition ?? "",
      openerPlayerId:
        savedReview?.openerPlayerId ?? defaults?.openerPlayerId ?? null,
      photos: item.photos.map((p) => p.id),
    }),
    [item, defaults, savedReview, state.evidence],
  );
  const [draft, setDraft] = useState(initial),
    [ready, setReady] = useState(false),
    [stored, setStored] = useState(false),
    [checked, setChecked] = useState(false),
    [storageError, setStorageError] = useState("");
  const [editingSide, setEditingSide] = useState<string | null>(null);
  useEffect(() => {
    const timer = setTimeout(() => {
      try {
        const raw = localStorage.getItem(draftKey);
        if (raw) {
          setDraft(JSON.parse(raw));
          setStored(true);
        }
        setReady(true);
      } catch {
        setStorageError(
          "Cannot read saved corrections. Enable browser storage.",
        );
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [draftKey]);
  useEffect(() => {
    if (
      !ready ||
      stored ||
      (draft.revision === initial.revision &&
        draft.fingerprint === initial.fingerprint &&
        draft.finish === initial.finish &&
        draft.condition === initial.condition &&
        draft.language === initial.language &&
        draft.openerPlayerId === initial.openerPlayerId)
    )
      return;
    const timer = setTimeout(() => {
      setDraft(initial);
      setChecked(false);
    }, 0);
    return () => clearTimeout(timer);
  }, [
    ready,
    stored,
    draft.revision,
    draft.fingerprint,
    draft.finish,
    draft.condition,
    draft.language,
    draft.openerPlayerId,
    initial,
  ]);
  const stale =
    draft.fingerprint !== item.sourceFingerprint ||
    draft.revision !== item.revision;
  const tokenMode =
    draft.tokenMode ??
    (item.saved?.profile === "TOKEN"
      ? !item.saved.back
        ? "SINGLE_FRONT"
        : !item.saved.front
          ? "SINGLE_BACK"
          : "DOUBLE"
      : state.singleSidedSuggestion
        ? state.singleSidedSuggestion.tokenSide === "FRONT"
          ? "SINGLE_FRONT"
          : "SINGLE_BACK"
        : "DOUBLE");
  const reverse =
    draft.reverse ??
    (item.saved?.profile === "TOKEN" ? item.saved.reverse : undefined) ??
    state.singleSidedSuggestion?.reverse ??
    "OTHER_NON_TOKEN";
  function edit(next: Partial<Draft>) {
    // Freeze the visible printing as soon as the user edits. A subsequent crop
    // or rerun temporarily has no proposals; it must not erase that selection.
    const choice = (side: "FRONT" | "BACK") => {
      const existing = side === "FRONT" ? draft.front : draft.back;
      const saved =
        item.saved?.profile === "TOKEN"
          ? side === "FRONT"
            ? item.saved.front
            : item.saved.back
          : null;
      const evidence = state.evidence.find((e) => e.side === side);
      return (
        existing ??
        evidence?.choices.find(
          (c) => c.cardId === saved?.cardId && c.face === saved.face,
        ) ??
        evidence?.suggestedChoice ??
        null
      );
    };
    const value = {
      ...draft,
      front: state.profile === "TOKEN" ? choice("FRONT") : draft.front,
      back: state.profile === "TOKEN" ? choice("BACK") : draft.back,
      tokenMode,
      reverse,
      ...next,
    };
    try {
      localStorage.setItem(draftKey, JSON.stringify(value));
      setDraft(value);
      setStored(true);
      setChecked(false);
      onDraft();
    } catch {
      setStorageError(
        "Cannot save this correction. Enable browser storage before continuing.",
      );
    }
  }
  function discard() {
    try {
      localStorage.removeItem(draftKey);
      setDraft(initial);
      setStored(false);
      setChecked(false);
      onDraft();
    } catch {
      setStorageError("Cannot clear the saved correction.");
    }
  }
  const source = item.photos.find((p) => p.ready),
    stamp = source
      ? { photoId: source.id, digest: source.digest, revision: item.revision }
      : null;
  const options = (side: string) =>
    state.evidence.find((e) => e.side === side)?.choices ?? [];
  const selectedTokenFace = (side: "FRONT" | "BACK") => {
    const selected = side === "FRONT" ? draft.front : draft.back;
    const saved =
      item.saved?.profile === "TOKEN"
        ? side === "FRONT"
          ? item.saved.front
          : item.saved.back
        : null;
    const face =
      selected ??
      saved ??
      state.evidence.find((e) => e.side === side)?.suggestedChoice;
    return face ? { cardId: face.cardId, face: face.face } : null;
  };
  const tokenDecision = () => ({
    profile: "TOKEN" as const,
    front: tokenMode === "SINGLE_BACK" ? null : selectedTokenFace("FRONT"),
    back: tokenMode === "SINGLE_FRONT" ? null : selectedTokenFace("BACK"),
    ...(tokenMode !== "DOUBLE" ? { reverse } : {}),
  });
  const token = tokenDecision(),
    artId =
      draft.front?.cardId ??
      (item.saved?.profile === "ART" ? item.saved.cardId : null),
    valid =
      state.profile === "TOKEN"
        ? tokenMode === "DOUBLE"
          ? token.front && token.back
          : token.front || token.back
        : artId;
  const attributesValid =
    draft.finish !== "UNKNOWN" &&
    !!draft.condition &&
    draft.language.trim().length >= 2;
  const decision =
    state.profile === "TOKEN"
      ? token
      : {
          profile: "ART",
          cardId: artId,
          artworkSide: draft.artworkSide,
          stamp: draft.stamp,
        };
  const submission = JSON.stringify({
    slotId: item.slotId,
    revision: item.revision,
    sourceFingerprint: item.sourceFingerprint,
    decision,
    attributes: {
      language: draft.language,
      finish: draft.finish,
      condition: draft.condition,
      openerPlayerId: draft.openerPlayerId,
    },
  });
  const canConfirm =
    !disabled &&
    ready &&
    checked &&
    !stale &&
    !!valid &&
    attributesValid &&
    !editingSide &&
    !!item.sourceFingerprint &&
    !storageError &&
    !item.committed &&
    !item.ignored;
  useEffect(() => {
    onReady?.(
      item.slotId,
      canConfirm ? { body: JSON.parse(submission), draftKey } : null,
    );
    return () => onReady?.(item.slotId, null);
  }, [item.slotId, canConfirm, submission, draftKey, onReady]);
  function confirm(next: boolean) {
    void onAction(
      {
        action: "confirm",
        requestKey: crypto.randomUUID(),
        slotId: item.slotId,
        revision: item.revision,
        sourceFingerprint: item.sourceFingerprint,
        decision: decision as PairedDecision,
        attributes: {
          language: draft.language,
          finish: draft.finish,
          condition: draft.condition,
          openerPlayerId: draft.openerPlayerId,
        },
      },
      draftKey,
      next,
    );
  }
  return (
    <section className={panel + " space-y-3"} aria-label="Review both sides">
      <div className="flex flex-wrap justify-between gap-3">
        <h3 className="font-semibold">
          {item.committed
            ? "Saved to Inventory"
            : item.ignored
              ? "Set aside"
              : item.saved
                ? "Confirmed physical item"
                : "Review physical item"}
        </h3>
        {stored && (
          <button className={button} onClick={discard}>
            Discard unsaved changes
          </button>
        )}
      </div>
      {item.problem && (
        <p role="alert">
          Pairing: {item.problem} Use Repair pairing below, or set this item
          aside and rescan both sides in a new batch.
        </p>
      )}
      {stored && stale && (
        <p role="alert">
          The source or saved review changed. Your draft is preserved. Discard
          it and review the current images before confirming.
        </p>
      )}
      {storageError && <p role="alert">{storageError}</p>}
      {state.profile === "TOKEN" && (
        <div className="flex flex-wrap gap-3 items-end">
          <label>
            Token sides
            <select
              className={input + " block"}
              value={tokenMode}
              disabled={
                disabled || stale || item.committed || item.ignored || !ready
              }
              onChange={(e) =>
                edit({ tokenMode: e.target.value as Draft["tokenMode"] })
              }
            >
              <option value="DOUBLE">Two token faces</option>
              <option value="SINGLE_FRONT">
                Single-sided · token on scan 1
              </option>
              <option value="SINGLE_BACK">
                Single-sided · token on scan 2
              </option>
            </select>
          </label>
          {tokenMode !== "DOUBLE" && (
            <label>
              Other side
              <select
                className={input + " block"}
                value={reverse}
                disabled={
                  disabled || stale || item.committed || item.ignored || !ready
                }
                onChange={(e) =>
                  edit({ reverse: e.target.value as TokenReverse })
                }
              >
                <option value="MARKETING">Marketing / advertising</option>
                <option value="CARD_BACK">Standard Magic card back</option>
                <option value="OTHER_NON_TOKEN">
                  Other verified non-token reverse
                </option>
              </select>
            </label>
          )}
          {!item.saved && !stored && state.singleSidedSuggestion && (
            <p role="status" className="text-sm">
              Automatically detected{" "}
              {state.singleSidedSuggestion.reverse === "MARKETING"
                ? "marketing material"
                : "a standard card back"}{" "}
              on scan{" "}
              {state.singleSidedSuggestion.tokenSide === "FRONT" ? 2 : 1}.
              Single-sided token selected; check both images and the token
              printing before confirming.
            </p>
          )}
        </div>
      )}
      <div
        className={
          "grid grid-cols-1 gap-4" + (compact ? "" : " md:grid-cols-2")
        }
      >
        {["FRONT", "BACK"].map((side, index) => {
          const photo =
            item.photos.find((p) => p.side === side) ??
            (item.photos.length === 1 && index === 0 ? item.photos[0] : null);
          const savedFace =
            item.saved?.profile === "TOKEN"
              ? index === 0
                ? item.saved.front
                : item.saved.back
              : null;
          const chosen =
            state.profile === "TOKEN"
              ? ((index === 0 ? draft.front : draft.back) ??
                options(side).find(
                  (c) =>
                    c.cardId === savedFace?.cardId && c.face === savedFace.face,
                ) ??
                state.evidence.find((e) => e.side === side)?.suggestedChoice)
              : (draft.front ??
                state.evidence
                  .flatMap((e) => e.choices)
                  .find(
                    (c) =>
                      c.cardId ===
                      (item.saved?.profile === "ART"
                        ? item.saved.cardId
                        : null),
                  ));
          const nonTokenSide =
            state.profile === "TOKEN" &&
            ((tokenMode === "SINGLE_FRONT" && index === 1) ||
              (tokenMode === "SINGLE_BACK" && index === 0));
          const reference = nonTokenSide
            ? null
            : state.profile === "TOKEN" || side === draft.artworkSide
              ? chosen?.imageUri
              : chosen?.backImageUri;
          return (
            <div key={side} className="min-w-0 space-y-2">
              <h4 className="font-semibold">
                Scan {index + 1}
                {photo?.side === "UNKNOWN" ? " · side unknown" : ""}
              </h4>
              <div className="grid grid-cols-2 gap-2">
                <div
                  className="flex justify-center rounded bg-black/10"
                  style={{ height: "var(--paired-image-height)" }}
                >
                  {photo?.ready ? (
                    <a
                      href={`/api/acquisition/${batchId}/photos/${photo.id}`}
                      target="_blank"
                      rel="noreferrer"
                      className="flex justify-center w-full"
                    >
                      <img
                        alt={`Scanned side ${index + 1}`}
                        className="object-contain max-h-full max-w-full"
                        src={`/api/acquisition/${batchId}/photos/${photo.id}?preview=1`}
                        onError={(e) => {
                          const img = e.currentTarget;
                          if (img.src.endsWith("?preview=1"))
                            img.src = `/api/acquisition/${batchId}/photos/${photo.id}`;
                        }}
                      />
                    </a>
                  ) : (
                    <p className="self-center">
                      {photo?.purged
                        ? "Original retention ended"
                        : "Waiting for this side"}
                    </p>
                  )}
                </div>
                <div
                  className="flex justify-center items-center rounded bg-black/10"
                  style={{ height: "var(--paired-image-height)" }}
                >
                  {reference ? (
                    <a
                      href={reference}
                      target="_blank"
                      rel="noreferrer"
                      className="flex justify-center w-full h-full"
                    >
                      <img
                        alt={`Selected reference side ${index + 1}`}
                        src={reference}
                        className="object-contain max-h-full max-w-full"
                      />
                    </a>
                  ) : (
                    <p className="text-sm p-2">
                      {nonTokenSide
                        ? reverse === "MARKETING"
                          ? "Advertising reverse"
                          : "Non-token reverse"
                        : "Choose a printing to compare"}
                    </p>
                  )}
                </div>
              </div>
              {state.profile === "TOKEN" &&
              !(tokenMode === "SINGLE_FRONT" && index === 1) &&
              !(tokenMode === "SINGLE_BACK" && index === 0) ? (
                <CatalogPicker
                  batchId={batchId}
                  label={`Token face ${index + 1}`}
                  choices={options(side)}
                  value={
                    (index === 0 ? draft.front : draft.back) ??
                    (item.saved?.profile === "TOKEN"
                      ? null
                      : (state.evidence.find((e) => e.side === side)
                          ?.suggestedChoice ?? null))
                  }
                  saved={
                    item.saved?.profile === "TOKEN"
                      ? index === 0
                        ? item.saved.front
                        : item.saved.back
                      : null
                  }
                  disabled={
                    disabled ||
                    stale ||
                    item.committed ||
                    item.ignored ||
                    !ready
                  }
                  onChange={(choice) =>
                    edit({
                      ...(index === 0 ? { front: choice } : { back: choice }),
                      ...(choice.language ? { language: choice.language } : {}),
                    })
                  }
                />
              ) : state.profile === "TOKEN" ? (
                <p className="text-sm">
                  {reverse === "MARKETING"
                    ? "Marketing / advertising reverse"
                    : reverse === "CARD_BACK"
                      ? "Standard Magic card back"
                      : "Verified non-token reverse"}{" "}
                  · retained as source evidence; adds no token face.
                </p>
              ) : null}
              {advanced &&
                state.evidence.find((e) => e.side === side)?.record &&
                photo?.ready &&
                (() => {
                  const record = state.evidence.find(
                    (e) => e.side === side,
                  )!.record!;
                  return (
                    <details className="min-w-0">
                      <summary className="cursor-pointer">
                        Scan {index + 1} · Recognition and image inspection
                      </summary>
                      <AcquisitionScanImage
                        src={`/api/acquisition/${batchId}/photos/${photo.id}`}
                        evidence={record.evidence}
                        active
                        position={item.position}
                      />
                      <AcquisitionEvidenceFields
                        evidence={record.evidence}
                        selected={
                          chosen
                            ? {
                                ...chosen,
                                id: chosen.cardId,
                                lang: chosen.language,
                              }
                            : record.printing
                        }
                        status={record.recognitionStatus}
                        reasons={
                          record.suggestions.find(
                            (s) => s.printing.id === chosen?.cardId,
                          )?.reasons ?? []
                        }
                      />
                      <AcquisitionPrintingDetails
                        src={`/api/acquisition/${batchId}/photos/${photo.id}`}
                        evidence={record.evidence}
                        selected={
                          chosen
                            ? {
                                ...chosen,
                                id: chosen.cardId,
                                lang: chosen.language,
                              }
                            : record.printing
                        }
                      />
                      {!item.committed && !item.ignored && (
                        <>
                          <button
                            className={button}
                            disabled={disabled || stale}
                            onClick={() => {
                              edit({});
                              setEditingSide(side);
                            }}
                          >
                            Edit card boundary
                          </button>
                          {editingSide === side && (
                            <AcquisitionCardRegionEditor
                              src={`/api/acquisition/${batchId}/photos/${photo.id}`}
                              record={record}
                              latestRevision={item.revision}
                              busy={disabled}
                              suggestedRegion={
                                record.evidence?.scannerLayout?.region ??
                                acquisitionReferenceBoundary(
                                  record.evidence?.printing,
                                  chosen?.cardId,
                                )
                              }
                              suggestedSource={
                                record.evidence?.scannerLayout?.region
                                  ? "scanner"
                                  : "reference"
                              }
                              cancel={() => setEditingSide(null)}
                              apply={async (region, revision, requestKey) => {
                                const saved = await onAction(
                                  {
                                    action: "region",
                                    photoId: photo.id,
                                    revision,
                                    requestKey,
                                    region,
                                  },
                                  draftKey,
                                );
                                if (!saved)
                                  throw Error(
                                    "Boundary request was not acknowledged. Retry the saved request above before continuing.",
                                  );
                              }}
                            />
                          )}
                          {record.scannerLayout && (
                            <div className="my-2 flex flex-wrap gap-2">
                              {record.scannerLayout.canSave && (
                                <button
                                  className={button}
                                  disabled={disabled || stale || !!editingSide}
                                  onClick={() =>
                                    void onAction({
                                      action: "scanner-layout",
                                      photoId: photo.id,
                                      revision: item.revision,
                                      requestKey: crypto.randomUUID(),
                                      reset: false,
                                    })
                                  }
                                >
                                  Reuse outline for future scans
                                </button>
                              )}
                              {record.scannerLayout.saved && (
                                <button
                                  className={button}
                                  disabled={disabled || stale || !!editingSide}
                                  onClick={() =>
                                    void onAction({
                                      action: "scanner-layout",
                                      photoId: photo.id,
                                      revision: item.revision,
                                      requestKey: crypto.randomUUID(),
                                      reset: true,
                                    })
                                  }
                                >
                                  Remove saved scanner layout
                                </button>
                              )}
                            </div>
                          )}
                        </>
                      )}
                    </details>
                  );
                })()}
            </div>
          );
        })}
      </div>
      {state.profile === "ART" && (
        <div className="grid md:grid-cols-3 gap-3">
          <CatalogPicker
            batchId={batchId}
            label="Art-series printing"
            choices={state.evidence.flatMap((e) => e.choices)}
            value={draft.front}
            saved={
              item.saved?.profile === "ART"
                ? { cardId: item.saved.cardId, face: 0 }
                : null
            }
            disabled={
              disabled || stale || item.committed || item.ignored || !ready
            }
            onChange={(front) => edit({ front })}
          />
          <label>
            Stamp
            <select
              className={input + " block w-full"}
              value={draft.stamp}
              disabled={disabled || item.committed || stale}
              onChange={(e) => edit({ stamp: e.target.value as ArtStamp })}
            >
              {artStampSchema.options.map((s) => (
                <option key={s} value={s}>
                  {s.toLowerCase().replaceAll("_", " ")}
                </option>
              ))}
            </select>
          </label>
          <label>
            Artwork is on
            <select
              className={input + " block w-full"}
              value={draft.artworkSide}
              disabled={disabled || item.committed || stale}
              onChange={(e) =>
                edit({ artworkSide: e.target.value as "FRONT" | "BACK" })
              }
            >
              <option value="FRONT">Scan 1</option>
              <option value="BACK">Scan 2</option>
            </select>
          </label>
        </div>
      )}
      {!item.committed && !item.ignored && (
        <>
          <div className="flex flex-wrap gap-3">
            <label>
              Language
              <input
                className={input + " block w-24"}
                value={draft.language}
                maxLength={20}
                disabled={disabled || stale}
                onChange={(e) => edit({ language: e.target.value })}
              />
            </label>
            <label>
              Finish
              <select
                className={input + " block"}
                value={draft.finish}
                disabled={disabled || stale}
                onChange={(e) =>
                  edit({ finish: e.target.value as Draft["finish"] })
                }
              >
                {["UNKNOWN", "NONFOIL", "FOIL", "ETCHED"].map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            </label>
            <label>
              Condition
              <select
                className={input + " block"}
                value={draft.condition}
                disabled={disabled || stale}
                onChange={(e) =>
                  edit({ condition: e.target.value as Draft["condition"] })
                }
              >
                {["", "NM", "LP", "MP", "HP", "DMG"].map((v) => (
                  <option key={v} value={v}>
                    {v || "Choose condition"}
                  </option>
                ))}
              </select>
            </label>
            <label className="min-w-0 max-w-full">
              Original opener
              <select
                className={input + " block max-w-full"}
                value={draft.openerPlayerId ?? ""}
                disabled={disabled || stale}
                onChange={(e) =>
                  edit({ openerPlayerId: e.target.value || null })
                }
              >
                <option value="">Unknown</option>
                {openerChoices.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.displayName}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              checked={checked}
              disabled={disabled || stale || !item.sourceFingerprint}
              onChange={(e) => {
                if (e.target.checked) edit({});
                setChecked(e.target.checked);
              }}
            />
            I checked both images against this one physical item and the
            selected printing
            {state.profile === "TOKEN"
              ? tokenMode === "DOUBLE"
                ? "s"
                : ""
              : " and stamp"}
            .
          </label>
          <button
            className={primary}
            disabled={
              disabled ||
              !ready ||
              !checked ||
              stale ||
              !valid ||
              !attributesValid ||
              !!editingSide ||
              !item.sourceFingerprint ||
              !!storageError
            }
            onClick={() => confirm(false)}
          >
            Confirm physical item
          </button>
          <button
            className={primary + " ml-2"}
            disabled={
              disabled ||
              !ready ||
              !checked ||
              stale ||
              !valid ||
              !attributesValid ||
              !!editingSide ||
              !item.sourceFingerprint ||
              !!storageError ||
              !canNext
            }
            onClick={() => confirm(true)}
          >
            Confirm and next
          </button>
        </>
      )}
      {!item.committed && stamp && (
        <div role="group" aria-label="Paired card actions">
          <div className="flex flex-wrap gap-2 mt-3">
            {!item.ignored && (
              <button
                className={button}
                disabled={disabled || stale || !!editingSide}
                onClick={() =>
                  void onAction(
                    {
                      action: "rerun",
                      source: stamp,
                      requestKey: crypto.randomUUID(),
                    },
                    stored ? draftKey : undefined,
                  )
                }
              >
                Recheck both sides
              </button>
            )}
            <button
              className={button}
              disabled={disabled || stored}
              onClick={() =>
                void onAction({
                  action: item.ignored ? "restore" : "ignore",
                  source: stamp,
                  requestKey: crypto.randomUUID(),
                })
              }
            >
              {item.ignored ? "Restore item" : "Set aside / rescan both sides"}
            </button>
            {!item.ignored && (
              <>
                <button
                  className={button}
                  disabled={disabled || stored || !item.saved}
                  onClick={() =>
                    void onAction({
                      action: "pending",
                      source: stamp,
                      requestKey: crypto.randomUUID(),
                    })
                  }
                >
                  Reopen confirmation
                </button>
                <button
                  className={button}
                  disabled={disabled || stored || item.photos.length !== 2}
                  onClick={() =>
                    void onAction({
                      action: "unpair",
                      source: stamp,
                      requestKey: crypto.randomUUID(),
                    })
                  }
                >
                  Unpair these images
                </button>
              </>
            )}
          </div>
          <p className="text-sm mt-2">
            Rechecking reads both current source images again. Saved printing
            choices, boundaries and Inventory are kept. Set aside keeps the
            originals and removes this item from Inventory addition. To retake,
            scan both sides in a new explicit batch; old and new halves are
            never mixed automatically.
          </p>
        </div>
      )}
    </section>
  );
}
function CatalogPicker({
  batchId,
  label,
  choices,
  value,
  saved,
  disabled,
  onChange,
}: {
  batchId: string;
  label: string;
  choices: Choice[];
  value: Choice | null;
  saved: { cardId: string; face: number } | null;
  disabled: boolean;
  onChange: (c: Choice) => void;
}) {
  const [query, setQuery] = useState(""),
    [results, setResults] = useState<Choice[]>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  const [setCode, setSetCode] = useState(""),
    [collector, setCollector] = useState(""),
    [language, setLanguage] = useState("");
  const all = [
    ...new Map(
      [...choices, ...results, ...(value ? [value] : [])].map((c) => [
        c.cardId + ":" + c.face,
        c,
      ]),
    ).values(),
  ];
  const chosen =
    value ??
    all.find((c) => c.cardId === saved?.cardId && c.face === saved.face) ??
    null;
  return (
    <fieldset className="min-w-0 space-y-2" disabled={disabled}>
      <legend className="font-semibold">{label}</legend>
      <select
        className={input + " w-full"}
        value={chosen ? chosen.cardId + ":" + chosen.face : ""}
        onChange={(e) => {
          const c = all.find((c) => c.cardId + ":" + c.face === e.target.value);
          if (c) onChange(c);
        }}
      >
        <option value="">
          {saved && !chosen
            ? "Saved printing · search to change"
            : "Choose a printing"}
        </option>
        {all.map((c) => (
          <option key={c.cardId + ":" + c.face} value={c.cardId + ":" + c.face}>
            {c.name} · {c.setCode.toUpperCase()} #{c.collectorNumber} ·{" "}
            {c.language ?? "unknown language"}
          </option>
        ))}
      </select>
      <form
        className="flex gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError("");
          try {
            setResults(
              (
                await call<{ choices: Choice[] }>(
                  `/api/acquisition/${batchId}/paired?${new URLSearchParams({ query, set: setCode, collector, language })}`,
                )
              ).choices,
            );
          } catch (e) {
            setError((e as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <input
          aria-label={`Search ${label}`}
          className={input + " min-w-0 flex-1"}
          placeholder="Name, set or collector number"
          value={query}
          maxLength={120}
          onChange={(e) => setQuery(e.target.value)}
        />
        <button
          className={button}
          disabled={
            busy ||
            (query.trim().length < 2 && !setCode.trim() && !collector.trim())
          }
        >
          Find printing
        </button>
      </form>
      <details className="text-sm">
        <summary className="cursor-pointer">Printing filters</summary>
        <div className="grid sm:grid-cols-3 gap-2 mt-2">
          <label>
            Set code
            <input
              className={input + " block w-full"}
              value={setCode}
              maxLength={12}
              onChange={(e) => setSetCode(e.target.value)}
            />
          </label>
          <label>
            Collector number
            <input
              className={input + " block w-full"}
              value={collector}
              maxLength={30}
              onChange={(e) => setCollector(e.target.value)}
            />
          </label>
          <label>
            Printing language
            <input
              className={input + " block w-full"}
              value={language}
              maxLength={20}
              onChange={(e) => setLanguage(e.target.value)}
              placeholder="en"
            />
          </label>
        </div>
      </details>
      {error && <p role="alert">{error}</p>}
    </fieldset>
  );
}
function PairRepair({
  state,
  batchId,
  disabled,
  onAction,
}: {
  state: State;
  batchId: string;
  disabled: boolean;
  onAction: (body: object) => Promise<boolean>;
}) {
  const [front, setFront] = useState(""),
    [back, setBack] = useState(""),
    [reason, setReason] = useState(""),
    [checked, setChecked] = useState(false);
  const source = (id: string) =>
    state.repairSources.find((p) => p.photoId === id);
  return (
    <fieldset disabled={disabled} className="space-y-3">
      <div className="grid md:grid-cols-2 gap-4">
        {[
          { label: "First source", id: front, set: setFront },
          { label: "Second source", id: back, set: setBack },
        ].map((field) => (
          <div key={field.label}>
            <label>
              {field.label}
              <select
                className={input + " block w-full"}
                value={field.id}
                onChange={(e) => {
                  field.set(e.target.value);
                  setChecked(false);
                }}
              >
                <option value="">Choose image</option>
                {state.repairSources.map((p) => (
                  <option key={p.photoId} value={p.photoId}>
                    Entry {p.position + 1} · {p.side} · {p.photoId.slice(0, 8)}
                  </option>
                ))}
              </select>
            </label>
            {field.id && (
              <img
                alt={field.label}
                src={`/api/acquisition/${batchId}/photos/${field.id}`}
                className="h-48 w-full object-contain"
              />
            )}
          </div>
        ))}
      </div>
      <label className="flex gap-2">
        <input
          type="checkbox"
          checked={checked}
          onChange={(e) => setChecked(e.target.checked)}
        />
        These two images are opposite sides of the same physical item.
      </label>
      <label className="block">
        Reason for repair
        <input
          className={input + " block w-full"}
          maxLength={500}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </label>
      <button
        className={button}
        disabled={
          !checked ||
          !reason.trim() ||
          !source(front) ||
          !source(back) ||
          front === back
        }
        onClick={() => {
          const stamp = (id: string) => {
            const p = source(id)!;
            return {
              photoId: p.photoId,
              digest: p.digest,
              revision: p.revision,
            };
          };
          void onAction({
            action: "link",
            requestKey: crypto.randomUUID(),
            front: stamp(front),
            back: stamp(back),
            reason,
            samePhysicalItem: true,
          });
        }}
      >
        Pair these two images
      </button>
    </fieldset>
  );
}
