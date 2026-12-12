"use client";

import { CardNameSearch } from "./CardNameSearch";
import { usePrintingSearch } from "./PrintingSearch";

import { useMemo, useRef, useState, useTransition } from "react";
import { DeckSection, FoilStatus } from "@prisma/client";
import { SubmitButton } from "@/components/feedback/SubmitButton";
import { SetSymbol } from "@/components/mtg/CardSymbols";
import { deckSectionLabel, deckSections } from "@/lib/decks";
import type {
  DeckImportResolution,
  DeckImportResolutionPolicy,
  DeckImportReviewLine,
  DeckImportStatus,
} from "@/lib/deck-import";
import type {
  DeckCardSearchResult,
} from "@/lib/deck-search";
import { commitDeckImport } from "@/app/decks/actions";
import {
  cn,
  filterFieldClass,
  filterInputClass,
  filterSelectClass,
  filterTextareaClass,
} from "@/components/filterStyles";

const statusLabel: Record<DeckImportStatus, string> = {
  RESOLVED_EXACT_PRINTING: "Exact printing selected",
  RESOLVED_OWNED_PRINTING: "Owned printing selected",
  RESOLVED_CHEAPEST_PRINTING: "Cheapest printing selected",
  MANUALLY_SELECTED: "Manually selected",
  NEEDS_REVIEW: "Needs review",
  AMBIGUOUS: "Ambiguous",
  NOT_FOUND: "Not found",
  PARSE_WARNING: "Parse warning",
  PARSE_ERROR: "Could not parse",
  SKIPPED: "Skipped",
  ERROR: "Error",
};

const resolvedStatuses: DeckImportStatus[] = [
  "RESOLVED_EXACT_PRINTING",
  "RESOLVED_OWNED_PRINTING",
  "RESOLVED_CHEAPEST_PRINTING",
  "MANUALLY_SELECTED",
];

type ResolveProgress = {
  total: number;
  completed: number;
  resolved: number;
  needsReview: number;
  currentLine: number | null;
  currentName: string;
};

const RESOLUTION_BATCH_SIZE = 20;

const emptyProgress: ResolveProgress = {
  total: 0,
  completed: 0,
  resolved: 0,
  needsReview: 0,
  currentLine: null,
  currentName: "",
};

function lineQuantity(line: Pick<DeckImportReviewLine, "quantity">) {
  return line.quantity ?? 0;
}

function summarize(
  lines: DeckImportReviewLine[],
  skipped: DeckImportReviewLine[],
) {
  const resolved = lines.filter((line) =>
    resolvedStatuses.includes(line.resolutionStatus),
  );
  const unresolved = lines.filter((line) => !line.selectedCardId);
  const excluded = lines.filter((line) => !line.included);
  const ready = lines.filter((line) => line.included && line.selectedCardId);
  const sectionTotals = deckSections.reduce(
    (totals, section) => ({
      ...totals,
      [section]: lines
        .filter((line) => line.section === section)
        .reduce((total, line) => total + lineQuantity(line), 0),
    }),
    {} as Record<DeckSection, number>,
  );
  return {
    totalPastedLines: lines.length + skipped.length,
    parsedCardLines: lines.length,
    totalCardQuantityParsed: lines
      .filter(
        (line) =>
          line.section !== DeckSection.SIDEBOARD &&
          line.section !== DeckSection.MAYBEBOARD,
      )
      .reduce((total, line) => total + lineQuantity(line), 0),
    sectionTotals,
    resolved: resolved.length,
    resolvedTotalQuantity: resolved.reduce(
      (total, line) => total + lineQuantity(line),
      0,
    ),
    unresolvedRows: unresolved.length,
    unresolvedTotalQuantity: unresolved.reduce(
      (total, line) => total + lineQuantity(line),
      0,
    ),
    ownedMatches: lines.filter(
      (line) => line.resolutionStatus === "RESOLVED_OWNED_PRINTING",
    ).length,
    cheapestSelections: lines.filter(
      (line) => line.resolutionStatus === "RESOLVED_CHEAPEST_PRINTING",
    ).length,
    manualSelections: lines.filter(
      (line) => line.resolutionStatus === "MANUALLY_SELECTED",
    ).length,
    needsReview: lines.filter(
      (line) =>
        line.resolutionStatus === "NEEDS_REVIEW" ||
        line.resolutionStatus === "AMBIGUOUS",
    ).length,
    notFound: lines.filter((line) => line.resolutionStatus === "NOT_FOUND")
      .length,
    parseErrors: lines.filter((line) => line.resolutionStatus === "PARSE_ERROR")
      .length,
    excluded: excluded.length,
    excludedTotalQuantity: excluded.reduce(
      (total, line) => total + lineQuantity(line),
      0,
    ),
    readyToCommit: ready.length,
    readyToCommitTotalQuantity: ready.reduce(
      (total, line) => total + lineQuantity(line),
      0,
    ),
    unresolvedIncluded: lines.filter(
      (line) => line.included && !line.selectedCardId,
    ).length,
    physicalCopies: lines
      .filter((line) => line.included && line.selectedCardId)
      .reduce(
        (total, line) =>
          total +
          Math.min(lineQuantity(line), Math.max(0, line.physicalQuantity ?? 0)),
        0,
      ),
    warnings: lines.filter((line) => line.warnings.length > 0).length,
    skipped: skipped.length,
  };
}

export function DeckImportPanel({
  deckId,
  inventoryCommitmentEnabled = true,
  cardSearchEndpoint = "/api/decks/card-search",
  commanderDeck = false,
}: {
  deckId: string;
  inventoryCommitmentEnabled?: boolean;
  cardSearchEndpoint?: string;
  commanderDeck?: boolean;
}) {
  const [text, setText] = useState("");
  const [reviewSource, setReviewSource] = useState("");
  const [lines, setLines] = useState<DeckImportReviewLine[]>([]);
  const [skippedLines, setSkippedLines] = useState<DeckImportReviewLine[]>([]);
  const [loading, setLoading] = useState(false);
  const [resolving, setResolving] = useState(false);
  const [error, setError] = useState("");
  const [mode, setMode] = useState("merge");
  const [resolutionPolicy, setResolutionPolicy] =
    useState<DeckImportResolutionPolicy>("owned-then-cheapest");
  const [resolveProgress, setResolveProgress] =
    useState<ResolveProgress>(emptyProgress);
  const [commitError, setCommitError] = useState("");
  const [committing, startCommit] = useTransition();
  const commitPending = useRef(false);

  async function fetchDecklistResolution(
    mode: "parse" | "resolve" | "resolve-lines",
    options: { lines?: DeckImportReviewLine[] } = {},
  ) {
    const res = await fetch("/api/decks/import/resolve", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        text,
        mode,
        policy: resolutionPolicy,
        lines: options.lines,
        deckId,
      }),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      throw new Error(
        body && typeof body.error === "string"
          ? body.error
          : "Decklist resolution failed.",
      );
    }
    return body as DeckImportResolution;
  }

  function mergeResolvedLines(nextLines: DeckImportReviewLine[]) {
    setLines((current) => {
      const byId = new Map(nextLines.map((line) => [line.id, line]));
      return current.map((line) => byId.get(line.id) ?? line);
    });
  }

  function canAutoResolve(line: DeckImportReviewLine) {
    return Boolean(line.parsedName && line.resolutionStatus !== "PARSE_ERROR");
  }

  function waitForReviewPaint() {
    return new Promise<void>((resolve) => {
      requestAnimationFrame(() => resolve());
    });
  }

  async function resolveLinesWithProgress(inputLines: DeckImportReviewLine[]) {
    const resolvableLines = inputLines.filter(canAutoResolve);
    setResolveProgress({
      ...emptyProgress,
      total: resolvableLines.length,
    });
    setResolving(true);
    for (
      let offset = 0;
      offset < resolvableLines.length;
      offset += RESOLUTION_BATCH_SIZE
    ) {
      const batch = resolvableLines.slice(
        offset,
        offset + RESOLUTION_BATCH_SIZE,
      );
      const firstLine = batch[0];
      setResolveProgress((current) => ({
        ...current,
        currentLine: firstLine?.lineNumber ?? null,
        currentName: `${batch.length} card ${batch.length === 1 ? "entry" : "entries"}`,
      }));
      const resolution = await fetchDecklistResolution("resolve-lines", {
        lines: batch,
      });
      mergeResolvedLines(resolution.lines);
      const resolvedCount = resolution.lines.filter((resolvedLine) =>
        resolvedStatuses.includes(resolvedLine.resolutionStatus),
      ).length;
      setResolveProgress((current) => ({
        ...current,
        completed: current.completed + resolution.lines.length,
        resolved: current.resolved + resolvedCount,
        needsReview:
          current.needsReview + resolution.lines.length - resolvedCount,
        currentLine: null,
        currentName: "",
      }));
    }
    setResolving(false);
  }

  async function resolveDecklist() {
    let parsedReviewAvailable = false;
    setLoading(true);
    setResolving(false);
    setResolveProgress(emptyProgress);
    setError("");
    setCommitError("");
    setLines([]);
    setSkippedLines([]);
    try {
      const parsed = await fetchDecklistResolution("parse");
      setLines(parsed.lines);
      setReviewSource(text);
      setSkippedLines(parsed.skippedLines ?? []);
      parsedReviewAvailable =
        parsed.lines.length > 0 || (parsed.skippedLines ?? []).length > 0;
      setLoading(false);
      await waitForReviewPaint();

      await resolveLinesWithProgress(parsed.lines);
    } catch (e) {
      const message =
        e instanceof Error ? e.message : "Decklist resolution failed.";
      setError(
        parsedReviewAvailable
          ? `${message} Parsed review is still available; resolve unresolved rows manually.`
          : message,
      );
    } finally {
      setLoading(false);
      setResolving(false);
    }
  }

  async function resolveUnresolvedLines() {
    setError("");
    setCommitError("");
    try {
      await resolveLinesWithProgress(
        lines.filter((line) => line.included && !line.selectedCardId),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Decklist resolution failed.");
    } finally {
      setResolving(false);
    }
  }

  const summary = useMemo(
    () => summarize(lines, skippedLines),
    [lines, skippedLines],
  );
  const reviewStale = lines.length > 0 && text !== reviewSource;
  const pastedUrl = /^https?:\/\/\S+$/i.test(text.trim());
  const commanders = lines.filter(
    (line) => line.included && line.section === DeckSection.COMMANDER,
  );
  const progressPercent =
    resolveProgress.total > 0
      ? Math.round((resolveProgress.completed / resolveProgress.total) * 100)
      : 0;
  const linesJson = useMemo(
    () =>
      JSON.stringify(
        lines.map((line) => ({
          id: line.id,
          lineNumber: line.lineNumber,
          rawLine: line.rawLine,
          cardId: line.selectedCardId,
          quantity: line.quantity,
          section: line.section,
          included: line.included,
          physicalQuantity: line.physicalQuantity,
          physicalFoilStatus: line.physicalFoilStatus,
          physicalCondition: line.physicalCondition,
          physicalLanguage: line.physicalLanguage,
          notes: `Imported from line ${line.lineNumber}: ${line.rawLine}`,
        })),
      ),
    [lines],
  );

  function updateLine(
    id: string,
    updater: (line: DeckImportReviewLine) => DeckImportReviewLine,
  ) {
    setLines((current) =>
      current.map((line) => (line.id === id ? updater(line) : line)),
    );
  }

  function preSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (commitPending.current) return;
    if (reviewStale || loading || resolving) {
      setCommitError("Parse and review the current text before importing.");
      return;
    }
    if (summary.unresolvedIncluded > 0) {
      setCommitError(
        `Resolve or exclude ${summary.unresolvedIncluded} unresolved card entries before importing.`,
      );
      return;
    }
    const formData = new FormData(event.currentTarget);
    commitPending.current = true;
    setCommitError("");
    startCommit(async () => {
      try {
        const result = await commitDeckImport(formData);
        if (result?.error) setCommitError(result.error);
      } catch (error) {
        // A lost reply can follow a committed import. Keep review available,
        // but do not automatically retry or claim that nothing was saved.
        const reference =
          error instanceof Error &&
          "digest" in error &&
          typeof error.digest === "string" &&
          /^\d{1,20}$/.test(error.digest)
            ? ` Reference: ${error.digest}.`
            : "";
        setCommitError(
          "The import could not be confirmed. Your review is still available. Check the deck before retrying to avoid adding cards twice." +
            reference,
        );
      } finally {
        commitPending.current = false;
      }
    });
  }

  return (
    <section className="space-y-3 rounded border border-zinc-800 p-4">
      <h2 className="text-xl font-semibold">Paste decklist</h2>
      <p className="text-sm text-zinc-400">
        Paste a quantity/name decklist exported from Moxfield or another deck
        builder. Review every card before importing; no connection to the deck
        website is needed.
      </p>
      <p id="decklist-help" className="text-sm text-zinc-400">
        Use Commander, Mainboard, Sideboard, or Maybeboard headings to assign
        sections. Blank lines do not identify a commander. Plain names do not
        specify an edition or foil finish: check the selected printings.
        Inventory is unchanged unless you explicitly choose to create and commit
        physical copies.
      </p>
      <details className="text-sm text-zinc-300">
        <summary className="cursor-pointer text-cyan-300">
          Example format and printing details
        </summary>
        <pre className="mt-2 overflow-x-auto rounded bg-zinc-950 p-3 text-xs">
          {
            "Commander\n1 Esika, God of the Tree\n\nMainboard\n1 Sol Ring (CMM) 400 *F*\n\nSideboard\n1 Negate"
          }
        </pre>
        <p className="mt-2">
          Optional printing: (SET) collector number. Use *F*, (foil), or [foil]
          at the end for a foil annotation. You can correct sections and
          printings in review.
        </p>
      </details>
      <label htmlFor="decklist-text" className="block text-sm font-medium">
        Decklist text
      </label>
      <textarea
        id="decklist-text"
        aria-describedby="decklist-help"
        disabled={loading || resolving || committing}
        value={text}
        onChange={(event) => setText(event.target.value)}
        rows={8}
        className={cn(filterTextareaClass, "w-full font-mono text-sm")}
        placeholder={
          "Mainboard\n1 Arcane Signet\n1 Sol Ring\n\nCommander\n1 Esika, God of the Tree"
        }
      />
      {pastedUrl ? (
        <p role="alert" className="text-sm text-amber-200">
          Paste the decklist contents, not a website URL.
        </p>
      ) : null}
      {reviewStale ? (
        <p role="alert" className="text-sm text-amber-200">
          The pasted text changed. Parse and review again before importing.
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <label
          className={cn(
            filterFieldClass,
            "min-w-0 w-full sm:min-w-64 sm:w-auto",
          )}
        >
          Bulk resolve
          <select
            value={resolutionPolicy}
            onChange={(event) =>
              setResolutionPolicy(
                event.target.value as DeckImportResolutionPolicy,
              )
            }
            disabled={loading || resolving}
            className={cn(filterSelectClass, "mt-1 w-full")}
          >
            <option value="owned-then-cheapest">
              Owned printing, then cheapest
            </option>
            <option value="owned-only">Owned printing only</option>
            <option value="cheapest-only">Cheapest printing only</option>
          </select>
        </label>
        <button
          type="button"
          onClick={resolveDecklist}
          disabled={loading || resolving || !text.trim() || pastedUrl}
          className="rounded border border-sky-700 px-3 py-2 text-sky-100 disabled:opacity-60"
        >
          {loading
            ? "Parsing..."
            : resolving
              ? "Resolving printings..."
              : "Parse and review"}
        </button>
        <span className="text-sm text-zinc-400" aria-live="polite">
          {loading
            ? "Parsing decklist..."
            : resolving
              ? "Review ready. Resolving local and Scryfall printing matches..."
              : error || (lines.length ? "Review ready." : "")}
        </span>
      </div>

      {lines.length || skippedLines.length ? (
        <fieldset
          disabled={loading || resolving || reviewStale}
          className="min-w-0 space-y-3"
        >
          {commanderDeck ? (
            <div className="space-y-2 rounded border border-zinc-700 p-3 text-sm">
              <p>
                {commanders.length
                  ? `Commander: ${commanders.map((line) => line.parsedName).join("; ")}`
                  : "No commander assigned. Choose a card below or change its Section in review."}
              </p>
              <label className="block">
                Assign a commander
                <select
                  aria-label="Assign a commander"
                  value=""
                  className={cn(filterSelectClass, "mt-1 w-full")}
                  onChange={(event) =>
                    updateLine(event.target.value, (line) => ({
                      ...line,
                      section: DeckSection.COMMANDER,
                    }))
                  }
                >
                  <option value="">Choose a card from this list…</option>
                  {lines
                    .filter(
                      (line) =>
                        line.included &&
                        line.parsedName &&
                        line.section !== DeckSection.COMMANDER,
                    )
                    .map((line) => (
                      <option key={line.id} value={line.id}>
                        {line.parsedName}
                      </option>
                    ))}
                </select>
              </label>
              <p className="text-xs text-zinc-400">
                Partner commanders can be assigned separately. To undo an
                assignment, change that card’s Section back to Mainboard.
              </p>
            </div>
          ) : null}
          <div className="rounded border border-zinc-800 bg-zinc-950 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
              <div>
                <div className="font-semibold text-zinc-100">
                  Bulk resolution progress
                </div>
                <div className="text-zinc-400">
                  {resolveProgress.total
                    ? `${resolveProgress.completed} / ${resolveProgress.total} card entries checked`
                    : "No automatic resolution has started."}
                  {resolveProgress.currentLine
                    ? ` - Starting at pasted line ${resolveProgress.currentLine}: ${resolveProgress.currentName}`
                    : ""}
                </div>
              </div>
              <button
                type="button"
                onClick={resolveUnresolvedLines}
                disabled={
                  loading || resolving || summary.unresolvedIncluded === 0
                }
                className="rounded border border-zinc-700 px-3 py-2 text-sm text-zinc-100 disabled:opacity-60"
              >
                Resolve unresolved entries
              </button>
            </div>
            <div className="mt-3 h-2 overflow-hidden rounded bg-zinc-800">
              <div
                className="h-full bg-sky-500 transition-all"
                style={{ width: `${progressPercent}%` }}
              />
            </div>
            <div className="mt-2 flex flex-wrap gap-3 text-xs text-zinc-400">
              <span>{progressPercent}% complete</span>
              <span>{resolveProgress.resolved} resolved</span>
              <span>{resolveProgress.needsReview} still needs review</span>
              <span>
                Policy:{" "}
                {resolutionPolicy === "owned-then-cheapest"
                  ? "owned first, cheapest fallback"
                  : resolutionPolicy === "owned-only"
                    ? "owned only"
                    : "cheapest only"}
              </span>
            </div>
          </div>
          <div className="grid gap-2 text-xs text-zinc-300 md:grid-cols-6">
            <span>Card entries: {summary.parsedCardLines}</span>
            <span>Card copies: {summary.totalCardQuantityParsed}</span>
            <span>Commander: {summary.sectionTotals.COMMANDER}</span>
            <span>Mainboard: {summary.sectionTotals.MAINBOARD}</span>
            {summary.sectionTotals.SIDEBOARD > 0 ? (
              <span>Sideboard: {summary.sectionTotals.SIDEBOARD}</span>
            ) : null}
            {summary.sectionTotals.MAYBEBOARD > 0 ? (
              <span>Maybeboard: {summary.sectionTotals.MAYBEBOARD}</span>
            ) : null}
            <span>Resolved: {summary.resolved}</span>
            <span>Needs review: {summary.needsReview}</span>
            <span>Not found: {summary.notFound}</span>
            <span>Owned: {summary.ownedMatches}</span>
            <span>Cheapest: {summary.cheapestSelections}</span>
            <span>Manual: {summary.manualSelections}</span>
            <span>Unresolved cards: {summary.unresolvedTotalQuantity}</span>
            <span>Parse errors: {summary.parseErrors}</span>
            <span>Warnings: {summary.warnings}</span>
            <span>Excluded entries: {summary.excluded}</span>
            <span>Excluded cards: {summary.excludedTotalQuantity}</span>
            <span>Ready entries: {summary.readyToCommit}</span>
            <span>Ready copies: {summary.readyToCommitTotalQuantity}</span>
            {inventoryCommitmentEnabled ? (
              <span>Physical copies: {summary.physicalCopies}</span>
            ) : null}
          </div>
          {summary.unresolvedIncluded > 0 ? (
            <p className="rounded border border-amber-800 bg-amber-950/30 p-2 text-sm text-amber-100">
              Resolve or exclude {summary.unresolvedIncluded} unresolved card
              entries before importing.
            </p>
          ) : null}
          <div className="overflow-x-auto rounded border border-zinc-800">
            <table className="min-w-full text-sm">
              <thead className="bg-zinc-900 text-left text-zinc-300">
                <tr>
                  <th className="p-2">Include</th>
                  <th className="p-2">Pasted line</th>
                  <th className="p-2">Parsed</th>
                  <th className="p-2">Section</th>
                  <th className="p-2">Status</th>
                  <th className="p-2">Selected printing</th>
                  <th className="p-2">Owned</th>
                  {inventoryCommitmentEnabled ? (
                    <th className="p-2">Physical copies</th>
                  ) : null}
                  <th className="p-2">Actions</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((line) => (
                  <ReviewLine
                    key={line.id}
                    line={line}
                    inventoryCommitmentEnabled={inventoryCommitmentEnabled}
                    cardSearchEndpoint={cardSearchEndpoint}
                    updateLine={(updater) => updateLine(line.id, updater)}
                  />
                ))}
              </tbody>
            </table>
          </div>

          {skippedLines.length ? (
            <details
              className="rounded border border-zinc-800 p-3 text-sm"
              open
            >
              <summary className="cursor-pointer font-semibold">
                Skipped section/header lines ({skippedLines.length})
              </summary>
              <ul className="mt-2 space-y-1 text-zinc-400">
                {skippedLines.map((line) => (
                  <li key={line.id}>
                    Line {line.lineNumber}: <code>{line.rawLine}</code> —{" "}
                    {line.resolutionMessage}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}

          <form
            onSubmit={preSubmit}
            className="flex flex-wrap items-center gap-3 rounded border border-zinc-800 p-3"
          >
            <input type="hidden" name="deckId" value={deckId} />
            <input type="hidden" name="linesJson" value={linesJson} />
            <input
              type="hidden"
              name="unresolvedIncludedCount"
              value={summary.unresolvedIncluded}
            />
            <label className={cn(filterFieldClass, "w-full min-w-0 sm:w-auto")}>
              Commit mode
              <select
                name="mode"
                value={mode}
                onChange={(event) => setMode(event.target.value)}
                className={cn(filterSelectClass, "w-full min-w-0 max-w-full")}
              >
                <option value="merge">
                  Append / merge with existing cards
                </option>
                <option value="replace">Replace deck contents</option>
              </select>
            </label>
            <SubmitButton
              pendingLabel="Committing…"
              aria-busy={committing}
              disabled={
                committing ||
                summary.readyToCommit === 0 ||
                summary.unresolvedIncluded > 0 ||
                reviewStale ||
                loading ||
                resolving
              }
              confirmMessage={
                mode === "replace"
                  ? "Replace current deck-list contents? Review any selected physical copies before continuing."
                  : undefined
              }
              className="rounded border border-sky-700 px-3 py-2 text-sky-100"
            >
              {committing ? (
                "Committing…"
              ) : (
                <>
                  Import {summary.readyToCommitTotalQuantity} deck-list copies
                  {inventoryCommitmentEnabled && summary.physicalCopies
                    ? ` and commit ${summary.physicalCopies} physical`
                    : ""}
                </>
              )}
            </SubmitButton>
            {commitError ? (
              <span role="alert" className="text-sm text-red-300">
                {commitError}
              </span>
            ) : null}
          </form>
        </fieldset>
      ) : null}
    </section>
  );
}

function ReviewLine({
  line,
  updateLine,
  inventoryCommitmentEnabled,
  cardSearchEndpoint,
}: {
  line: DeckImportReviewLine;
  inventoryCommitmentEnabled: boolean;
  cardSearchEndpoint: string;
  updateLine: (
    updater: (line: DeckImportReviewLine) => DeckImportReviewLine,
  ) => void;
}) {
  const [manualOpen, setManualOpen] = useState(false);
  const message = [...new Set([line.resolutionMessage, ...line.warnings, ...line.errors])]
    .filter(Boolean)
    .join(" ");
  return (
    <tr
      className={`border-t border-zinc-800 align-top ${!line.included ? "opacity-50" : ""}`}
    >
      <td className="p-2">
        <input
          type="checkbox"
          aria-label={`Include ${line.parsedName ?? `line ${line.lineNumber}`}`}
          checked={line.included}
          onChange={(event) =>
            updateLine((current) => ({
              ...current,
              included: event.target.checked,
            }))
          }
        />
      </td>
      <td className="p-2">
        <div>#{line.lineNumber}</div>
        <code className="text-xs text-zinc-400">{line.rawLine}</code>
      </td>
      <td className="p-2">
        <label className={cn(filterFieldClass, "block")}>
          Qty
          <input
            className={cn(filterInputClass, "mt-1 w-16")}
            type="number"
            min={1}
            value={line.quantity ?? ""}
            onChange={(event) =>
              updateLine((current) => ({
                ...current,
                quantity: Number(event.target.value) || null,
                physicalQuantity: Math.min(
                  Number(event.target.value) || 0,
                  current.physicalQuantity,
                ),
              }))
            }
          />
        </label>
        <label className={cn(filterFieldClass, "mt-1 block")}>
          Name
          <input
            className={cn(filterInputClass, "mt-1 w-48")}
            value={line.parsedName ?? ""}
            onChange={(event) =>
              updateLine((current) => ({
                ...current,
                parsedName: event.target.value || null,
                selectedCardId: null,
                selectedCardSummary: null,
                resolutionStatus: "NEEDS_REVIEW",
                resolutionMessage: "Parsed name changed; choose a printing.",
              }))
            }
          />
        </label>
        <div className="mt-1 text-xs text-zinc-500">
          {line.parsedSetCode
            ? `${line.parsedSetCode.toUpperCase()} ${line.parsedCollectorNumber ?? ""}`
            : "No set/collector"}
        </div>
      </td>
      <td className="p-2">
        <select
          aria-label={`Section for ${line.parsedName ?? `line ${line.lineNumber}`}`}
          value={line.section ?? DeckSection.MAINBOARD}
          onChange={(event) =>
            updateLine((current) => ({
              ...current,
              section: event.target.value as DeckSection,
            }))
          }
          className={filterSelectClass}
        >
          {deckSections.map((section) => (
            <option key={section} value={section}>
              {deckSectionLabel(section)}
            </option>
          ))}
        </select>
      </td>
      <td className="p-2">
        <span
          className={
            resolvedStatuses.includes(line.resolutionStatus)
              ? "text-emerald-300"
              : "text-amber-200"
          }
        >
          {statusLabel[line.resolutionStatus]}
        </span>
        <div className="min-w-48 max-w-xs text-xs text-zinc-400">{message}</div>
      </td>
      <td className="p-2">
        {line.selectedCardSummary ? (
          <div>
            <div className="font-medium text-sky-100">
              {line.selectedCardSummary.name}
            </div>
            <div className="flex items-center gap-2 text-xs text-zinc-400">
              <SetSymbol
                setCode={line.selectedCardSummary.setCode}
                setName={line.selectedCardSummary.setName}
                rarity={line.selectedCardSummary.rarity}
              />
              #{line.selectedCardSummary.collectorNumber} ·{" "}
              {line.selectedCardSummary.priceUsd == null
                ? "—"
                : `$${line.selectedCardSummary.priceUsd.toFixed(2)}`}
            </div>
          </div>
        ) : (
          <span className="text-zinc-500">No printing selected</span>
        )}
        {line.seasonOwnership && <p className="mt-1 text-xs text-amber-300">
          {line.seasonOwnership.owned} held by the player · {line.seasonOwnership.pool} in the season pool.
          {line.seasonOwnership.wishLeagueId && line.selectedCardId && <a className="ml-1 underline" target="_blank" rel="noreferrer"
            href={`/league/${encodeURIComponent(line.seasonOwnership.wishLeagueId)}/season?tab=trades&card=${encodeURIComponent(line.selectedCardId)}`}>Add to League wishlist</a>}
        </p>}
        {line.personalBasicLand ? <p className="mt-1 text-xs">Player-supplied basic land</p> : line.selectedCardId && line.leaguePoolStatus === "OUTSIDE_POOL" ? (
          <p className="mt-1 text-xs text-amber-300">Outside League pool · will be added to the decklist</p>
        ) : line.selectedCardId && line.leaguePoolStatus === "OTHER_PRINTING" ? (
          <p className="mt-1 text-xs text-amber-300">Another printing is available in the League pool</p>
        ) : null}
      </td>
      <td className="p-2">
        {line.ownedQuantity ? (
          <span className="text-emerald-300">
            Owned: {line.ownedQuantity}
            {line.locationSummary ? ` in ${line.locationSummary}` : ""}
          </span>
        ) : (
          "Not owned"
        )}
      </td>
      {inventoryCommitmentEnabled ? (
        <td className="min-w-48 p-2">
          <label className="flex items-center gap-2 text-xs text-zinc-200">
            <input
              type="checkbox"
              checked={line.physicalQuantity > 0}
              disabled={!line.selectedCardId || !line.included}
              onChange={(event) =>
                updateLine((current) => ({
                  ...current,
                  physicalQuantity: event.target.checked
                    ? Math.max(1, current.quantity ?? 1)
                    : 0,
                }))
              }
            />
            Create and commit inventory
          </label>
          {line.physicalQuantity > 0 ? (
            <div className="mt-2 grid grid-cols-2 gap-2">
              <label className={filterFieldClass}>
                Quantity
                <input
                  type="number"
                  min={1}
                  max={line.quantity ?? 1}
                  value={line.physicalQuantity}
                  onChange={(event) =>
                    updateLine((current) => ({
                      ...current,
                      physicalQuantity: Math.min(
                        current.quantity ?? 1,
                        Math.max(1, Number(event.target.value) || 1),
                      ),
                    }))
                  }
                  className={cn(filterInputClass, "mt-1 w-full")}
                />
              </label>
              <label className={filterFieldClass}>
                Finish
                <select
                  value={line.physicalFoilStatus}
                  onChange={(event) =>
                    updateLine((current) => ({
                      ...current,
                      physicalFoilStatus: event.target.value as FoilStatus,
                    }))
                  }
                  className={cn(filterSelectClass, "mt-1 w-full")}
                >
                  <option value={FoilStatus.NONFOIL}>Nonfoil</option>
                  <option value={FoilStatus.FOIL}>Foil</option>
                  <option value={FoilStatus.ETCHED}>Etched</option>
                </select>
              </label>
              <label className={filterFieldClass}>
                Condition
                <select
                  value={line.physicalCondition}
                  onChange={(event) =>
                    updateLine((current) => ({
                      ...current,
                      physicalCondition: event.target.value,
                    }))
                  }
                  className={cn(filterSelectClass, "mt-1 w-full")}
                >
                  <option value="NM">NM</option>
                  <option value="LP">LP</option>
                  <option value="MP">MP</option>
                  <option value="HP">HP</option>
                  <option value="DMG">Damaged</option>
                </select>
              </label>
              <label className={filterFieldClass}>
                Language
                <input
                  value={line.physicalLanguage}
                  maxLength={8}
                  onChange={(event) =>
                    updateLine((current) => ({
                      ...current,
                      physicalLanguage: event.target.value.toUpperCase(),
                    }))
                  }
                  className={cn(filterInputClass, "mt-1 w-full")}
                />
              </label>
            </div>
          ) : (
            <p className="mt-1 text-xs text-zinc-500">Deck list only</p>
          )}
        </td>
      ) : null}
      <td className="p-2">
        <div className="space-y-2">
          <button
            type="button"
            className="rounded border border-zinc-700 px-2 py-1"
            onClick={() => setManualOpen((open) => !open)}
          >
            {line.selectedCardId ? "Change printing" : "Resolve"}
          </button>
          <button
            type="button"
            className="block rounded border border-zinc-700 px-2 py-1"
            onClick={() =>
              updateLine((current) => ({
                ...current,
                included: !current.included,
              }))
            }
          >
            {line.included ? "Exclude" : "Re-include"}
          </button>
          {manualOpen ? (
            <ManualResolve
              line={line}
              updateLine={updateLine}
              cardSearchEndpoint={cardSearchEndpoint}
            />
          ) : null}
        </div>
      </td>
    </tr>
  );
}

function ManualResolve({
  line,
  updateLine,
  cardSearchEndpoint,
}: {
  line: DeckImportReviewLine;
  cardSearchEndpoint: string;
  updateLine: (
    updater: (line: DeckImportReviewLine) => DeckImportReviewLine,
  ) => void;
}) {
  const [query, setQuery] = useState(line.parsedName ?? "");
  const { results, options, loading, error } = usePrintingSearch(query, { endpoint: cardSearchEndpoint, includeScryfall: true });
  function pick(result: DeckCardSearchResult) {
    updateLine((current) => ({
      ...current,
      selectedCardId: result.cardId,
      personalBasicLand: undefined,
      seasonOwnership: undefined,
      selectedCardSummary: {
        cardId: result.cardId,
        scryfallId: result.scryfallId,
        name: result.name,
        setCode: result.setCode,
        setName: result.setName,
        collectorNumber: result.collectorNumber,
        rarity: result.rarity,
        priceUsd: result.priceUsd,
      },
      ownedQuantity: result.ownedExactQuantity,
      leaguePoolStatus: current.leaguePoolStatus
        ? (result.ownedExactQuantity > 0 ? "IN_POOL" : "OUTSIDE_POOL")
        : undefined,
      locationSummary: result.locationSummary || null,
      resolutionStatus: "MANUALLY_SELECTED",
      resolutionMessage: "Printing manually selected during review.",
      errors: [],
      included: true,
    }));
  }
  return (
    <div className="w-80 space-y-2 rounded border border-zinc-800 bg-zinc-950 p-2">
      <CardNameSearch aria-label="Search for a replacement printing" options={options} onPick={pick} value={query} onValue={setQuery}
        className={cn(filterInputClass, "w-full")}
        placeholder="Card name or Scryfall query, e.g. command tower set:c20"
      />
      <div className="text-xs text-zinc-400">
        {loading
          ? "Searching…"
          : error ||
            (!results.length && query.trim().length >= 2
              ? "No results yet."
              : "")}
      </div>
      <div className="max-h-72 space-y-1 overflow-auto">
        {results.map((result) => (
          <button
            key={result.cardId}
            type="button"
            className={`block w-full rounded border p-2 text-left text-xs ${result.ownedExactQuantity ? "border-emerald-800 bg-emerald-950/30" : "border-zinc-800"}`}
            onClick={() => pick(result)}
          >
            <strong>{result.name}</strong> · {result.setCode.toUpperCase()} #
            {result.collectorNumber} · {result.priceLabel}
            <span className="block text-zinc-400">
              {result.ownedExactQuantity
                ? `Owned: ${result.ownedExactQuantity}`
                : "Not owned"}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
