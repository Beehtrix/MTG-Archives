"use client";

import { useViewPreference } from "./AccountViewPreferences";
import { useWorkflowDefaults } from "./WorkflowDefaults";
import { defaultDeckView } from "@/lib/view-preferences";

import { confirmAction } from "./feedback/confirmAction";
import { formatMoney } from "@/lib/format-money";
import { useRouter } from "next/navigation";
import { type ReactNode, useMemo, useRef, useState } from "react";
import { PersonalCardDetail } from "./PersonalCardDetail";
import { CardDetailDrawer } from "./CardDetailDrawer";
import { DeckWorkspaceDialog } from "./DeckWorkspaceDialog";
import { DeckStorageDestination } from "./DeckStorageDestination";
import type { StorageLocation } from "@/lib/storage-sections";
import { useBrowseQuery, setBrowseParam } from "./useBrowseQuery";
import { useFormDiscardGuard } from "./useFormDiscardGuard";
import {
  deckCardTypes,
  filterDeckCards,
  readDeckCardFilters,
} from "@/lib/deck-card-browse";
import { DeckSection, FoilStatus } from "@prisma/client";
import { SubmitButton } from "@/components/feedback/SubmitButton";
import { SetSymbol } from "@/components/mtg/CardSymbols";
import { ManaCost } from "@/components/mtg/ManaCost";
import {
  bulkCommitDeckCardsToDeck,
  addRealCopyToDeck,
  movePhysicalDeckCopy,
  removeDeckCard,
  updateDeckCard,
} from "@/app/decks/actions";
import { deckSectionLabel, deckTotalQuantity } from "@/lib/decks";
import { deckCommitSourceLabel } from "@/lib/deck-commit-source";
import type { DeckCardSearchResult } from "@/lib/deck-search";
import { DeckPrintingChooser } from "@/components/DeckPrintingChooser";
import type { DeckOptimizationPreview } from "@/lib/deck-optimization";
import {
  getInventoryCardImagePair,
  type InventoryCardImageFace,
} from "@/lib/inventory-card-images";
import {
  buildDeckGroups,
  cardManaValue,
  cardPriceNumber,
  ownershipStatus,
  type DeckGroupMode,
  type DeckSortMode,
  type DeckViewMode,
} from "@/lib/deck-view";
import {
  cn,
  filterButtonClass,
  filterFieldClass,
  filterInputClass,
  filterPrimaryButtonClass,
  filterSelectClass,
  filterTextareaClass,
} from "@/components/filterStyles";

export type DeckReturnLocation = StorageLocation;

export type DeckEditorRow = {
  id: string;
  cardName: string;
  leaguePoolStatus?: "IN_POOL" | "OTHER_PRINTING" | "OUTSIDE_POOL";
  section: DeckSection;
  quantity: number;
  notes: string | null;
  isCommander: boolean;
  exactOwned: number;
  otherOwned: number;
  available: number;
  availableExact: number;
  availableOther: number;
  committedToThisDeck: number;
  committedToOtherDecks: number;
  commitmentMissing: number;
  commitOptions: Array<{
    inventoryItemId: string;
    revision: string;
    locationName: string;
    locationSection: string | null;
    foilStatus: FoilStatus;
    quantity: number;
    cardName: string;
    setCode: string;
    collectorNumber: string;
    matchType: "exact" | "other";
  }>;
  returnOptions: Array<{
    inventoryItemId: string;
    revision: string;
    locationName: string;
    foilStatus: FoilStatus;
    quantity: number;
    cardName: string;
    setCode: string;
    collectorNumber: string;
  }>;
  missing: number;
  isBasicLand?: boolean;
  enoughOwned: boolean;
  matchType: string;
  locationSummary: string;
  committedQuantity: number;
  createdAt: string;
  card: {
    id: string;
    name: string;
    manaCost: string | null;
    manaFaces: unknown;
    cardFaces: unknown;
    layout: string | null;
    typeLine: string;
    setCode: string;
    setName: string | null;
    collectorNumber: string;
    rarity: string;
    prices: unknown;
    imageUri: string | null;
    imageUris: unknown;
    manaValue: number | null;
    colorIdentity: unknown;
    colors: unknown;
  } | null;
};

const viewModes: Array<{ value: DeckViewMode; label: string }> = [
  { value: "compact", label: "Compact text" },
  { value: "text", label: "Detailed table" },
  { value: "grid", label: "Visual grid" },
  { value: "spoiler", label: "Visual spoiler" },
];

const groupModes: Array<{ value: DeckGroupMode; label: string }> = [
  { value: "type", label: "Type" },
  { value: "section", label: "Section" },
  { value: "mana", label: "Mana value" },
  { value: "color", label: "Color" },
  { value: "rarity", label: "Rarity" },
  { value: "set", label: "Set" },
  { value: "owned", label: "Owned status" },
];

const sortModes: Array<{ value: DeckSortMode; label: string }> = [
  { value: "name", label: "Name" },
  { value: "mana", label: "Mana value" },
  { value: "type", label: "Type" },
  { value: "color", label: "Color" },
  { value: "price", label: "Price" },
  { value: "owned", label: "Owned status" },
  { value: "set", label: "Set" },
  { value: "added", label: "Date added" },
];

function priceLabel(prices: unknown) {
  return formatMoney(cardPriceNumber(prices));
}

function imageUri(row: DeckEditorRow) {
  return deckCardImagePair(row).front;
}

function deckCardImagePair(row: DeckEditorRow) {
  const images = row.card?.imageUris as
    | { normal?: string; small?: string; art_crop?: string }
    | null
    | undefined;
  return getInventoryCardImagePair({
    imageUri: images?.normal ?? row.card?.imageUri,
    imageSmall: images?.small,
    cardFaces: Array.isArray(row.card?.cardFaces)
      ? (row.card.cardFaces as InventoryCardImageFace[])
      : [],
  });
}

function DeckCardImageFlipper({
  row,
  className,
}: {
  row: DeckEditorRow;
  className?: string;
}) {
  const [showBack, setShowBack] = useState(false);
  const { front, back } = deckCardImagePair(row);
  const canFlip = Boolean(front && back);
  const currentLabel = showBack ? "Show front face" : "Show back face";

  return (
    <div className={cn("space-y-2", className)}>
      {front ? (
        <div className="[perspective:1000px]">
          <div
            className={cn(
              "relative aspect-[488/680] w-full transition-transform duration-500 motion-reduce:transition-none",
              "[transform-style:preserve-3d]",
            )}
            style={{
              transform: showBack ? "rotateY(180deg)" : "rotateY(0deg)",
            }}
          >
            <img
              src={front}
              alt={row.cardName}
              loading="lazy"
              decoding="async"
              width={488}
              height={680}
              className="absolute inset-0 h-full w-full rounded object-cover [backface-visibility:hidden]"
            />
            {back ? (
              <img
                src={back}
                alt={`${row.cardName} back face`}
                loading="lazy"
                decoding="async"
                width={488}
                height={680}
                className="absolute inset-0 h-full w-full rounded object-cover [backface-visibility:hidden] [transform:rotateY(180deg)]"
              />
            ) : null}
          </div>
        </div>
      ) : (
        <div className="flex aspect-[488/680] w-full items-center justify-center rounded bg-[#0d1210] text-xs text-stone-500">
          No image
        </div>
      )}
      {canFlip ? (
        <button
          type="button"
          aria-label={currentLabel}
          className={cn(
            filterButtonClass,
            "inline-flex w-full justify-center px-2 py-1 text-xs",
          )}
          onClick={() => setShowBack((value) => !value)}
        >
          {currentLabel}
        </button>
      ) : null}
    </div>
  );
}

function ownedBadge(row: DeckEditorRow, showLocations: boolean) {
  const status = ownershipStatus(row);
  const color =
    status === "Owned exact"
      ? "border-emerald-700 bg-emerald-950/40 text-emerald-100"
      : status === "Basic land"
        ? "border-zinc-700 bg-zinc-900/70 text-zinc-100"
        : status === "Owned other printing"
          ? "border-sky-700 bg-sky-950/40 text-sky-100"
          : status === "Partial"
            ? "border-amber-700 bg-amber-950/40 text-amber-100"
            : "border-red-800 bg-red-950/30 text-red-100";
  return (
    <span
      className={`inline-flex flex-wrap gap-1 rounded border px-2 py-0.5 text-xs ${color}`}
    >
      <span>{status}</span>
      {row.isBasicLand ? (
        <span>· not wishlisted</span>
      ) : (
        <span>
          Exact {row.exactOwned}/{row.quantity}
        </span>
      )}
      {row.isBasicLand && row.committedToThisDeck ? (
        <span>· {row.committedToThisDeck} committed</span>
      ) : null}
      {!row.isBasicLand && row.otherOwned ? (
        <span>· Other {row.otherOwned}</span>
      ) : null}
      {!row.isBasicLand && row.missing ? (
        <span>· Missing {row.missing}</span>
      ) : null}
      {showLocations && row.locationSummary ? (
        <span>· {row.locationSummary}</span>
      ) : null}
    </span>
  );
}

function commitmentBadge(row: DeckEditorRow) {
  const committed = row.committedToThisDeck;
  const status = row.isBasicLand
    ? "Basic land covered"
    : row.commitmentMissing <= 0 || committed >= row.quantity
      ? "Committed"
      : committed > 0
        ? "Partially committed"
        : row.available > 0
          ? "Ready to commit"
          : "Missing";
  const color =
    status === "Committed"
      ? "border-emerald-700 bg-emerald-950/40 text-emerald-100"
      : status === "Partially committed"
        ? "border-amber-700 bg-amber-950/40 text-amber-100"
        : status === "Ready to commit"
          ? "border-sky-700 bg-sky-950/40 text-sky-100"
          : status === "Basic land covered"
            ? "border-emerald-700 bg-emerald-950/40 text-emerald-100"
            : "border-red-800 bg-red-950/30 text-red-100";

  return (
    <span
      className={cn(
        "inline-flex whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-medium",
        color,
      )}
    >
      {status}
    </span>
  );
}

function isFullyCommitted(row: DeckEditorRow) {
  return (
    Boolean(row.isBasicLand) ||
    row.commitmentMissing <= 0 ||
    row.committedToThisDeck >= row.quantity
  );
}

function ownedStatusBadge(row: DeckEditorRow) {
  const status = ownershipStatus(row);
  const color =
    status === "Owned exact"
      ? "border-emerald-700 bg-emerald-950/40 text-emerald-100"
      : status === "Basic land"
        ? "border-[#4a584d] bg-[#151c18] text-stone-100"
        : status === "Owned other printing"
          ? "border-cyan-700 bg-cyan-950/40 text-cyan-100"
          : status === "Partial"
            ? "border-amber-700 bg-amber-950/40 text-amber-100"
            : "border-red-800 bg-red-950/30 text-red-100";

  return (
    <span
      className={cn(
        "inline-flex whitespace-nowrap rounded-full border px-2 py-0.5 text-xs font-medium",
        color,
      )}
    >
      {status}
    </span>
  );
}

function listOwnershipBadge(row: DeckEditorRow, showCommitment = true) {
  return showCommitment && isFullyCommitted(row)
    ? commitmentBadge(row)
    : ownedStatusBadge(row);
}

function listCommitmentBadge(row: DeckEditorRow) {
  return isFullyCommitted(row) ? (
    <span className="text-xs text-stone-600">—</span>
  ) : (
    commitmentBadge(row)
  );
}

function listStatusBadges(row: DeckEditorRow, showCommitment = true) {
  if (!showCommitment) return ownedStatusBadge(row);
  return isFullyCommitted(row) ? (
    commitmentBadge(row)
  ) : (
    <>
      {ownedStatusBadge(row)}
      {commitmentBadge(row)}
    </>
  );
}

function InventoryBreakdown({
  row,
  showPrivateInventory,
}: {
  row: DeckEditorRow;
  showPrivateInventory: boolean;
}) {
  return (
    <section className="space-y-3 rounded border border-zinc-800 p-3">
      <div>
        <h3 className="font-semibold text-zinc-100">Inventory status</h3>
        <p className="text-sm text-zinc-400">
          Detailed ownership and location information for this deck row.
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        {ownedBadge(row, false)}
        {commitmentBadge(row)}
      </div>
      <dl className="grid gap-2 text-sm sm:grid-cols-2">
        <div className="rounded border border-zinc-800 bg-zinc-900/40 p-2">
          <dt className="text-xs uppercase tracking-wide text-zinc-500">
            Exact owned
          </dt>
          <dd className="text-zinc-100">{row.exactOwned}</dd>
        </div>
        <div className="rounded border border-zinc-800 bg-zinc-900/40 p-2">
          <dt className="text-xs uppercase tracking-wide text-zinc-500">
            Other printings
          </dt>
          <dd className="text-zinc-100">{row.otherOwned}</dd>
        </div>
        <div className="rounded border border-zinc-800 bg-zinc-900/40 p-2">
          <dt className="text-xs uppercase tracking-wide text-zinc-500">
            Available to commit
          </dt>
          <dd className="text-zinc-100">{row.available}</dd>
        </div>
        <div className="rounded border border-zinc-800 bg-zinc-900/40 p-2">
          <dt className="text-xs uppercase tracking-wide text-zinc-500">
            Physically in deck
          </dt>
          <dd className="text-zinc-100">{row.committedToThisDeck}</dd>
        </div>
        {row.committedToOtherDecks > 0 ? (
          <div className="rounded border border-zinc-800 bg-zinc-900/40 p-2">
            <dt className="text-xs uppercase tracking-wide text-zinc-500">
              In other decks
            </dt>
            <dd className="text-zinc-100">{row.committedToOtherDecks}</dd>
          </div>
        ) : null}
        {row.missing > 0 ? (
          <div className="rounded border border-zinc-800 bg-zinc-900/40 p-2">
            <dt className="text-xs uppercase tracking-wide text-zinc-500">
              Missing
            </dt>
            <dd className="text-zinc-100">{row.missing}</dd>
          </div>
        ) : null}
      </dl>
      {showPrivateInventory && row.locationSummary ? (
        <div className="rounded border border-zinc-800 bg-zinc-900/40 p-2">
          <h4 className="text-xs uppercase tracking-wide text-zinc-500">
            Location summary
          </h4>
          <p className="mt-1 text-sm text-zinc-300">{row.locationSummary}</p>
        </div>
      ) : null}
    </section>
  );
}

export function DeckListEditor({
  deckId,
  rows,
  sections,
  canEdit,
  actionControls,
  defaultGroupMode = "type",
  showPrivateInventory = false,
  showOwnership = showPrivateInventory,
  returnLocations = [],
  cardSearchEndpoint = "/api/decks/card-search",
}: {
  deckId: string;
  rows: DeckEditorRow[];
  sections: DeckSection[];
  canEdit: boolean;
  actionControls?: ReactNode;
  defaultGroupMode?: DeckGroupMode;
  showPrivateInventory?: boolean;
  showOwnership?: boolean;
  returnLocations?: DeckReturnLocation[];
  cardSearchEndpoint?: string;
}) {
  const [selectionOpen, setSelectionOpen] = useState(false);
  const { params: browseParams, change: changeBrowse } = useBrowseQuery();
  const { cardView } = useWorkflowDefaults();
  const fallbackView = defaultDeckView(cardView);
  const [savedView, saveView] = useViewPreference("deckView");
  const explicitView = viewModes.find(mode => mode.value === browseParams.get("deckView"))?.value;
  const viewMode = explicitView ?? savedView ?? fallbackView;
  const groupMode = (groupModes.find(
    (mode) => mode.value === browseParams.get("deckGroup"),
  )?.value || defaultGroupMode) as DeckGroupMode;
  const sortMode = (sortModes.find(
    (mode) => mode.value === browseParams.get("deckSort"),
  )?.value || "name") as DeckSortMode;
  function setViewMode(value: DeckViewMode | "") {
    saveView(value || null);
    changeBrowse(params => {
      if (value) params.set("deckView", value);
      else params.delete("deckView");
    });
  }
  const setGroupMode = (value: DeckGroupMode) =>
    changeBrowse((params) =>
      setBrowseParam(params, "deckGroup", value, defaultGroupMode),
    );
  const setSortMode = (value: DeckSortMode) =>
    changeBrowse((params) => setBrowseParam(params, "deckSort", value, "name"));
  const canFilterPool = rows.some((row) => row.leaguePoolStatus !== undefined);
  const filterCapabilities = useMemo(
    () => ({ ownership: showPrivateInventory, pool: canFilterPool }),
    [showPrivateInventory, canFilterPool],
  );
  const filters = useMemo(
    () => readDeckCardFilters(browseParams, filterCapabilities, sections),
    [browseParams, filterCapabilities, sections],
  );
  const filteredRows = useMemo(
    () => filterDeckCards(rows, filters, filterCapabilities),
    [rows, filters, filterCapabilities],
  );
  const filtersActive = Boolean(
    filters.query ||
      filters.section ||
      filters.type ||
      filters.status !== "all",
  );
  function setCardFilter(key: string, value: string) {
    changeBrowse((params) =>
      setBrowseParam(params, key, value, key === "cardStatus" ? "all" : ""),
    );
  }
  function clearCardFilters() {
    changeBrowse((params) => {
      for (const key of ["cardQ", "cardSection", "cardType", "cardStatus"])
        params.delete(key);
    });
  }
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const router = useRouter();
  const [moving, setMoving] = useState<string | null>(null);
  const moveRow = rows.find(row => row.id === moving);
  const [moveNotice, setMoveNotice] = useState("");
  const [bulkCommitOpen, setBulkCommitOpen] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [preview, setPreview] = useState<DeckOptimizationPreview | null>(null);
  const [included, setIncluded] = useState<Set<string>>(new Set());
  const [moveSection, setMoveSection] = useState<DeckSection>(
    DeckSection.MAINBOARD,
  );
  const [pending, setPending] = useState("");
  const [message, setMessage] = useState("");
  const [bulkHandling, setBulkHandling] = useState("keep");
  const [bulkTask, setBulkTask] = useState("move");
  const [returnSection, setReturnSection] = useState("");
  const [returnDestinationId, setReturnDestinationId] = useState("");
  const [previewRowId, setPreviewRowId] = useState(
    () =>
      rows.find((row) => row.isCommander)?.id ??
      rows.find((row) => imageUri(row))?.id ??
      rows[0]?.id ??
      "",
  );

  const groups = useMemo(
    () => buildDeckGroups(filteredRows, groupMode, sortMode),
    [filteredRows, groupMode, sortMode],
  );
  const currentGroupRows = groups.flatMap((group) => group.rows);
  const selectedRows = useMemo(
    () => rows.filter((row) => selected.has(row.id)),
    [rows, selected],
  );
  const visibleIds = new Set(filteredRows.map((row) => row.id));
  const hiddenSelectedCount = selectedRows.filter(
    (row) => !visibleIds.has(row.id),
  ).length;
  const outsidePoolRows = rows.filter(
    (row) => row.leaguePoolStatus === "OUTSIDE_POOL",
  );
  const selectedDrawerRow = useMemo(
    () => rows.find((row) => row.id === expanded) ?? null,
    [rows, expanded],
  );
  const previewRow = useMemo(
    () =>
      rows.find((row) => row.id === previewRowId) ??
      rows.find((row) => row.isCommander) ??
      rows[0] ??
      null,
    [previewRowId, rows],
  );
  const selectedQuantity = selectedRows.reduce(
    (total, row) => total + row.quantity,
    0,
  );
  const selectedCommittedQuantity = selectedRows.reduce(
    (total, row) => total + row.committedQuantity,
    0,
  );
  const totalQuantity = deckTotalQuantity(rows);
  const exactOwnedQuantity = rows.reduce(
    (total, row) => total + Math.min(row.quantity, row.exactOwned),
    0,
  );
  const missingQuantity = rows.reduce((total, row) => total + row.missing, 0);
  const committedQuantity = rows.reduce(
    (total, row) => total + row.committedQuantity,
    0,
  );
  const missingIds = rows.filter((row) => row.missing > 0).map((row) => row.id);
  const unownedExactIds = rows
    .filter((row) => row.exactOwned < row.quantity)
    .map((row) => row.id);
  const otherOwnedIds = rows
    .filter((row) => row.exactOwned < row.quantity && row.otherOwned > 0)
    .map((row) => row.id);
  const plannedByLot = new Map<string, number>();
  const bulkCommitMoves = rows
    .map((row) => {
      const option = [...row.commitOptions].sort((left, right) => {
        if (left.matchType !== right.matchType)
          return left.matchType === "exact" ? -1 : 1;
        return left.locationName.localeCompare(right.locationName);
      }).find(source => source.quantity > (plannedByLot.get(source.inventoryItemId) ?? 0));
      if (!option) return null;
      const alreadyPlanned = plannedByLot.get(option.inventoryItemId) ?? 0;
      const quantity = Math.min(row.commitmentMissing, option.quantity - alreadyPlanned);
      if (quantity <= 0) return null;
      plannedByLot.set(option.inventoryItemId, alreadyPlanned + quantity);
      return {
        deckCardId: row.id,
        inventoryItemId: option.inventoryItemId,
        sourceRevision: option.revision,
        quantity,
        cardName: row.cardName,
        source: deckCommitSourceLabel(option),
        availableExact: row.availableExact,
        availableOther: row.availableOther,
        alreadyCommitted: row.committedToThisDeck,
        needed: row.quantity,
        remainingMissing: Math.max(0, row.commitmentMissing - quantity),
        warning:
          option.matchType === "exact"
            ? ""
            : "Only the committed copies will use this printing.",
      };
    })
    .filter((move): move is NonNullable<typeof move> => Boolean(move));

  function selectIds(ids: string[]) {
    setSelected(new Set(ids));
    setPreview(null);
    setMessage("");
  }

  function toggleSelected(rowId: string, checked: boolean) {
    setSelected((current) => {
      const next = new Set(current);
      if (checked) next.add(rowId);
      else next.delete(rowId);
      return next;
    });
  }

  async function loadPreview(mode: "owned" | "cheapest", rowIds: string[]) {
    if (!canEdit) return;
    if (!rowIds.length) {
      setMessage("Select at least one deck row first.");
      return;
    }
    setPending(`Previewing ${mode} printing changes…`);
    setMessage("");
    try {
      const res = await fetch(`/api/decks/${deckId}/optimize-preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode, rowIds }),
      });
      if (!res.ok)
        throw new Error((await res.json()).error ?? "Preview failed.");
      const json = (await res.json()) as DeckOptimizationPreview;
      setPreview(json);
      setIncluded(
        new Set(
          json.rows
            .filter((row) => row.willChange)
            .map((row) => row.deckCardId),
        ),
      );
      setMessage(
        `${json.summary.analyzedRows} rows analyzed · ${json.summary.changeRows} changes available · ${json.summary.noChangeRows} unchanged/no suitable change.`,
      );
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Preview failed.");
    } finally {
      setPending("");
    }
  }

  async function applyPreview() {
    if (!preview || !canEdit) return;
    setPending("Applying printing changes…");
    setMessage("");
    try {
      const changes = preview.rows
        .filter(
          (row) =>
            row.willChange && row.proposed && included.has(row.deckCardId),
        )
        .map((row) => ({
          deckCardId: row.deckCardId,
          proposedCardId: row.proposed!.cardId,
          include: true,
        }));
      const res = await fetch(`/api/decks/${deckId}/optimize-apply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ changes }),
      });
      if (!res.ok) throw new Error((await res.json()).error ?? "Apply failed.");
      const result = (await res.json()) as {
        updatedRows: number;
        mergedRows: number;
      };
      setMessage(
        `Applied printing changes: ${result.updatedRows} rows updated · ${result.mergedRows} rows merged.`,
      );
      setSelected(new Set());
      setPreview(null);
      window.location.reload();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Apply failed.");
    } finally {
      setPending("");
    }
  }

  async function bulkMove() {
    const rowIds = [...selected];
    if (!rowIds.length || !canEdit) return;
    setPending("Moving selected rows…");
    setMessage("");
    try {
      const res = await fetch(`/api/decks/${deckId}/bulk-move`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          rowIds,
          section: moveSection,
          destinationLocationId: returnDestinationId,
          destinationLocationSection: returnSection,
          maybeboardCommittedMode: bulkHandling,
        }),
      });
      if (!res.ok)
        throw new Error((await res.json()).error ?? "Bulk move failed.");
      const result = (await res.json()) as {
        movedRows: number;
        mergedRows: number;
      };
      setMessage(
        `${result.movedRows} rows moved · ${result.mergedRows} rows merged.`,
      );
      setSelected(new Set());
      window.location.reload();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Bulk move failed.");
    } finally {
      setPending("");
    }
  }

  async function bulkRemove() {
    const rowIds = [...selected];
    if (!rowIds.length || !canEdit) return;
    if (
      !confirmAction(
        `Remove ${rowIds.length} deck entries (${selectedQuantity} total cards) from this deck?${selectedCommittedQuantity ? " Committed copies will return to the selected storage destination." : ""}`,
      )
    )
      return;
    setPending("Removing selected rows…");
    setMessage("");
    try {
      const res = await fetch(`/api/decks/${deckId}/bulk-remove`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          rowIds,
          destinationLocationId: returnDestinationId,
          destinationLocationSection: returnSection,
        }),
      });
      if (!res.ok)
        throw new Error((await res.json()).error ?? "Bulk remove failed.");
      const result = (await res.json()) as {
        deletedRows: number;
        deletedQuantity: number;
      };
      setMessage(
        `Removed ${result.deletedRows} rows (${result.deletedQuantity} total cards).`,
      );
      setSelected(new Set());
      window.location.reload();
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Bulk remove failed.",
      );
    } finally {
      setPending("");
    }
  }

  async function returnSelectedCommitted() {
    const rowIds = [...selected];
    if (!rowIds.length || !canEdit) return;
    if (!returnDestinationId) {
      setMessage(
        "Choose a destination location for returned committed inventory.",
      );
      return;
    }
    setPending("Returning selected committed cards…");
    setMessage("");
    try {
      const res = await fetch(`/api/decks/${deckId}/return-committed`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          rowIds,
          destinationLocationId: returnDestinationId,
          destinationLocationSection: returnSection,
        }),
      });
      if (!res.ok)
        throw new Error((await res.json()).error ?? "Return failed.");
      const result = (await res.json()) as {
        movedEntries: number;
        movedCards: number;
        skippedRows: number;
        destinationLocationName: string;
      };
      setMessage(
        `Returned ${result.movedCards} committed cards from ${result.movedEntries} inventory entries. Skipped ${result.skippedRows} selected rows with no committed copies.`,
      );
      setSelected(new Set());
      window.location.reload();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Return failed.");
    } finally {
      setPending("");
    }
  }
  return (
    <section className="space-y-4" id="deck-workspace">
      {canEdit && showPrivateInventory && (bulkCommitOpen
        ? <BulkCommitPreview deckId={deckId} moves={bulkCommitMoves} cancel={() => setBulkCommitOpen(false)} />
        : bulkCommitMoves.length > 0 && <button type="button" className={filterButtonClass}
            onClick={() => setBulkCommitOpen(true)}>Preview available copies for this deck</button>)}
      {moveNotice && <p role="status" className="app-panel p-3">{moveNotice}</p>}
      <form
        aria-label="Filter deck cards"
        className="app-panel flex flex-wrap items-end gap-3 p-3"
        onSubmit={(event) => event.preventDefault()}
      >
        <label className="min-w-0 flex-1 text-sm">
          Search deck cards
          <input
            type="search"
            value={filters.query}
            maxLength={200}
            onChange={(event) => setCardFilter("cardQ", event.target.value)}
            className={cn(filterInputClass, "mt-1 w-full")}
            placeholder="Card name…"
          />
        </label>
        <label className="text-sm">
          Filter section
          <select
            value={filters.section}
            onChange={(event) =>
              setCardFilter("cardSection", event.target.value)
            }
            className={cn(filterSelectClass, "mt-1 block")}
          >
            <option value="">All sections</option>
            {sections.map((section) => (
              <option key={section} value={section}>
                {deckSectionLabel(section)}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          Filter card type
          <select
            value={filters.type}
            onChange={(event) => setCardFilter("cardType", event.target.value)}
            className={cn(filterSelectClass, "mt-1 block")}
          >
            <option value="">All types</option>
            {deckCardTypes.map((type) => (
              <option key={type} value={type}>
                {type}
              </option>
            ))}
          </select>
        </label>
        {showPrivateInventory || canFilterPool ? (
          <label className="text-sm">
            {showPrivateInventory
              ? "Filter inventory status"
              : "Filter League pool status"}
            <select
              value={filters.status}
              onChange={(event) =>
                setCardFilter("cardStatus", event.target.value)
              }
              className={cn(filterSelectClass, "mt-1 block")}
            >
              <option value="all">All entries</option>
              {showPrivateInventory ? (
                <>
                  <option value="missing">Missing copies</option>
                  <option value="exact">Enough exact copies</option>
                  <option value="other">Other printings owned</option>
                  <option value="committed">Committed copies</option>
                </>
              ) : null}
              {canFilterPool ? (
                <>
                  <option value="pool-exact">Exact printing in pool</option>
                  <option value="pool-other">Other printing in pool</option>
                  <option value="pool-outside">Outside pool</option>
                </>
              ) : null}
            </select>
          </label>
        ) : null}
        {filtersActive ? (
          <button
            type="button"
            onClick={clearCardFilters}
            className={filterButtonClass}
          >
            Clear card filters
          </button>
        ) : null}
        <p className="app-muted basis-full text-sm" role="status">
          Showing {filteredRows.length} of {rows.length} deck entries ·{" "}
          {filteredRows.reduce((total, row) => total + row.quantity, 0)}{" "}
          matching copies.
          {hiddenSelectedCount
            ? ` ${hiddenSelectedCount} selected entries are outside these filters; bulk actions still include them.`
            : ""}
        </p>
      </form>
      {outsidePoolRows.length ? (
        <div
          className="rounded border border-amber-700 bg-amber-950/20 p-3 text-sm text-amber-200"
          role="status"
        >
          <p className="font-semibold">Outside League pool</p>
          <p>
            These cards are saved in the decklist, but no printing is currently
            in a linked League inventory location:
          </p>
          <ul className="mt-1 list-inside list-disc">
            {outsidePoolRows.slice(0, 3).map((row) => (
              <li key={row.id}>
                {row.quantity} {row.cardName}
              </li>
            ))}
          </ul>
          {outsidePoolRows.length > 3 ? (
            <button
              type="button"
              className={cn(filterButtonClass, "mt-2")}
              onClick={() =>
                changeBrowse((params) => {
                  for (const key of ["cardQ", "cardSection", "cardType"])
                    params.delete(key);
                  params.set("cardStatus", "pool-outside");
                })
              }
            >
              Show all {outsidePoolRows.length} outside-pool entries
            </button>
          ) : null}
        </div>
      ) : null}
      <div className="app-panel p-2">
        <div className="flex flex-wrap items-end gap-3">
          <div className="pb-2 text-xs font-semibold uppercase tracking-wide text-amber-200">
            Builder
          </div>
          {actionControls}
          {canEdit ? (
            <>
              <button
                type="button"
                id="bulk-edit"
                className="deck-workspace-button"
                onClick={() => setSelectionOpen(true)}
              >
                Selection
                {selectedRows.length
                  ? ` (${selectedRows.length})`
                  : " & printing tools"}
              </button>
              {selectionOpen ? (
                <DeckWorkspaceDialog workspace
                  title="Selection & printing tools"
                  onClose={() => setSelectionOpen(false)}
                >
                  <div className="grid gap-2 text-sm">
                    <p className="app-muted">
                      Selections stay selected when filters change. Current-view
                      selection uses matching entries; missing/ownership
                      shortcuts use the entire deck.
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        className={cn(filterButtonClass, "px-2 py-1")}
                        onClick={() =>
                          selectIds(currentGroupRows.map((row) => row.id))
                        }
                      >
                        Select all in current view
                      </button>
                      <button
                        type="button"
                        className={cn(filterButtonClass, "px-2 py-1")}
                        onClick={() => selectIds(missingIds)}
                      >
                        Select all missing
                      </button>
                      <button
                        type="button"
                        className={cn(filterButtonClass, "px-2 py-1")}
                        onClick={() => selectIds(unownedExactIds)}
                      >
                        Select all unowned exact printings
                      </button>
                      <button
                        type="button"
                        className={cn(filterButtonClass, "px-2 py-1")}
                        onClick={() => selectIds([])}
                      >
                        Clear selection
                      </button>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        className={cn(
                          filterPrimaryButtonClass,
                          "border-emerald-700 px-2 py-1 text-emerald-100 hover:bg-emerald-950/40",
                        )}
                        disabled={Boolean(pending)}
                        onClick={() => loadPreview("owned", otherOwnedIds)}
                      >
                        Preview missing to owned
                      </button>
                      <button
                        type="button"
                        className={cn(
                          filterButtonClass,
                          "px-2 py-1 text-cyan-100",
                        )}
                        disabled={Boolean(pending)}
                        onClick={() => loadPreview("cheapest", missingIds)}
                      >
                        Preview missing to cheapest
                      </button>
                    </div>
                    {selectedRows.length ? (
                      <div className="grid gap-2 rounded-md border border-cyan-900 bg-cyan-950/20 p-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <strong>{selectedRows.length} rows selected</strong>
                          <span className="text-stone-300">
                            {selectedQuantity} deck-list cards /{" "}
                            {selectedCommittedQuantity} physically committed
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            className={cn(
                              filterPrimaryButtonClass,
                              "border-emerald-700 px-2 py-1 text-emerald-100 hover:bg-emerald-950/40",
                            )}
                            disabled={Boolean(pending)}
                            onClick={() => loadPreview("owned", [...selected])}
                          >
                            Switch selected to owned printings
                          </button>
                          <button
                            type="button"
                            className={cn(
                              filterButtonClass,
                              "px-2 py-1 text-cyan-100",
                            )}
                            disabled={Boolean(pending)}
                            onClick={() =>
                              loadPreview("cheapest", [...selected])
                            }
                          >
                            Switch selected to cheapest printings
                          </button>
                        </div>
                        <div className="space-y-3">
                          <label className={filterFieldClass}>Selected card action
                            <select value={bulkTask} onChange={event => setBulkTask(event.target.value)} className={cn(filterSelectClass, "block w-full")}>
                              <option value="move">Change deck section</option>
                              {showPrivateInventory && <option value="return">Return physical copies to storage</option>}
                              <option value="remove">Remove deck entries</option>
                            </select>
                          </label>
                          {bulkTask === "move" && <label className={filterFieldClass}>Destination deck section
                            <select aria-label="Move selected to section" value={moveSection}
                              onChange={event => setMoveSection(event.target.value as DeckSection)} className={cn(filterSelectClass,"block w-full")}>
                              {sections.map(section => <option key={section} value={section}>{deckSectionLabel(section)}</option>)}
                            </select></label>}
                          {bulkTask === "move" && moveSection === DeckSection.MAYBEBOARD && selectedCommittedQuantity > 0 &&
                            <label className={filterFieldClass}>Physical copies
                              <select value={bulkHandling} onChange={event => setBulkHandling(event.target.value)} className={cn(filterSelectClass,"block w-full")}>
                                <option value="keep">Keep in deck</option><option value="return">Return to storage</option>
                              </select></label>}
                          {selectedCommittedQuantity > 0 && (bulkTask !== "move" || (moveSection === DeckSection.MAYBEBOARD && bulkHandling === "return")) &&
                            <DeckStorageDestination locations={returnLocations} locationId={returnDestinationId} sectionName={returnSection}
                              onLocationChange={setReturnDestinationId} onSectionChange={setReturnSection} incomingQuantity={selectedCommittedQuantity} />}
                          <button type="button" className={filterPrimaryButtonClass} disabled={Boolean(pending) ||
                            (bulkTask === "return" && !selectedCommittedQuantity) ||
                            (selectedCommittedQuantity > 0 && !returnDestinationId && (bulkTask !== "move" || (moveSection === DeckSection.MAYBEBOARD && bulkHandling === "return")))}
                            onClick={bulkTask === "move" ? bulkMove : bulkTask === "return" ? returnSelectedCommitted : bulkRemove}>
                            {bulkTask === "move" ? "Move selected" : bulkTask === "return" ? "Return selected committed cards" : "Remove selected"}
                          </button>
                        </div>
                      </div>
                    ) : null}
                    <p className="text-sm text-stone-400" aria-live="polite">
                      {pending ||
                        message ||
                        "Select cards to move, remove, or preview printing optimization without changing inventory."}
                    </p>
                  </div>
                </DeckWorkspaceDialog>
              ) : null}
            </>
          ) : null}
          <label className={filterFieldClass}>
            View
            <select
              value={viewMode}
              onChange={(event) =>
                setViewMode(event.target.value as DeckViewMode)
              }
              className={cn(filterSelectClass, "ml-2")}
            >
              <option value="">Use default ({viewModes.find(mode => mode.value === fallbackView)?.label})</option>
              {viewModes.map((mode) => (
                <option key={mode.value} value={mode.value}>
                  {mode.label}
                </option>
              ))}
            </select>
          </label>
          <label className={filterFieldClass}>
            Group by
            <select
              value={groupMode}
              onChange={(event) =>
                setGroupMode(event.target.value as DeckGroupMode)
              }
              className={cn(filterSelectClass, "ml-2")}
            >
              {groupModes.map((mode) => (
                <option key={mode.value} value={mode.value}>
                  {mode.label}
                </option>
              ))}
            </select>
          </label>
          <label className={filterFieldClass}>
            Sort by
            <select
              value={sortMode}
              onChange={(event) =>
                setSortMode(event.target.value as DeckSortMode)
              }
              className={cn(filterSelectClass, "ml-2")}
            >
              {sortModes.map((mode) => (
                <option key={mode.value} value={mode.value}>
                  {mode.label}
                </option>
              ))}
            </select>
          </label>
          <div className="pb-2 text-sm text-stone-400">
            {totalQuantity} cards ·{" "}
            {rows.length} rows
          </div>
        </div>
      </div>

      {!canEdit ? (
        <p className="app-panel p-3 text-sm text-stone-400">
          Read-only deck view. You can change view, grouping, sorting, and open
          card details; editing and inventory locations are hidden.
        </p>
      ) : null}

      {canEdit && preview ? (
        <OptimizationPreview
          preview={preview}
          included={included}
          setIncluded={setIncluded}
          applyPreview={applyPreview}
          cancel={() => setPreview(null)}
          pending={Boolean(pending)}
        />
      ) : null}

      <div className="grid gap-4 xl:grid-cols-[18rem_minmax(0,1fr)]">
        <DeckPreviewRail
          row={previewRow}
          showLocations={showPrivateInventory}
          showOwnership={showOwnership}
        />
        {viewMode === "compact" ? (
          <CompactDeckView
            deckId={deckId}
            groups={groups}
            sections={sections}
            canEdit={canEdit}
            selected={selected}
            expanded={expanded}
            setExpanded={setExpanded}
            onMove={setMoving}
            setPreviewRowId={setPreviewRowId}
            toggleSelected={toggleSelected}
            previewOwned={(rowId) => loadPreview("owned", [rowId])}
            previewCheapest={(rowId) => loadPreview("cheapest", [rowId])}
            showOwnership={showOwnership}
            showPrivateInventory={showPrivateInventory}
            returnLocations={returnLocations}
          />
        ) : viewMode === "text" ? (
          <TextDeckView
            deckId={deckId}
            groups={groups}
            sections={sections}
            canEdit={canEdit}
            selected={selected}
            expanded={expanded}
            setExpanded={setExpanded}
            onMove={setMoving}
            setPreviewRowId={setPreviewRowId}
            toggleSelected={toggleSelected}
            previewOwned={(rowId) => loadPreview("owned", [rowId])}
            previewCheapest={(rowId) => loadPreview("cheapest", [rowId])}
            showOwnership={showOwnership}
            showPrivateInventory={showPrivateInventory}
            returnLocations={returnLocations}
          />
        ) : (
          <VisualDeckView
            deckId={deckId}
            groups={groups}
            sections={sections}
            canEdit={canEdit}
            selected={selected}
            expanded={expanded}
            setExpanded={setExpanded}
            onMove={setMoving}
            setPreviewRowId={setPreviewRowId}
            toggleSelected={toggleSelected}
            previewOwned={(rowId) => loadPreview("owned", [rowId])}
            previewCheapest={(rowId) => loadPreview("cheapest", [rowId])}
            mode={viewMode}
            showOwnership={showOwnership}
            showPrivateInventory={showPrivateInventory}
            returnLocations={returnLocations}
          />
        )}
      </div>

      {canEdit && moveRow && <DeckMoveWorkspace key={moveRow.id} deckId={deckId} row={moveRow}
        sections={sections} locations={returnLocations} physical={showPrivateInventory}
        onClose={() => setMoving(null)} onSaved={notice => {
          setMoving(null); setMoveNotice(notice); router.refresh();
        }} />}
      <DeckEntryDrawer
        onMove={id => { setExpanded(null); setMoving(id); }}
        deckId={deckId}
        row={selectedDrawerRow}
        sections={sections}
        canEdit={canEdit}
        showPrivateInventory={showPrivateInventory}
        returnLocations={returnLocations}
        cardSearchEndpoint={cardSearchEndpoint}
        onClose={() => setExpanded(null)}
        previewOwned={(rowId) => loadPreview("owned", [rowId])}
        previewCheapest={(rowId) => loadPreview("cheapest", [rowId])}
      />

      {rows.length > 0 && filteredRows.length === 0 ? (
        <p className="app-panel p-4">
          No deck entries match these filters.{" "}
          <button
            type="button"
            onClick={clearCardFilters}
            className={filterButtonClass}
          >
            Clear card filters
          </button>
        </p>
      ) : null}
      {rows.length === 0 ? (
        <p className="rounded border border-zinc-800 p-4 text-zinc-400">
          No cards in this deck yet.
        </p>
      ) : null}
    </section>
  );
}

type DeckViewProps = {
  deckId: string;
  groups: Array<{ label: string; rows: DeckEditorRow[]; quantity: number }>;
  sections: DeckSection[];
  canEdit: boolean;
  selected: Set<string>;
  expanded: string | null;
  setExpanded: (id: string | null) => void;
  onMove: (id: string) => void;
  setPreviewRowId: (id: string) => void;
  toggleSelected: (rowId: string, checked: boolean) => void;
  previewOwned: (rowId: string) => void;
  previewCheapest: (rowId: string) => void;
  showPrivateInventory: boolean;
  showOwnership: boolean;
  returnLocations: DeckReturnLocation[];
};

function DeckPreviewRail({
  row,
  showLocations,
  showOwnership,
}: {
  row: DeckEditorRow | null;
  showOwnership: boolean;
  showLocations: boolean;
}) {
  if (!row) {
    return (
      <aside className="hidden xl:block">
        <div className="sticky top-4 rounded-lg border border-[#2a332d] bg-[#101614] p-3 text-sm text-stone-500">
          Hover a card to preview it.
        </div>
      </aside>
    );
  }
  return (
    <aside className="hidden xl:block">
      <div className="sticky top-4 space-y-3 rounded-lg border border-[#2a332d] bg-[#101614] p-3 shadow-xl shadow-black/20">
        <DeckCardImageFlipper key={row.id} row={row} />
        <div>
          <h2 className="text-base font-semibold text-cyan-100">
            {row.cardName}
          </h2>
          <p className="mt-1 text-xs text-stone-400">
            {row.quantity} in {deckSectionLabel(row.section)}
          </p>
          <div className="mt-1">
            <ManaCost value={row.card?.manaCost ?? null} />
          </div>
        </div>
        <div className="grid gap-2 text-xs">
          <PreviewDetail
            label="Type"
            value={row.card?.typeLine ?? row.matchType}
          />
          <PreviewDetail
            label="Printing"
            value={
              row.card
                ? `${row.card.setCode.toUpperCase()} #${row.card.collectorNumber} · ${row.card.rarity}`
                : "No selected printing"
            }
          />
          <PreviewDetail label="Price" value={priceLabel(row.card?.prices)} />
          {showLocations ? (
            <PreviewDetail
              label="Committed"
              value={`${row.committedToThisDeck}/${row.quantity}`}
            />
          ) : null}
          {showOwnership && <PreviewDetail
            label="Available"
            value={`${row.available} total · ${row.availableExact} exact · ${row.availableOther} other`}
          />}
          {showLocations && row.locationSummary ? (
            <PreviewDetail label="Locations" value={row.locationSummary} />
          ) : null}
        </div>
        <div className="flex flex-wrap gap-1">
          {showOwnership && listStatusBadges(row, showLocations)}
        </div>
        {row.notes ? (
          <p className="rounded border border-[#2a332d] bg-[#0d1210] p-2 text-xs text-stone-400">
            {row.notes}
          </p>
        ) : null}
      </div>
    </aside>
  );
}

function PreviewDetail({ label, value }: { label: string; value: string }) {
  return (
    <div className="grid grid-cols-[5.5rem_minmax(0,1fr)] gap-2">
      <span className="text-stone-500">{label}</span>
      <span className="min-w-0 text-stone-200">{value}</span>
    </div>
  );
}

function CompactDeckView(props: DeckViewProps) {
  return (
    <div className="columns-1 gap-3 [column-fill:_balance] md:columns-2 xl:columns-3 2xl:columns-4">
      {props.groups.map((group) => (
        <section
          key={group.label}
          className="mb-3 inline-block w-full break-inside-avoid rounded-md border border-[#2a332d] bg-[#101614]"
        >
          <CompactGroupHeader
            label={group.label}
            rows={group.rows}
            quantity={group.quantity}
          />
          <div className="divide-y divide-[#222a25]">
            {group.rows.map((row) => (
              <CompactDeckRow key={row.id} row={row} {...props} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

function CompactDeckRow({
  row,
  ...props
}: { row: DeckEditorRow } & DeckViewProps) {
  const expanded = props.expanded === row.id;
  const fullyCommitted = props.showPrivateInventory && isFullyCommitted(row);
  const ownedStatus = row.isBasicLand
    ? "Basic land covered"
    : fullyCommitted
      ? "Committed"
      : ownershipStatus(row);
  const ownedTone = fullyCommitted
    ? "bg-emerald-500"
    : ownedStatus === "Owned exact" || ownedStatus === "Basic land"
      ? "bg-emerald-500"
      : ownedStatus === "Owned other printing"
        ? "bg-cyan-400"
        : ownedStatus === "Partial"
          ? "bg-amber-400"
          : "bg-red-500";
  return (
    <div
      className={cn(
        "grid grid-cols-[auto_auto_minmax(0,1fr)_auto] items-center gap-1 px-2 py-1 text-xs hover:bg-emerald-950/20",
        expanded && "bg-cyan-950/20",
      )}
      onMouseEnter={() => props.setPreviewRowId(row.id)}
    >
      {props.canEdit ? (
        <input
          aria-label={`Select ${row.cardName}`}
          type="checkbox"
          checked={props.selected.has(row.id)}
          onChange={(event) =>
            props.toggleSelected(row.id, event.target.checked)
          }
        />
      ) : (
        <span className="h-3 w-3" />
      )}
      <span className="w-5 text-right font-semibold text-stone-100">
        {row.quantity}
      </span>
      <button
        type="button"
        className="min-w-0 truncate text-left font-medium text-cyan-100 hover:text-amber-100 hover:underline"
        onClick={() => props.setExpanded(row.id)}
        onFocus={() => props.setPreviewRowId(row.id)}
        title={row.cardName}
      >
        {row.cardName}
      </button>
      <div className="flex items-center gap-1">
        {props.showOwnership && <span
          className={cn("h-2 w-2 rounded-full", ownedTone)}
          title={ownedStatus}
        />}
        {props.showPrivateInventory && !fullyCommitted ? (
          <span
            className={cn(
              "h-2 w-2 rounded-full",
              row.committedToThisDeck > 0 ? "bg-amber-300" : "bg-red-500",
            )}
            title={
              row.committedToThisDeck > 0
                ? "Partially committed"
                : "Not fully committed"
            }
          />
        ) : null}
        {props.canEdit && <button type="button" aria-label={`Move ${row.cardName} from ${deckSectionLabel(row.section)}`}
          className={filterButtonClass} onClick={() => props.onMove(row.id)}>Move</button>}
        <button
          type="button"
          className="rounded px-1 text-[11px] text-stone-400 hover:bg-[#1b241f] hover:text-cyan-100"
          onClick={() => props.setExpanded(row.id)}
          aria-label={`Open details for ${row.cardName}`}
        >
          ...
        </button>
      </div>
      <div className="col-start-3 flex min-w-0 items-center gap-1 text-[11px] text-stone-500">
        <span>{deckSectionLabel(row.section)}</span>
        <ManaCost value={row.card?.manaCost ?? null} />
      </div>
    </div>
  );
}

function CompactGroupHeader({
  label,
  rows,
  quantity,
}: {
  label: string;
  rows: DeckEditorRow[];
  quantity: number;
}) {
  return (
    <div className="flex items-center justify-between gap-2 border-b border-[#2a332d] bg-[#121915] px-2 py-1">
      <h2 className="truncate text-sm font-semibold text-stone-100">{label}</h2>
      <span className="whitespace-nowrap text-xs text-stone-400">
        {quantity} / {rows.length}
      </span>
    </div>
  );
}

function TextDeckView(props: DeckViewProps) {
  return (
    <div className="space-y-3">
      {props.groups.map((group) => (
        <section key={group.label} className="app-panel overflow-hidden">
          <GroupHeader
            label={group.label}
            rows={group.rows}
            quantity={group.quantity}
          />
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead className="text-left text-stone-300">
                <tr>
                  {props.canEdit ? (
                    <th className="px-2 py-1.5">Select</th>
                  ) : null}
                  <th className="px-2 py-1.5">Qty</th>
                  <th className="px-2 py-1.5">Card</th>
                  <th className="px-2 py-1.5">Mana</th>
                  <th className="px-2 py-1.5">Type</th>
                  <th className="px-2 py-1.5">Section</th>
                  {props.showOwnership && <th className="px-2 py-1.5">Owned</th>}
                  {props.showPrivateInventory ? (
                    <th className="px-2 py-1.5">Commit</th>
                  ) : null}
                  <th className="px-2 py-1.5">Price</th>
                  <th className="px-2 py-1.5">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {group.rows.map((row) => (
                  <TextDeckRow key={row.id} row={row} {...props} />
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ))}
    </div>
  );
}

function TextDeckRow({
  row,
  ...props
}: { row: DeckEditorRow } & DeckViewProps) {
  const expanded = props.expanded === row.id;
  return (
    <tr
      className={cn(
        "border-t border-[#252d28] align-middle hover:bg-emerald-950/20",
        expanded && "bg-cyan-950/20",
      )}
      onMouseEnter={() => props.setPreviewRowId(row.id)}
    >
      {props.canEdit ? (
        <td className="px-2 py-1.5">
          <input
            aria-label={`Select ${row.cardName}`}
            type="checkbox"
            checked={props.selected.has(row.id)}
            onChange={(event) =>
              props.toggleSelected(row.id, event.target.checked)
            }
          />
        </td>
      ) : null}
      <td className="whitespace-nowrap px-2 py-1.5 text-right font-semibold text-stone-100">
        {row.quantity}
      </td>
      <td className="min-w-[220px] px-2 py-1.5">
        <button
          type="button"
          className="text-left font-medium text-cyan-100 hover:text-amber-100 hover:underline"
          onClick={() => props.setExpanded(row.id)}
          onFocus={() => props.setPreviewRowId(row.id)}
        >
          {row.cardName}
        </button>
        {row.card ? (
          <div className="text-[11px] text-stone-500">
            {row.card.setCode.toUpperCase()} #{row.card.collectorNumber}
          </div>
        ) : null}
      </td>
      <td className="whitespace-nowrap px-2 py-1.5 text-xs text-stone-300">
        <ManaCost value={row.card?.manaCost ?? null} />
      </td>
      <td className="max-w-[20rem] px-2 py-1.5 text-xs text-stone-300">
        <span className="line-clamp-1">
          {row.card?.typeLine ?? row.matchType}
        </span>
      </td>
      <td className="whitespace-nowrap px-2 py-1.5 text-xs text-stone-300">
        {deckSectionLabel(row.section)}
      </td>
      {props.showOwnership && <td className="px-2 py-1.5">
        {listOwnershipBadge(row, props.showPrivateInventory)}
      </td>}
      {props.showPrivateInventory ? (
        <td className="px-2 py-1.5">{listCommitmentBadge(row)}</td>
      ) : null}
      <td className="whitespace-nowrap px-2 py-1.5 text-xs text-stone-300">
        {priceLabel(row.card?.prices)}
      </td>
      <td className="px-2 py-1.5 text-right">
        <CardActions
          move={props.canEdit ? () => props.onMove(row.id) : undefined}
          name={`${row.cardName} from ${deckSectionLabel(row.section)}`}
          expanded={expanded}
          toggleExpanded={() => props.setExpanded(row.id)}
        />
      </td>
    </tr>
  );
}

function VisualDeckView(props: DeckViewProps & { mode: "grid" | "spoiler" }) {
  const tileClass = props.mode === "spoiler" ? "w-56" : "w-40";
  return (
    <div className="space-y-4">
      {props.groups.map((group) => (
        <section key={group.label} className="app-panel p-3">
          <GroupHeader
            label={group.label}
            rows={group.rows}
            quantity={group.quantity}
          />
          <div className="mt-3 flex flex-wrap gap-3">
            {group.rows.map((row) => {
              const expanded = props.expanded === row.id;
              return (
                <article
                  key={row.id}
                  className={cn(
                    tileClass,
                    "app-card p-2",
                    expanded && "ring-1 ring-cyan-600",
                  )}
                  onMouseEnter={() => props.setPreviewRowId(row.id)}
                >
                  {props.canEdit ? (
                    <input
                      aria-label={`Select ${row.cardName}`}
                      type="checkbox"
                      checked={props.selected.has(row.id)}
                      onChange={(event) =>
                        props.toggleSelected(row.id, event.target.checked)
                      }
                    />
                  ) : null}
                  <DeckCardImageFlipper row={row} className="mt-1" />
                  <button
                    type="button"
                    className="mt-1 block w-full text-left"
                    onClick={() => props.setExpanded(expanded ? null : row.id)}
                    onFocus={() => props.setPreviewRowId(row.id)}
                  >
                    <div className="mt-2 font-semibold text-cyan-100">
                      {row.quantity} {row.cardName}
                    </div>
                    <div className="text-xs text-stone-400">
                      {row.card?.setCode.toUpperCase() ?? "—"} ·{" "}
                      {priceLabel(row.card?.prices)}
                    </div>
                  </button>
                  <div className="mt-2 flex flex-wrap gap-1">
                    {props.showOwnership && listStatusBadges(row, props.showPrivateInventory)}
                  </div>
                  <div className="mt-2">
                    <CardActions
          move={props.canEdit ? () => props.onMove(row.id) : undefined}
          name={`${row.cardName} from ${deckSectionLabel(row.section)}`}
                      expanded={expanded}
                      toggleExpanded={() => props.setExpanded(row.id)}
                    />
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}

function GroupHeader({
  label,
  rows,
  quantity,
}: {
  label: string;
  rows: DeckEditorRow[];
  quantity: number;
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#2a332d] bg-[#121915] px-3 py-2">
      <h2 className="text-xl font-semibold">
        {label}{" "}
        <span className="text-sm text-stone-400">
          ({quantity} cards · {rows.length} rows)
        </span>
      </h2>
    </div>
  );
}

function CardActions({
  name, move, expanded,
  toggleExpanded,
}: {
  name: string;
  move?: () => void;
  expanded: boolean;
  toggleExpanded: () => void;
}) {
  return (
    <span className="inline-flex flex-wrap gap-2">
    {move && <button type="button" className={filterButtonClass} aria-label={`Move ${name}`} onClick={move}>Move</button>}
    <button
      type="button"
      className="rounded-md border border-[#364139] px-2 py-1 text-xs text-stone-200 hover:border-cyan-700 hover:text-cyan-100"
      onClick={toggleExpanded}
      aria-label={
        expanded ? "Deck entry details open" : "Open deck entry details"
      }
    >
      {expanded ? "Details open" : "Details"}
    </button></span>
  );
}

function DeckEntryDrawer({
  deckId,
  row,
  sections,
  canEdit,
  showPrivateInventory,
  returnLocations,
  cardSearchEndpoint,
  onMove,
  onClose,
  previewOwned,
  previewCheapest,
}: {
  deckId: string;
  row: DeckEditorRow | null;
  sections: DeckSection[];
  canEdit: boolean;
  showPrivateInventory: boolean;
  returnLocations: DeckReturnLocation[];
  cardSearchEndpoint: string;
  onMove: (id: string) => void;
  onClose: () => void;
  previewOwned: (rowId: string) => void;
  previewCheapest: (rowId: string) => void;
}) {
  const [activeTab, setActiveTab] = useState<
    "overview" | "inventory" | "commit"
  >("overview");
  const editVersion = JSON.stringify([
    row?.id,
    row?.quantity,
    row?.section,
    row?.notes,
    row?.card?.id,
    row?.committedQuantity,
    row?.commitOptions,
    row?.returnOptions,
    activeTab,
  ]);
  const drawerRef = useRef<HTMLDivElement>(null);
  const { canDiscard, afterReset } = useFormDiscardGuard(
    drawerRef,
    editVersion,
  );
  function closeDrawer() {
    if (canDiscard()) onClose();
  }
  if (!row) return null;
  const tabs = [
    { id: "overview", label: "Overview" },
    ...(showPrivateInventory
      ? [{ id: "inventory" as const, label: "Inventory" }]
      : []),
    ...(canEdit
      ? [
          {
            id: "commit" as const,
            label: "Edit",
          },
        ]
      : []),
  ] as const;

  return (
    <CardDetailDrawer label={row.cardName} onClose={closeDrawer} className="deck-task-dialog">
      <header className="mb-4 flex items-start justify-between gap-3">
        <h2 className="text-lg font-semibold">{row.cardName}</h2>
        <button type="button" autoFocus className="deck-workspace-button" onClick={closeDrawer}>Close</button>
      </header>
      <div ref={drawerRef} onResetCapture={afterReset}>
        <div className="border-b border-zinc-800 pb-3">
          <div>
            <p className="text-xs uppercase tracking-wide text-zinc-500">
              Deck entry details
            </p>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-zinc-400">
              <span>
                {row.quantity} in {deckSectionLabel(row.section)}
              </span>
              <ManaCost value={row.card?.manaCost ?? null} />
              {showPrivateInventory ? commitmentBadge(row) : null}
            </div>
            <p className="hidden text-sm text-zinc-400">
              {row.quantity} × {deckSectionLabel(row.section)} ·{" "}
              {row.card?.typeLine ?? row.matchType}
            </p>
          </div>
        </div>
        <div className="border-b border-zinc-800 pt-3">
          <div
            className="flex flex-wrap gap-2"
            role="tablist"
            aria-label="Deck row details"
          >
            {canEdit && <button type="button" className={filterPrimaryButtonClass}
              onClick={() => { if (canDiscard()) onMove(row.id); }}>Move cards</button>}
            {tabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                className={cn(
                  "rounded-t border border-b-0 border-zinc-800 px-3 py-2 text-sm text-zinc-300",
                  activeTab === tab.id
                    ? "bg-zinc-900 text-sky-100"
                    : "bg-zinc-950 hover:bg-zinc-900",
                )}
                onClick={() => {
                  if (tab.id !== activeTab && canDiscard())
                    setActiveTab(tab.id);
                }}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>
        <div className="space-y-3 pt-4">
          {activeTab === "overview" && !row.leaguePoolStatus && showPrivateInventory &&
            <PersonalCardDetail target={{ name: row.cardName, cardId: row.card?.id }} />}
          <RowEditor
            deckId={deckId}
            row={row}
            sections={sections}
            canEdit={canEdit}
            showPrivateInventory={showPrivateInventory}
            returnLocations={returnLocations}
            cardSearchEndpoint={cardSearchEndpoint}
            activeTab={activeTab}
            previewOwned={previewOwned}
            previewCheapest={previewCheapest}
          />
        </div>
      </div>
    </CardDetailDrawer>
  );
}

function RowEditor({
  deckId,
  row,
  sections,
  canEdit,
  showPrivateInventory,
  returnLocations,
  cardSearchEndpoint,
  activeTab,
  previewOwned,
  previewCheapest,
}: {
  deckId: string;
  row: DeckEditorRow;
  sections: DeckSection[];
  canEdit: boolean;
  showPrivateInventory: boolean;
  returnLocations: DeckReturnLocation[];
  cardSearchEndpoint: string;
  activeTab: "overview" | "inventory" | "commit";
  previewOwned: (rowId: string) => void;
  previewCheapest: (rowId: string) => void;
}) {
  return (
    <div className="min-w-0 space-y-4">
      {activeTab === "overview" && <div>
        <DeckCardImageFlipper key={row.id} row={row} className="max-w-36" />
      </div>}
      <div className="space-y-3">
        {activeTab === "overview" ? (
          <div className="space-y-3">
            <h3 className="text-lg font-semibold text-sky-100">
              {row.cardName}
            </h3>
            <p className="text-sm text-zinc-300">
              {row.card?.typeLine ?? "No selected printing"}
            </p>
            <p className="text-sm text-zinc-400">
              {row.card
                ? `${row.card.setCode.toUpperCase()} #${row.card.collectorNumber} · ${row.card.rarity} · ${priceLabel(row.card.prices)}`
                : "Generic card row"}
            </p>
            {showPrivateInventory ? (
              <>
                <div className="mt-2">{commitmentBadge(row)}</div>

              </>
            ) : null}
          </div>
        ) : null}
        {activeTab === "inventory" ? (
          <div className="space-y-3">
            <InventoryBreakdown
              row={row}
              showPrivateInventory={showPrivateInventory}
            />
            {canEdit ? (
              <div className="flex flex-wrap gap-2 rounded border border-zinc-800 bg-zinc-900/40 p-2 text-sm">
                <button
                  type="button"
                  className={cn(
                    filterPrimaryButtonClass,
                    "px-2 py-1 border-emerald-700 text-emerald-100 hover:bg-emerald-950/40",
                  )}
                  onClick={() => previewOwned(row.id)}
                >
                  Use owned printing
                </button>
                <button
                  type="button"
                  className="rounded border border-sky-700 px-2 py-1 text-sky-100"
                  onClick={() => previewCheapest(row.id)}
                >
                  Use cheapest printing
                </button>
              </div>
            ) : null}
          </div>
        ) : null}
        {canEdit ? (
          <div className="space-y-3">
            {activeTab === "overview" ? (
              <form
                action={updateDeckCard}
                className="grid gap-3 rounded border border-zinc-800 p-3 md:grid-cols-3"
              >
                <input type="hidden" name="deckId" value={deckId} />
                <input type="hidden" name="deckCardId" value={row.id} />
                <label className={filterFieldClass}>
                  Quantity
                  <input
                    name="quantity"
                    type="number"
                    min={Math.max(1, row.committedQuantity)}
                    defaultValue={row.quantity}
                    className={cn(filterInputClass, "mt-1 w-full")}
                  />
                  {row.committedQuantity > 0 && <span className="text-xs">Return committed copies before lowering the quantity below {row.committedQuantity}.</span>}
                </label>
                <input type="hidden" name="section" value={row.section} />
                <label className={cn(filterFieldClass, "md:col-span-3")}>
                  Notes
                  <textarea
                    name="notes"
                    defaultValue={row.notes ?? ""}
                    className={cn(filterTextareaClass, "mt-1 w-full")}
                    rows={3}
                  />
                </label>
                <SubmitButton
                  pendingLabel="Saving…"
                  className={cn(filterPrimaryButtonClass, "md:col-span-2")}
                >
                  Save changes
                </SubmitButton>
              </form>
            ) : null}
            {activeTab === "commit" ? (
              <div className="space-y-3 rounded border border-zinc-800 p-3">
                <PrintingPicker
                  deckId={deckId}
                  row={row}
                  cardSearchEndpoint={cardSearchEndpoint}
                />
                {showPrivateInventory ? (
                  <>
                    <AddRealCopyToDeck deckId={deckId} row={row} />

                  </>
                ) : null}
                <form action={removeDeckCard}>
                  <input type="hidden" name="deckId" value={deckId} />
                  <input type="hidden" name="deckCardId" value={row.id} />
                  {row.committedQuantity > 0 ? (
                    <div className="mb-2">
                      <DeckStorageDestination locations={returnLocations} />
                    </div>
                  ) : null}
                  <SubmitButton
                    pendingLabel="Removing…"
                    className="rounded border border-red-800 px-3 py-2 text-red-200"
                    confirmMessage={
                      row.committedQuantity > 0
                        ? `Return committed copies of ${row.cardName} to the selected location, then remove this deck-list row? Inventory will not be deleted.`
                        : `Remove ${row.cardName} from this deck list? Inventory will not be modified.`
                    }
                  >
                    Remove
                  </SubmitButton>
                </form>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function DeckMoveWorkspace({ deckId, row, sections, locations, physical, onClose, onSaved }: {
  deckId: string; row: DeckEditorRow; sections: DeckSection[]; locations: DeckReturnLocation[];
  physical: boolean; onClose: () => void; onSaved: (notice: string) => void;
}) {
  const [task, setTask] = useState<"section" | "pull" | "return">("section");
  const [section, setSection] = useState(sections.find(value => value !== row.section) ?? row.section);
  const [handling, setHandling] = useState("keep");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [quantity, setQuantity] = useState(String(row.quantity));
  const mayReturn = physical && section === DeckSection.MAYBEBOARD && row.committedQuantity > 0;
  async function submit(fd: FormData) {
    setPending(true);
    setError("");
    try {
      const count = Number(fd.get("quantity"));
      let notice: string;
      if (task === "section") {
        const response = await fetch(`/api/decks/${deckId}/bulk-move`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ rowIds: [row.id], section, quantity: count,
            expectedSection: row.section, expectedQuantity: row.quantity,
            maybeboardCommittedMode: handling, destinationLocationId: fd.get("destinationLocationId"),
            destinationLocationSection: fd.get("destinationLocationSection") }),
        });
        if (!response.ok) throw new Error((await response.json()).error ?? "The deck section could not be changed.");
        notice = `Moved ${count} × ${row.cardName} to ${deckSectionLabel(section)}.`;
      } else {
        const result = await movePhysicalDeckCopy(task, fd);
        if (result.error) throw new Error(result.error);
        const destination = task === "pull" ? "this deck" :
          [locations.find(location => location.id === fd.get("destinationLocationId"))?.name, fd.get("destinationLocationSection")].filter(Boolean).join(" / ");
        notice = `Moved ${count} × ${row.cardName} to ${destination}.`;
      }
      onSaved(notice);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The move could not be saved.");
    } finally { setPending(false); }
  }
  return <DeckWorkspaceDialog workspace title={`Move ${row.cardName}`} onClose={onClose} dismissible={!pending}>
    <p className="mb-4 text-sm">{deckSectionLabel(row.section)} · {row.quantity} listed{physical && ` · ${row.committedQuantity} physically in deck`}</p>
    <fieldset disabled={pending} className="min-w-0 space-y-5">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Move type">
        {(["section", ...(physical ? ["pull", "return"] as const : [])] as const).map(value =>
          <button key={value} type="button" aria-pressed={value === task}
            className={value === task ? filterPrimaryButtonClass : filterButtonClass}
            onClick={() => { setTask(value); setError(""); }}>
            {value === "section" ? "Change deck section" : value === "pull" ? "Pull from storage" : "Return to storage"}
          </button>)}
      </div>
      {task === "section" && <form action={submit} className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_8rem]">
          <label className={filterFieldClass}>Destination deck section
            <select className={cn(filterSelectClass,"block w-full")} value={section}
              onChange={event => setSection(event.target.value as DeckSection)}>
              {sections.filter(value => value !== row.section).map(value =>
                <option key={value} value={value}>{deckSectionLabel(value)}</option>)}
            </select>
          </label>
          <label className={filterFieldClass}>Quantity
            <input name="quantity" type="number" min={1} max={row.quantity} required value={quantity}
              onChange={event => setQuantity(event.target.value)} className={cn(filterInputClass,"block w-full")} />
          </label>
        </div>
        {mayReturn && <label className={filterFieldClass}>Physical copies
          <select className={cn(filterSelectClass,"block w-full")} value={handling} onChange={event => setHandling(event.target.value)}>
            <option value="keep">Keep in deck</option><option value="return">Return to storage</option>
          </select>
        </label>}
        {mayReturn && handling === "return" && <DeckStorageDestination locations={locations}
          incomingQuantity={Math.min(Number(quantity),row.committedQuantity)} />}
        <SubmitButton className={filterPrimaryButtonClass} pendingLabel="Moving…">Move to {deckSectionLabel(section)}</SubmitButton>
      </form>}
      {task === "pull" && <CommitInventoryToDeck deckId={deckId} row={row} onSubmit={submit} />}
      {task === "return" && (row.returnOptions.length
        ? <ReturnCommittedCopies deckId={deckId} row={row} returnLocations={locations} onSubmit={submit} />
        : <p>No physical copies of this entry are in the deck.</p>)}
    </fieldset>
    {error && <p role="alert" className="mt-3">{error}</p>}
  </DeckWorkspaceDialog>;
}

function sortedCommitOptions(row: DeckEditorRow) {
  return [...row.commitOptions]
    .filter((option) => option.quantity > 0)
    .sort((a, b) => {
      if (a.matchType !== b.matchType) {
        return a.matchType === "exact" ? -1 : 1;
      }
      return (
        a.locationName.localeCompare(b.locationName) ||
        a.setCode.localeCompare(b.setCode) ||
        a.collectorNumber.localeCompare(b.collectorNumber)
      );
    });
}

function CommitInventoryToDeck({
  onSubmit,
  deckId,
  row,
}: {
  onSubmit: (fd: FormData) => Promise<void>;
  deckId: string;
  row: DeckEditorRow;
}) {
  const options = useMemo(() => sortedCommitOptions(row), [row]);
  const [selectedInventoryItemId, setSelectedInventoryItemId] = useState(
    options[0]?.inventoryItemId ?? "",
  );
  const selectedOption =
    options.find(
      (option) => option.inventoryItemId === selectedInventoryItemId,
    ) ?? options[0];
  const remainingNeeded = Math.max(
    0,
    row.commitmentMissing ?? row.quantity - row.committedQuantity,
  );
  const fullyCommitted =
    row.committedQuantity >= row.quantity || remainingNeeded <= 0;
  const quantityMax = selectedOption
    ? Math.max(1, Math.min(selectedOption.quantity, remainingNeeded))
    : 1;

  return (
    <section className="space-y-2 rounded border border-emerald-900 bg-emerald-950/10 p-2">
      <h4 className="font-semibold text-emerald-100">
        Commit inventory to deck
      </h4>
      <p className="text-xs text-zinc-300">
        Move available inventory copies into this deck&apos;s system location
        for this specific deck-list row.
      </p>
      {fullyCommitted ? (
        <p className="rounded border border-emerald-800 bg-emerald-950/40 p-2 text-sm text-emerald-100">
          This deck row is fully committed.
        </p>
      ) : options.length ? (
        <form
          action={onSubmit}
          className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]"
        >
          <input type="hidden" name="deckId" value={deckId} />
          <input type="hidden" name="deckCardId" value={row.id} />
          <input type="hidden" name="sourceRevision" value={selectedOption?.revision ?? ""} />
          <label className={cn(filterFieldClass, "min-w-0 sm:col-span-2")}>
            Source inventory
            <select
              name="inventoryItemId"
              value={selectedOption?.inventoryItemId ?? ""}
              onChange={(event) =>
                setSelectedInventoryItemId(event.target.value)
              }
              className={cn(filterSelectClass, "mt-1 w-full min-w-0")}
            >
              {options.map((option) => (
                <option
                  key={option.inventoryItemId}
                  value={option.inventoryItemId}
                >
                  {deckCommitSourceLabel(option)} — {option.cardName} —{" "}
                  {option.setCode.toUpperCase()} #{option.collectorNumber} —{" "}
                  {option.quantity} available
                  {option.matchType === "other" ? " — other printing" : ""}
                </option>
              ))}
            </select>
          </label>
          <label className={filterFieldClass}>
            Quantity
            <input
              key={selectedOption?.inventoryItemId ?? "quantity"}
              name="quantity"
              type="number"
              min={1}
              max={quantityMax}
              defaultValue={quantityMax}
              className={cn(filterInputClass, "mt-1 w-full")}
            />
          </label>
          <SubmitButton
            pendingLabel="Committing…"
            className={cn(
              filterPrimaryButtonClass,
              "self-end border-emerald-700 text-emerald-100 hover:bg-emerald-950/40",
            )}
          >
            Commit to deck
          </SubmitButton>
          {selectedOption ? (
            <p
              className="break-words text-xs text-zinc-300 sm:col-span-2"
              aria-live="polite"
            >
              Selected source: {deckCommitSourceLabel(selectedOption)} —{" "}
              {selectedOption.cardName} — {selectedOption.setCode.toUpperCase()}{" "}
              #{selectedOption.collectorNumber} — {selectedOption.quantity}{" "}
              available
              {selectedOption.matchType === "other" ? " — other printing" : ""}
            </p>
          ) : null}
          <p className="text-xs text-zinc-400 sm:col-span-2">
            {selectedOption
              ? `${remainingNeeded} still needed for this row; selected source has ${selectedOption.quantity} available.`
              : `${remainingNeeded} still needed for this row.`}
          </p>
        </form>
      ) : (
        <p className="rounded border border-zinc-800 p-2 text-sm text-zinc-400">
          No available inventory copies to commit for this row.
        </p>
      )}
    </section>
  );
}

function AddRealCopyToDeck({
  deckId,
  row,
}: {
  deckId: string;
  row: DeckEditorRow;
}) {
  const [selected, setSelected] = useState<DeckCardSearchResult | null>(null);
  const defaultCardId = selected?.cardId ?? row.card?.id ?? "";
  const remainingNeeded = Math.max(0, row.commitmentMissing);
  const defaultQuantity = Math.max(1, Math.min(remainingNeeded || 1, 1));
  const selectedLabel = selected
    ? `${selected.name} — ${selected.setCode.toUpperCase()} #${selected.collectorNumber}`
    : row.card
      ? `${row.card.name} — ${row.card.setCode.toUpperCase()} #${row.card.collectorNumber}`
      : "Find and select a printing";

  return (
    <section className="space-y-2 rounded border border-sky-900 bg-sky-950/10 p-2">
      <h4 className="font-semibold text-sky-100">Add real copy</h4>
      <p className="text-xs text-zinc-300">
        Add a physical copy of this card and commit it directly to this deck.
      </p>
      <DeckPrintingChooser
        cardName={row.cardName}
        selectedCardId={selected?.cardId}
        onSelect={setSelected}
      />
      <form action={addRealCopyToDeck} className="grid gap-2 md:grid-cols-4">
        <input type="hidden" name="deckId" value={deckId} />
        <input type="hidden" name="deckCardId" value={row.id} />
        <input type="hidden" name="cardId" value={defaultCardId} />
        <p className="text-xs text-zinc-300 md:col-span-4">
          Printing: <span className="text-sky-100">{selectedLabel}</span>
        </p>
        <label className={filterFieldClass}>
          Quantity
          <input
            name="quantity"
            type="number"
            min={1}
            max={Math.max(1, remainingNeeded)}
            defaultValue={defaultQuantity}
            className={cn(filterInputClass, "mt-1 w-full")}
          />
        </label>
        <label className={filterFieldClass}>
          Finish
          <select
            name="foilStatus"
            defaultValue={FoilStatus.NONFOIL}
            className={cn(filterSelectClass, "mt-1 w-full")}
          >
            <option value={FoilStatus.NONFOIL}>Nonfoil</option>
            <option value={FoilStatus.FOIL}>Foil</option>
            <option value={FoilStatus.ETCHED}>Etched</option>
          </select>
        </label>
        <label className={filterFieldClass}>
          Condition
          <input
            name="condition"
            defaultValue="NM"
            className={cn(filterInputClass, "mt-1 w-full")}
          />
        </label>
        <label className={filterFieldClass}>
          Language
          <input
            name="language"
            defaultValue="EN"
            className={cn(filterInputClass, "mt-1 w-full")}
          />
        </label>
        {remainingNeeded <= 0 ? (
          <p className="rounded border border-emerald-800 bg-emerald-950/30 p-2 text-sm text-emerald-100 md:col-span-4">
            This deck row is already fully committed.
          </p>
        ) : null}
        <SubmitButton
          pendingLabel="Adding and committing…"
          disabled={!defaultCardId || remainingNeeded <= 0}
          className={cn(
            filterPrimaryButtonClass,
            "md:col-span-4 border-sky-700 text-sky-100 hover:bg-sky-950/40",
          )}
        >
          Add and commit real copy
        </SubmitButton>
      </form>
    </section>
  );
}

function ReturnCommittedCopies({
  onSubmit,
  deckId,
  row,
  returnLocations,
}: {
  onSubmit: (fd: FormData) => Promise<void>;
  deckId: string;
  row: DeckEditorRow;
  returnLocations: DeckReturnLocation[];
}) {
  const options = useMemo(
    () => [...row.returnOptions].filter((option) => option.quantity > 0),
    [row.returnOptions],
  );
  const [selectedInventoryItemId, setSelectedInventoryItemId] = useState(
    options[0]?.inventoryItemId ?? "",
  );
  const selectedOption =
    options.find(
      (option) => option.inventoryItemId === selectedInventoryItemId,
    ) ?? options[0];
  const quantityMax = selectedOption ? Math.max(1, selectedOption.quantity) : 1;

  if (!options.length) {
    return null;
  }

  return (
    <section className="space-y-2 rounded border border-amber-900 bg-amber-950/10 p-2">
      <h4 className="font-semibold text-amber-100">Return committed copies</h4>
      <p className="text-xs text-zinc-300">
        Return physical inventory from this deck&apos;s system location. The
        deck-list row stays intact.
      </p>
      <form
        action={onSubmit}
        className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_auto]"
      >
        <input type="hidden" name="deckId" value={deckId} />
        <input type="hidden" name="deckCardId" value={row.id} />
          <input type="hidden" name="sourceRevision" value={selectedOption?.revision ?? ""} />
        <label className={cn(filterFieldClass, "sm:col-span-2")}>
          Committed source
          <select
            name="inventoryItemId"
            value={selectedOption?.inventoryItemId ?? ""}
            onChange={(event) => setSelectedInventoryItemId(event.target.value)}
            className={cn(filterSelectClass, "mt-1 w-full")}
          >
            {options.map((option) => (
              <option
                key={option.inventoryItemId}
                value={option.inventoryItemId}
              >
                {option.locationName} — {option.cardName} —{" "}
                {option.setCode.toUpperCase()} #{option.collectorNumber} —{" "}
                {option.foilStatus} · {option.quantity} committed
              </option>
            ))}
          </select>
        </label>
        <div className="sm:col-span-2"><DeckStorageDestination locations={returnLocations} /></div>
        <label className={filterFieldClass}>
          Quantity
          <input
            key={selectedOption?.inventoryItemId ?? "return-quantity"}
            name="quantity"
            type="number"
            min={1}
            max={quantityMax}
            defaultValue={1}
            className={cn(filterInputClass, "mt-1 w-full")}
          />
        </label>
        <SubmitButton
          pendingLabel="Returning…"
          className={cn(
            filterPrimaryButtonClass,
            "self-end border-amber-700 text-amber-100 hover:bg-amber-950/40",
          )}
        >
          Return to inventory
        </SubmitButton>
      </form>
    </section>
  );
}

function PrintingPicker({
  deckId,
  row,
  cardSearchEndpoint,
}: {
  deckId: string;
  row: DeckEditorRow;
  cardSearchEndpoint: string;
}) {
  const [selected, setSelected] = useState<DeckCardSearchResult | null>(null);
  const [changeStatus, setChangeStatus] = useState("");

  async function changePrinting() {
    if (!selected) return;
    setChangeStatus("Changing printing…");
    const res = await fetch(
      `/api/decks/${deckId}/cards/${row.id}/change-printing`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cardId: selected.cardId }),
      },
    );
    if (!res.ok) {
      setChangeStatus((await res.json()).error ?? "Change printing failed.");
      return;
    }
    window.location.reload();
  }

  return (
    <div className="space-y-2">
      <h4 className="font-semibold">Change printing</h4>
      <DeckPrintingChooser
        cardName={row.cardName}
        selectedCardId={selected?.cardId}
        onSelect={setSelected}
        showOwnership
        cardSearchEndpoint={cardSearchEndpoint}
      />
      {changeStatus ? (
        <p className="text-xs text-zinc-400" aria-live="polite">
          {changeStatus}
        </p>
      ) : null}
      <button
        type="button"
        disabled={!selected}
        className="rounded border border-sky-700 px-3 py-2 text-sky-100 disabled:opacity-60"
        onClick={changePrinting}
      >
        Change to selected printing
      </button>
    </div>
  );
}

function OptimizationPreview({
  preview,
  included,
  setIncluded,
  applyPreview,
  cancel,
  pending,
}: {
  preview: DeckOptimizationPreview;
  included: Set<string>;
  setIncluded: React.Dispatch<React.SetStateAction<Set<string>>>;
  applyPreview: () => void;
  cancel: () => void;
  pending: boolean;
}) {
  return (
    <section className="space-y-3 rounded border border-sky-900 bg-sky-950/20 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-semibold">
          Inline printing-change preview
        </h2>
        <p className="text-sm text-zinc-300">
          {preview.summary.changeRows} changes available ·{" "}
          {preview.summary.noChangeRows} unchanged/no suitable change
        </p>
      </div>
      <div className="overflow-x-auto rounded border border-zinc-800">
        <table className="min-w-full text-sm">
          <thead className="bg-zinc-900 text-left text-zinc-300">
            <tr>
              <th className="p-2">Apply</th>
              <th className="p-2">Current printing</th>
              <th className="p-2">Proposed printing</th>
              <th className="p-2">Current price</th>
              <th className="p-2">Proposed price</th>
              <th className="p-2">Owned status</th>
              <th className="p-2">Reason/status</th>
            </tr>
          </thead>
          <tbody>
            {preview.rows.map((row) => (
              <tr
                key={row.deckCardId}
                className="border-t border-zinc-800 align-top"
              >
                <td className="p-2">
                  <input
                    type="checkbox"
                    disabled={!row.willChange}
                    checked={included.has(row.deckCardId)}
                    onChange={(event) =>
                      setIncluded((current) => {
                        const next = new Set(current);
                        if (event.target.checked) next.add(row.deckCardId);
                        else next.delete(row.deckCardId);
                        return next;
                      })
                    }
                  />
                </td>
                <td className="p-2">
                  {row.current ? (
                    <PreviewPrinting printing={row.current} />
                  ) : (
                    "No printing"
                  )}
                </td>
                <td className="p-2">
                  {row.proposed ? (
                    <PreviewPrinting printing={row.proposed} />
                  ) : (
                    <span className="text-zinc-500">No proposed change</span>
                  )}
                </td>
                <td className="p-2">
                  {formatMoney(row.current?.priceUsd)}
                </td>
                <td className="p-2">
                  {formatMoney(row.proposed?.priceUsd)}
                </td>
                <td className="p-2">
                  Current owned {row.currentOwnedQuantity}/{row.quantity}
                  <br />
                  Proposed owned {row.proposedOwnedQuantity}/{row.quantity}
                </td>
                <td className="p-2">
                  <span
                    className={
                      row.willChange ? "text-emerald-300" : "text-zinc-400"
                    }
                  >
                    {row.statusLabel}
                  </span>
                  {row.warnings.map((warning) => (
                    <div key={warning} className="text-xs text-amber-200">
                      {warning}
                    </div>
                  ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <button
        type="button"
        disabled={
          pending ||
          !preview.rows.some(
            (row) => row.willChange && included.has(row.deckCardId),
          )
        }
        className="rounded border border-sky-700 px-3 py-2 text-sky-100 disabled:opacity-60"
        onClick={applyPreview}
      >
        Apply selected changes
      </button>
      <button
        type="button"
        className="ml-2 rounded border border-zinc-700 px-3 py-2"
        onClick={cancel}
      >
        Cancel preview
      </button>
    </section>
  );
}

function PreviewPrinting({
  printing,
}: {
  printing: {
    name: string;
    setCode: string;
    setName: string | null;
    collectorNumber: string;
    rarity: string;
    priceUsd: number | null;
  };
}) {
  return (
    <div>
      <div className="font-medium text-sky-100">{printing.name}</div>
      <div className="flex items-center gap-2 text-xs text-zinc-400">
        <SetSymbol
          setCode={printing.setCode}
          setName={printing.setName}
          rarity={printing.rarity}
        />
        {printing.setCode.toUpperCase()} #{printing.collectorNumber}
      </div>
    </div>
  );
}

function BulkCommitPreview({
  deckId,
  moves,
  cancel,
}: {
  deckId: string;
  moves: Array<{
    deckCardId: string;
    inventoryItemId: string;
    sourceRevision: string;
    quantity: number;
    cardName: string;
    source: string;
    availableExact: number;
    availableOther: number;
    alreadyCommitted: number;
    needed: number;
    remainingMissing: number;
    warning: string;
  }>;
  cancel: () => void;
}) {
  return (
    <section className="rounded border border-emerald-800 bg-emerald-950/10 p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-lg font-semibold text-emerald-100">
          Preview available copies for this deck
        </h3>
        <button
          type="button"
          className="rounded border border-zinc-700 px-2 py-1"
          onClick={cancel}
        >
          Cancel
        </button>
      </div>
      <p className="mt-1 text-zinc-400">
        Review proposed moves before applying. This preview only pulls from
        available inventory, never from other deck locations.
      </p>
      <div className="mt-3 overflow-x-auto">
        <table className="min-w-full text-left text-xs">
          <thead className="text-zinc-300">
            <tr>
              <th className="p-2">Deck card</th>
              <th className="p-2">Needed</th>
              <th className="p-2">Already committed</th>
              <th className="p-2">Available exact</th>
              <th className="p-2">Available other</th>
              <th className="p-2">Proposed source</th>
              <th className="p-2">Proposed quantity</th>
              <th className="p-2">Remaining missing</th>
              <th className="p-2">Warnings</th>
            </tr>
          </thead>
          <tbody>
            {moves.map((move) => (
              <tr key={move.deckCardId} className="border-t border-zinc-800">
                <td className="p-2">{move.cardName}</td>
                <td className="p-2">{move.needed}</td>
                <td className="p-2">{move.alreadyCommitted}</td>
                <td className="p-2">{move.availableExact}</td>
                <td className="p-2">{move.availableOther}</td>
                <td className="p-2">{move.source}</td>
                <td className="p-2">{move.quantity}</td>
                <td className="p-2">{move.remainingMissing}</td>
                <td className="p-2 text-amber-200">{move.warning || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <form
        action={async fd => { await bulkCommitDeckCardsToDeck(fd); cancel(); }}
        className="mt-3 flex flex-wrap items-center gap-3"
      >
        <input type="hidden" name="deckId" value={deckId} />
        <input
          type="hidden"
          name="movesJson"
          value={JSON.stringify(
            moves.map((move) => ({
              deckCardId: move.deckCardId,
              inventoryItemId: move.inventoryItemId,
              sourceRevision: move.sourceRevision,
              quantity: move.quantity,
            })),
          )}
        />
        <SubmitButton
          pendingLabel="Committing…"
          className={cn(
            filterPrimaryButtonClass,
            "border-emerald-700 text-emerald-100 hover:bg-emerald-950/40",
          )}
        >
          Apply commit preview
        </SubmitButton>
        <span className="text-zinc-400">
          {moves.reduce((total, move) => total + move.quantity, 0)} cards will
          move into this deck.
        </span>
      </form>
    </section>
  );
}
