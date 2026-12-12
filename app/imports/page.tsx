import { ServerListPagination } from "@/components/ServerListPagination";
import { listPage, listPageInfo, listPageSize } from "@/lib/list-browse";
import { CatalogCardNameInput } from "@/components/CatalogCardNameInput";
import { undoInventoryImport } from "@/lib/import-undo";
import { commitImportBatch, ImportLocationReviewRequired, reviewImportLocations } from "@/lib/import-commit";
export const dynamic = "force-dynamic";
import Papa from "papaparse";
import path from "node:path";
import { mkdir, writeFile } from "node:fs/promises";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { FoilStatus, InventoryLocationKind } from "@prisma/client";
import { Nav } from "@/components/Nav";
import { ImportTaskNav } from "@/components/ImportTaskNav";
import { getAccessScope, requireLogin as requireAuth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getStorageLocations } from "@/lib/storage-summary";
import { StorageDestinationFields } from "@/components/StorageDestinationPicker";
import {
  findOrImportCard,
  normalizeCollectorNumber,
  normalizeSetCode,
  searchLocalThenScryfallCards,
  upsertScryfallCard,
} from "@/lib/card-import";
import { formatScryfallError, getCardByScryfallIdResult } from "@/lib/scryfall";
import { SubmitButton } from "@/components/feedback/SubmitButton";
import { ImportProgressPanel } from "@/components/ImportProgressPanel";
import { SingleCardInventoryAdd } from "@/components/SingleCardInventoryAdd";
import { ImportResolverDialog } from "@/components/ImportResolverDialog";
import { InventoryExportForm } from "@/components/InventoryExportForm";
import { calculateImportProgress } from "@/lib/import-progress";
import {
  filterImportReviewItems,
  importRowParseError,
  getImportReviewBucket,
  getImportReviewSummary,
  importReviewFilters,
  importableStatuses,
  isImportItemReadyToCommit,
  normalizeImportReviewFilter,
} from "@/lib/import-review";
import {
  cancelImportResolutionJob,
  createOrReuseImportResolutionJob,
  getImportResolutionJobConfig,
  isActiveImportResolutionStatus,
  processImportResolutionJob,
  serializeImportResolutionJob,
} from "@/lib/import-resolution-job";
import {
  ensureDefaultLocation,
  getLocationsForOwner,
  normalizeLocationSection,
  withLocationPaths,
} from "@/lib/inventory-locations";
import { normalizeInventoryCondition } from "@/lib/inventory-condition";
import {
  cn,
  filterButtonClass,
  filterFieldClass,
  filterInputClass,
  filterPanelClass,
  filterPrimaryButtonClass,
  filterSelectClass,
} from "@/components/filterStyles";

const aliases: Record<string, string[]> = {
  quantity: ["quantity", "count", "qty", "copies"],
  name: ["name", "card name"],
  setCode: ["set", "set code", "edition"],
  collectorNumber: ["collector number", "collector #", "number", "cn"],
  foil: ["foil", "foil status", "finish"],
  condition: ["condition"],
  language: ["language", "lang"],
  notes: ["notes", "comment", "tag", "tags"],
  location: ["location", "location name", "storage", "storage location"],
  section: ["section", "location section", "storage section", "position"],
  scryfallId: ["scryfall id", "scryfallid", "scryfall_id"],
};

function safeStoredFilename(prefix: string, originalName: string) {
  const base = path
    .basename(originalName || "inventory-import.csv")
    .replace(/[^a-zA-Z0-9._-]+/g, "-");
  return `${prefix}-${base || "inventory-import.csv"}`;
}

async function persistCsvText(
  directory: string | undefined,
  filename: string,
  text: string,
) {
  if (!directory) return;
  await mkdir(directory, { recursive: true });
  await writeFile(path.join(directory, filename), text, "utf8");
}

type ParsedRow = {
  quantity: number;
  name: string;
  setCode?: string;
  collectorNumber?: string;
  foilRaw?: string;
  foilStatus: FoilStatus;
  condition: string;
  language: string;
  notes?: string;
  locationName?: string;
  locationSection?: string;
  scryfallId?: string;
  warning?: string;
  error?: string;
};

type SearchParams = {
  page?: string;
  pageSize?: string;
  view?: string;
  batchId?: string;
  resolveItemId?: string;
  resolverQ?: string;
  status?: string;
  q?: string;
  locationReview?: string;
  fallbackRows?: string;
  singleCardAdded?: string;
  alreadyAdded?: string;
  addedItem?: string;
  receipt?: string;
  exportTools?: string;
  ownerId?: string;
  locationId?: string | string[];
};

function norm(value: string) {
  return value.trim().toLowerCase();
}
function getCell(row: Record<string, string>, key: keyof typeof aliases) {
  const wanted = aliases[key];
  const found = Object.entries(row).find(([header]) =>
    wanted.includes(norm(header)),
  );
  return found ? String(found[1] ?? "").trim() : "";
}
function parseFoil(value: string) {
  const v = norm(value);
  if (
    !v ||
    [
      "nonfoil",
      "non-foil",
      "regular",
      "normal",
      "false",
      "no",
      "n",
      "0",
    ].includes(v)
  )
    return { status: FoilStatus.NONFOIL, warning: "" };
  if (["foil", "foiled", "true", "yes", "y", "1"].includes(v))
    return { status: FoilStatus.FOIL, warning: "" };
  if (["etched", "etched foil", "foil etched"].includes(v))
    return { status: FoilStatus.ETCHED, warning: "" };
  return {
    status: FoilStatus.NONFOIL,
    warning: `Invalid foil value "${value}"; defaulted to NONFOIL.`,
  };
}
function parseCondition(value: string) {
  return normalizeInventoryCondition(value);
}
function parseLanguage(value: string) {
  const v = norm(value);
  if (!v) return "EN";
  const map: Record<string, string> = {
    en: "EN",
    english: "EN",
    ja: "JA",
    japanese: "JA",
    de: "DE",
    german: "DE",
    fr: "FR",
    french: "FR",
    es: "ES",
    spanish: "ES",
    it: "IT",
    italian: "IT",
    pt: "PT",
    portuguese: "PT",
    ru: "RU",
    russian: "RU",
    ko: "KO",
    korean: "KO",
    zhs: "ZHS",
    "simplified chinese": "ZHS",
    zht: "ZHT",
    "traditional chinese": "ZHT",
  };
  return map[v] ?? value.trim().toUpperCase();
}
function parseRow(row: Record<string, string>, rowNumber: number): ParsedRow {
  const quantityRaw = getCell(row, "quantity");
  const quantity = Number(quantityRaw || "0");
  const name = getCell(row, "name")
    .replace(/[‘’]/g, "'")
    .replace(/[–—]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
  const foilRaw = getCell(row, "foil");
  const foil = parseFoil(foilRaw);
  const condition = parseCondition(getCell(row, "condition"));
  const language = parseLanguage(getCell(row, "language"));
  const errors = [];
  if (!Number.isInteger(quantity) || quantity <= 0)
    errors.push("Quantity must be a positive integer.");
  if (!name) errors.push("Name is required.");
  return {
    quantity,
    name,
    setCode: normalizeSetCode(getCell(row, "setCode")),
    collectorNumber: normalizeCollectorNumber(getCell(row, "collectorNumber")),
    foilRaw,
    foilStatus: foil.status,
    condition,
    language,
    notes: getCell(row, "notes") || undefined,
    locationName: getCell(row, "location") || undefined,
    locationSection: getCell(row, "section") || undefined,
    scryfallId: getCell(row, "scryfallId") || undefined,
    warning: foil.warning || undefined,
    error: errors.length ? `Row ${rowNumber}: ${errors.join(" ")}` : undefined,
  };
}
function jsonSafe<T>(value: T): T {
  return JSON.parse(JSON.stringify(value));
}
function cardImage(
  card?: { imageUri?: string | null; imageUris?: unknown } | null,
) {
  const images = card?.imageUris as
    { small?: string; normal?: string } | null | undefined;
  return images?.small ?? images?.normal ?? card?.imageUri ?? "";
}
function statusBadgeClass(status: string) {
  if (status === "matched" || status === "imported")
    return "bg-emerald-900/60 text-emerald-200 border-emerald-700";
  if (status === "new") return "bg-sky-900/60 text-sky-200 border-sky-700";
  if (
    status === "resolved" ||
    status === "manually_resolved" ||
    status === "changed"
  )
    return "bg-purple-900/60 text-purple-200 border-purple-700";
  if (status === "ambiguous")
    return "bg-amber-900/60 text-amber-200 border-amber-700";
  if (status === "skipped")
    return "bg-[var(--app-surface-2)] text-[var(--app-text)] border-zinc-600";
  return "bg-red-950/70 text-red-200 border-red-800";
}
function buildResolverQuery(parsed: ParsedRow, override?: string) {
  const q = override?.trim();
  if (q) return q;
  if (parsed.setCode && parsed.collectorNumber)
    return `set:${parsed.setCode} cn:${parsed.collectorNumber}`;
  if (parsed.setCode && parsed.name)
    return `!"${parsed.name}" set:${parsed.setCode}`;
  return parsed.name || "";
}
function buildImportReviewUrl(
  batchId: string,
  options: {
    status?: string;
    q?: string;
    resolveItemId?: string | null;
    resolverQ?: string | null;
  } = {},
) {
  const query = new URLSearchParams({ batchId });
  if (options.status && options.status !== "all")
    query.set("status", options.status);
  if (options.q) query.set("q", options.q);
  if (options.resolveItemId) query.set("resolveItemId", options.resolveItemId);
  if (options.resolverQ) query.set("resolverQ", options.resolverQ);
  return `/imports?${query.toString()}`;
}

function getReturnReviewOptions(fd: FormData) {
  return {
    status: String(fd.get("returnStatus") || ""),
    q: String(fd.get("returnQ") || ""),
  };
}

async function recalculateBatchCounts(batchId: string) {
  const items = await prisma.importBatchItem.findMany({
    where: { importBatchId: batchId },
  });
  const counts = getImportReviewSummary(items);
  await prisma.importBatch.update({
    where: { id: batchId },
    data: {
      matchedRows: counts.resolved + counts.committed,
      skippedRows: counts.skipped,
      warningRows: counts.warnings,
      errorRows: counts.failed + counts.needsReview + counts.unresolved,
    },
  });
}

async function recordResolutionAttempt(
  item: {
    id: string;
    status: string;
    message: string | null;
    parsedRowJson: unknown;
  },
  mode: string,
  nextStatus: string,
  method: string,
  confidence: string,
  queryUsed: string | null,
  message: string,
  cardId?: string | null,
  scryfallId?: string | null,
  candidates?: unknown,
  error?: unknown,
) {
  await prisma.importResolutionAttempt.create({
    data: {
      importBatchItemId: item.id,
      mode,
      previousStatus: item.status,
      newStatus: nextStatus,
      resolutionMethod: method,
      confidence,
      queryUsed,
      message,
      matchedCardPrintingId: cardId ?? null,
      matchedScryfallId: scryfallId ?? null,
      candidatesJson: candidates ? jsonSafe(candidates) : undefined,
      errorJson: error ? jsonSafe(error) : undefined,
    },
  });
}
function resolutionMethodFromMessage(message?: string) {
  const m = message?.toLowerCase() || "";
  if (m.includes("scryfall id")) return "scryfall_id";
  if (m.includes("collector")) return "set_collector";
  if (m.includes("exact name and set")) return "exact_name_set";
  if (m.includes("fuzzy")) return "fuzzy_name";
  if (m.includes("exact name")) return "exact_name";
  return "unresolved";
}
function confidenceFromStatus(status: string, message?: string) {
  const m = message?.toLowerCase() || "";
  if (
    (status === "matched" || status === "new" || status === "resolved") &&
    (m.includes("scryfall id") || m.includes("collector"))
  )
    return "exact";
  if (status === "matched" || status === "new" || status === "resolved")
    return m.includes("fuzzy") ? "medium" : "high";
  if (status === "ambiguous") return "low";
  return "low";
}
async function retryOneImportItem(
  item: {
    id: string;
    status: string;
    message: string | null;
    cardPrintingId: string | null;
    parsedRowJson: unknown;
  },
  mode: "normal_retry" | "deep_resolve",
) {
  const parsedRow = item.parsedRowJson as ParsedRow;
  if (importRowParseError(parsedRow)) return;
  const queryUsed = buildResolverQuery(parsedRow);
  try {
    const match = await findOrImportCard(parsedRow);
    const nextStatus =
      match.status === "matched" || match.status === "new"
        ? "resolved"
        : match.status;
    const method =
      match.method?.toLowerCase() ?? resolutionMethodFromMessage(match.message);
    const confidence =
      match.confidence !== undefined
        ? String(match.confidence)
        : confidenceFromStatus(nextStatus, match.message);
    await recordResolutionAttempt(
      item,
      mode,
      nextStatus,
      method,
      confidence,
      queryUsed,
      match.message,
      match.card?.id,
      match.card?.scryfallId ?? null,
    );
    await prisma.importBatchItem.update({
      where: { id: item.id },
      data: {
        status: nextStatus,
        message: match.message,
        cardPrintingId: match.card?.id ?? item.cardPrintingId,
      },
    });
    return nextStatus;
  } catch (error) {
    await recordResolutionAttempt(
      item,
      mode,
      "error",
      "unresolved",
      "low",
      queryUsed,
      "Retry failed.",
      null,
      null,
      null,
      error,
    );
    await prisma.importBatchItem.update({
      where: { id: item.id },
      data: { status: "error", message: "Retry failed." },
    });
    return "error";
  }
}
async function assertAdminUser() {
  const actionUser = await requireAuth();
  const actionUserWithPlayer = await prisma.user.findUnique({
    where: { id: actionUser.id },
    include: { player: true },
  });
  const actionScope = await getAccessScope(actionUserWithPlayer ?? actionUser);
  if (actionScope?.mode !== "admin")
    throw new Error("Enter Admin Mode to use this action.");
  return actionUser;
}

export default async function ImportsPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const user = await requireAuth();
  const params = await searchParams;
  if (!params.view && !params.batchId && params.exportTools !== "1" && params.singleCardAdded !== "1") {
    redirect("/imports/batches");
  }
  const userWithPlayer = await prisma.user.findUnique({
    where: { id: user.id },
    include: { player: true },
  });
  const accessScope = await getAccessScope(userWithPlayer ?? user);
  const isAdmin = accessScope?.mode === "admin";
  const players = await prisma.player.findMany({
    where: { active: true },
    orderBy: { displayName: "asc" },
  });
  const defaultPlayer = userWithPlayer?.player ?? players[0];

  async function previewImport(fd: FormData) {
    "use server";
    const actionUser = await requireAuth();
    const actionUserWithPlayer = await prisma.user.findUnique({
      where: { id: actionUser.id },
      include: { player: true },
    });
    const actionScope = await getAccessScope(
      actionUserWithPlayer ?? actionUser,
    );
    const actionIsAdmin = actionScope?.mode === "admin";
    if (!actionIsAdmin && !actionUserWithPlayer?.playerId)
      throw new Error(
        "Your login is not linked to an inventory owner. Ask an admin to save your account before importing.",
      );
    const selectedPlayerId = actionIsAdmin
      ? String(fd.get("selectedPlayerId") || "")
      : String(actionUserWithPlayer!.playerId);
    const selectedOriginalOpenerId = selectedPlayerId;
    const file = fd.get("csvFile") as File | null;
    const duplicateBehavior = ["add", "separate", "preview"].includes(
      String(fd.get("duplicateBehavior")),
    )
      ? String(fd.get("duplicateBehavior"))
      : "add";
    if (!selectedPlayerId || !file)
      throw new Error("Owner and CSV file are required.");
    const text = await file.text();
    const parsed = Papa.parse<Record<string, string>>(text, {
      header: true,
      skipEmptyLines: true,
      transformHeader: (h) => h.trim(),
      transform: (v) => String(v ?? "").trim(),
    });
    if (parsed.errors.length)
      throw new Error(parsed.errors.map((e) => e.message).join("; "));

    const rows = parsed.data;
    const batch = await prisma.importBatch.create({
      data: {
        importType: `inventory_csv:${duplicateBehavior}`,
        filename: file.name || "inventory-import.csv",
        selectedPlayerId,
        selectedOriginalOpenerId,
        selectedRoundId: null,
        status: "PREVIEW",
        totalRows: rows.length,
        createdByUserId: actionUser.id,
      },
    });
    const storedFilename = safeStoredFilename(
      batch.id,
      file.name || "inventory-import.csv",
    );
    await Promise.all([
      persistCsvText(process.env.UPLOADS_DATA_PATH, storedFilename, text),
      persistCsvText(process.env.IMPORTS_DATA_PATH, storedFilename, text),
    ]);
    const itemsToCreate = [];
    for (const [index, row] of rows.entries()) {
      const rowNumber = index + 2;
      const parsedRow = parseRow(row, rowNumber);
      let status = "unmatched";
      let message = parsedRow.error || "";
      if (parsedRow.error) {
        status = "error";
      } else {
        message = [
          "Queued for automatic resolution.",
          parsedRow.warning ? `Warning: ${parsedRow.warning}` : "",
        ]
          .filter(Boolean)
          .join(" ");
      }
      itemsToCreate.push({
        importBatchId: batch.id,
        rowNumber,
        rawRowJson: jsonSafe(row),
        parsedRowJson: jsonSafe(parsedRow),
        status,
        message: message || null,
        parsedFoilStatus: parsedRow.foilStatus,
        parsedCondition: parsedRow.condition,
      });
    }
    if (itemsToCreate.length) {
      await prisma.importBatchItem.createMany({
        data: itemsToCreate,
      });
    }
    const { job, created } = await createOrReuseImportResolutionJob({
      prisma,
      importBatchId: batch.id,
      createdByUserId: actionUser.id,
    });
    if (created || job.status === "QUEUED") {
      void processImportResolutionJob({
        prisma,
        jobId: job.id,
        recordAttempt: recordResolutionAttempt,
        buildQuery: (row) => buildResolverQuery(row as ParsedRow),
        recalculateBatchCounts,
      });
    }
    await recalculateBatchCounts(batch.id);
    revalidatePath("/imports");
    redirect(`${buildImportReviewUrl(batch.id)}#import-review`);
  }

  async function updateImportRow(fd: FormData) {
    "use server";
    const actionUser = await requireAuth();
    const actionUserWithPlayer = await prisma.user.findUnique({
      where: { id: actionUser.id },
      include: { player: true },
    });
    const actionScope = await getAccessScope(
      actionUserWithPlayer ?? actionUser,
    );
    const actionIsAdmin = actionScope?.mode === "admin";
    const itemId = String(fd.get("itemId") || "");
    const item = await prisma.importBatchItem.findUnique({
      where: { id: itemId },
      include: { importBatch: true },
    });
    if (!item) throw new Error("Import row not found.");
    if (
      !actionIsAdmin &&
      item.importBatch.selectedPlayerId !== actionUserWithPlayer?.playerId
    )
      throw new Error("Not authorized for this import row.");
    const quantity = Number(fd.get("quantity"));
    if (!Number.isInteger(quantity) || quantity <= 0)
      throw new Error("Quantity must be a positive integer.");
    const foilStatusRaw = String(
      fd.get("foilStatus") || "NONFOIL",
    ).toUpperCase();
    if (!["NONFOIL", "FOIL", "ETCHED"].includes(foilStatusRaw))
      throw new Error("Invalid foil status.");
    const parsed = item.parsedRowJson as ParsedRow;
    const nextParsed: ParsedRow = {
      ...parsed,
      error: parsed.name?.trim() ? undefined : `Row ${item.rowNumber}: Name is required.`,
      quantity,
      foilStatus: foilStatusRaw as FoilStatus,
      condition: parseCondition(String(fd.get("condition") || "NM")),
      language: parseLanguage(String(fd.get("language") || "EN")),
      notes: String(fd.get("notes") || "") || undefined,
      warning: String(fd.get("rowNote") || parsed.warning || "") || undefined,
    };
    const corrected = Boolean(importRowParseError(parsed)) && !nextParsed.error;
    let nextStatus = item.status;
    let message = nextParsed.warning ? `Warning: ${nextParsed.warning}` : item.message;
    if (nextStatus !== "skipped" && nextStatus !== "imported") {
      if (nextParsed.error) {
        nextStatus = "error";
        message = nextParsed.error;
      } else if (corrected) {
        nextStatus = item.cardPrintingId ? "resolved" : "unmatched";
        message = item.cardPrintingId ? "Row corrected." : "Row corrected. Ready for matching.";
      }
    }
    await prisma.importBatchItem.update({
      where: { id: item.id },
      data: {
        parsedRowJson: jsonSafe(nextParsed),
        parsedFoilStatus: nextParsed.foilStatus,
        parsedCondition: nextParsed.condition,
        status: nextStatus,
        message,
      },
    });
    await recalculateBatchCounts(item.importBatchId);
    revalidatePath("/imports");
    const returnOptions = getReturnReviewOptions(fd);
    redirect(
      buildImportReviewUrl(item.importBatchId, {
        ...returnOptions,
        resolveItemId: item.id,
      }),
    );
  }

  async function resolveImportRow(fd: FormData) {
    "use server";
    const actionUser = await requireAuth();
    const actionUserWithPlayer = await prisma.user.findUnique({
      where: { id: actionUser.id },
      include: { player: true },
    });
    const actionScope = await getAccessScope(
      actionUserWithPlayer ?? actionUser,
    );
    const actionIsAdmin = actionScope?.mode === "admin";
    const itemId = String(fd.get("itemId") || "");
    const scryfallId = String(fd.get("scryfallId") || "");
    const item = await prisma.importBatchItem.findUnique({
      where: { id: itemId },
      include: { importBatch: true },
    });
    if (!item) throw new Error("Import row not found.");
    if (
      !actionIsAdmin &&
      item.importBatch.selectedPlayerId !== actionUserWithPlayer?.playerId
    )
      throw new Error("Not authorized for this import row.");
    if (importRowParseError(item.parsedRowJson)) {
      redirect(buildImportReviewUrl(item.importBatchId, {
        ...getReturnReviewOptions(fd), resolveItemId: item.id,
      }));
    }
    let card = await prisma.card.findUnique({ where: { scryfallId } });
    if (!card) {
      const cardResult = await getCardByScryfallIdResult(scryfallId);
      if (!cardResult.ok) {
        throw new Error(formatScryfallError(cardResult.error));
      }
      card = await upsertScryfallCard(cardResult.data);
    }
    const previousWasMatched =
      Boolean(item.cardPrintingId) || importableStatuses.includes(item.status);
    const nextStatus = previousWasMatched ? "changed" : "resolved";
    await prisma.importBatchItem.update({
      where: { id: item.id },
      data: {
        cardPrintingId: card.id,
        status: nextStatus,
        message: `${previousWasMatched ? "Changed" : "Resolved"} manually to ${card.name} (${card.setCode.toUpperCase()}) #${card.collectorNumber}`,
      },
    });
    await recalculateBatchCounts(item.importBatchId);
    revalidatePath("/imports");
    redirect(
      buildImportReviewUrl(item.importBatchId, getReturnReviewOptions(fd)),
    );
  }

  async function setRowSkipped(fd: FormData) {
    "use server";
    const actionUser = await requireAuth();
    const actionUserWithPlayer = await prisma.user.findUnique({
      where: { id: actionUser.id },
      include: { player: true },
    });
    const actionScope = await getAccessScope(
      actionUserWithPlayer ?? actionUser,
    );
    const actionIsAdmin = actionScope?.mode === "admin";
    const itemId = String(fd.get("itemId") || "");
    const item = await prisma.importBatchItem.findUnique({
      where: { id: itemId },
      include: { importBatch: true },
    });
    if (!item) throw new Error("Import row not found.");
    if (
      !actionIsAdmin &&
      item.importBatch.selectedPlayerId !== actionUserWithPlayer?.playerId
    )
      throw new Error("Not authorized for this import row.");
    const unskip = fd.get("unskip") === "true";
    const parseError = importRowParseError(item.parsedRowJson);
    const nextStatus = unskip
      ? parseError ? "error" : item.cardPrintingId
        ? "resolved"
        : "unmatched"
      : "skipped";
    await prisma.importBatchItem.update({
      where: { id: item.id },
      data: {
        status: nextStatus,
        message: unskip
          ? parseError ?? "Row restored for review."
          : "Row skipped by reviewer.",
      },
    });
    await recalculateBatchCounts(item.importBatchId);
    revalidatePath("/imports");
    redirect(
      buildImportReviewUrl(item.importBatchId, getReturnReviewOptions(fd)),
    );
  }

  async function startImportResolutionJob(fd: FormData) {
    "use server";
    const actionUser = await requireAuth();
    const actionUserWithPlayer = await prisma.user.findUnique({
      where: { id: actionUser.id },
      include: { player: true },
    });
    const actionScope = await getAccessScope(
      actionUserWithPlayer ?? actionUser,
    );
    const actionIsAdmin = actionScope?.mode === "admin";
    const batchId = String(fd.get("batchId") || "");
    const batch = await prisma.importBatch.findUnique({
      where: { id: batchId },
    });
    if (!batch) throw new Error("Import batch not found.");
    if (
      !actionIsAdmin &&
      batch.selectedPlayerId !== actionUserWithPlayer?.playerId
    )
      throw new Error("Not authorized for this import batch.");

    const { job, created } = await createOrReuseImportResolutionJob({
      prisma,
      importBatchId: batch.id,
      createdByUserId: actionUser.id,
    });

    if (
      created ||
      job.status === "QUEUED" ||
      ["FAILED", "STALE"].includes(job.status)
    ) {
      void processImportResolutionJob({
        prisma,
        jobId: job.id,
        recordAttempt: recordResolutionAttempt,
        buildQuery: (row) => buildResolverQuery(row as ParsedRow),
        recalculateBatchCounts,
      });
    }

    revalidatePath("/imports");
    redirect(buildImportReviewUrl(batch.id, getReturnReviewOptions(fd)));
  }

  async function cancelResolutionJobAction(fd: FormData) {
    "use server";
    const actionUser = await requireAuth();
    const actionUserWithPlayer = await prisma.user.findUnique({
      where: { id: actionUser.id },
      include: { player: true },
    });
    const actionScope = await getAccessScope(
      actionUserWithPlayer ?? actionUser,
    );
    const actionIsAdmin = actionScope?.mode === "admin";
    const jobId = String(fd.get("jobId") || "");
    const job = await prisma.importResolutionJob.findUnique({
      where: { id: jobId },
      include: { importBatch: true },
    });
    if (!job) throw new Error("Resolution job not found.");
    if (
      !actionIsAdmin &&
      job.importBatch.selectedPlayerId !== actionUserWithPlayer?.playerId
    )
      throw new Error("Not authorized for this import batch.");
    await cancelImportResolutionJob(prisma, job.id);
    revalidatePath("/imports");
    redirect(
      buildImportReviewUrl(job.importBatchId, getReturnReviewOptions(fd)),
    );
  }

  async function retryUnresolvedRows(fd: FormData) {
    "use server";
    const actionUser = await requireAuth();
    const actionUserWithPlayer = await prisma.user.findUnique({
      where: { id: actionUser.id },
      include: { player: true },
    });
    const actionScope = await getAccessScope(
      actionUserWithPlayer ?? actionUser,
    );
    const actionIsAdmin = actionScope?.mode === "admin";
    const batchId = String(fd.get("batchId") || "");
    const itemId = String(fd.get("itemId") || "");
    const mode =
      fd.get("mode") === "deep_resolve" ? "deep_resolve" : "normal_retry";
    const scope = String(fd.get("scope") || "batch");
    const where: any = {
      status: { in: ["unmatched", "ambiguous", "error", "suggested_match"] },
    };
    let items;
    if (itemId) {
      const item = await prisma.importBatchItem.findUnique({
        where: { id: itemId },
        include: { importBatch: true },
      });
      if (!item) throw new Error("Import row not found.");
      if (
        !actionIsAdmin &&
        item.importBatch.selectedPlayerId !== actionUserWithPlayer?.playerId
      )
        throw new Error("Not authorized for this import row.");
      items = [item];
    } else if (scope === "all") {
      if (!actionIsAdmin)
        throw new Error(
          "Admin permissions required to retry all unresolved imports.",
        );
      items = await prisma.importBatchItem.findMany({
        where,
        take: mode === "deep_resolve" ? 50 : 100,
        orderBy: { rowNumber: "asc" },
      });
    } else {
      const batch = await prisma.importBatch.findUnique({
        where: { id: batchId },
      });
      if (!batch) throw new Error("Import batch not found.");
      if (
        !actionIsAdmin &&
        batch.selectedPlayerId !== actionUserWithPlayer?.playerId
      )
        throw new Error("Not authorized for this import batch.");
      where.importBatchId = batchId;
      items = await prisma.importBatchItem.findMany({
        where,
        take: mode === "deep_resolve" ? 50 : 100,
        orderBy: { rowNumber: "asc" },
      });
    }
    const touchedBatchIds = new Set<string>();
    for (const item of items) {
      await retryOneImportItem(item, mode);
      touchedBatchIds.add(item.importBatchId);
      if (mode === "deep_resolve")
        await new Promise((resolve) => setTimeout(resolve, 75));
    }
    for (const id of touchedBatchIds) await recalculateBatchCounts(id);
    revalidatePath("/imports");
    redirect(batchId ? `/imports?batchId=${batchId}` : "/imports");
  }

  async function purgePreviewFailedImports() {
    "use server";
    await assertAdminUser();
    const batches = await prisma.importBatch.findMany({
      where: {
        status: {
          in: [
            "PREVIEW",
            "FAILED",
            "CANCELLED",
            "preview",
            "failed",
            "cancelled",
          ],
        },
      },
      select: { id: true },
    });
    const ids = batches.map((batch) => batch.id);
    if (ids.length) {
      await prisma.importResolutionAttempt.deleteMany({
        where: { importBatchItem: { importBatchId: { in: ids } } },
      });
      await prisma.importBatchItem.deleteMany({
        where: { importBatchId: { in: ids } },
      });
      await prisma.importBatch.deleteMany({ where: { id: { in: ids } } });
    }
    revalidatePath("/imports");
    redirect("/imports?view=history#import-history");
  }

  async function deleteImportHistory(fd: FormData) {
    "use server";
    const actionUser = await requireAuth();
    const actionUserWithPlayer = await prisma.user.findUnique({
      where: { id: actionUser.id },
      include: { player: true },
    });
    const actionScope = await getAccessScope(
      actionUserWithPlayer ?? actionUser,
    );
    const actionIsAdmin = actionScope?.mode === "admin";
    const batchId = String(fd.get("batchId") || "");
    let batchIds: string[];
    if (batchId) {
      const batch = await prisma.importBatch.findUnique({
        where: { id: batchId },
        select: { id: true, selectedPlayerId: true },
      });
      if (!batch) throw new Error("Import batch not found.");
      if (
        !actionIsAdmin &&
        batch.selectedPlayerId !== actionUserWithPlayer?.playerId
      )
        throw new Error("Not authorized for this import batch.");
      batchIds = [batch.id];
    } else if (actionIsAdmin) {
      const batches = await prisma.importBatch.findMany({
        select: { id: true },
      });
      batchIds = batches.map((batch) => batch.id);
    } else {
      if (!actionUserWithPlayer?.playerId)
        throw new Error("No player profile found for this user.");
      const batches = await prisma.importBatch.findMany({
        where: { selectedPlayerId: actionUserWithPlayer.playerId },
        select: { id: true },
      });
      batchIds = batches.map((batch) => batch.id);
    }
    if (!batchIds.length) {
      revalidatePath("/imports");
      redirect("/imports?view=history#import-history");
    }
    await prisma.importResolutionAttempt.deleteMany({
      where: { importBatchItem: { importBatchId: { in: batchIds } } },
    });
    await prisma.importBatchItem.deleteMany({
      where: { importBatchId: { in: batchIds } },
    });
    await prisma.importBatch.deleteMany({
      where: { id: { in: batchIds } },
    });
    revalidatePath("/imports");
    redirect("/imports?view=history#import-history");
  }

  async function undoImportBatch(fd: FormData) {
    "use server";
    const actionUser = await assertAdminUser();
    const batchId = String(fd.get("batchId") || "");
    const confirmation = String(fd.get("confirmation") || "");
    if (confirmation !== "DELETE IMPORT")
      throw new Error("Type DELETE IMPORT to confirm undo.");
    await undoInventoryImport(prisma, batchId, actionUser.id);
    revalidatePath("/imports");
    revalidatePath("/inventory");
    redirect(buildImportReviewUrl(batchId, getReturnReviewOptions(fd)));
  }

  async function confirmImport(fd: FormData) {
    "use server";
    const actionUser = await requireAuth();
    const actionUserWithPlayer = await prisma.user.findUnique({
      where: { id: actionUser.id },
      include: { player: true },
    });
    const actionScope = await getAccessScope(
      actionUserWithPlayer ?? actionUser,
    );
    const actionIsAdmin = actionScope?.mode === "admin";
    const batchId = String(fd.get("batchId"));
    const url = buildImportReviewUrl(batchId, getReturnReviewOptions(fd));
    let fallbackRows: number;
    try {
      const result = await commitImportBatch(prisma, {
        fallbackConfirmation: String(fd.get("fallbackConfirmation") || ""),
        batchId,
        actingUserId: actionUser.id,
        playerId: actionUserWithPlayer?.playerId,
        isAdmin: actionIsAdmin,
        destinationLocationId: String(fd.get("destinationLocationId") || ""),
        destinationLocationSection: String(
          fd.get("destinationLocationSection") || "",
        ),
      });
      fallbackRows = result.fallbackRows;
    } catch (error) {
      if (!(error instanceof ImportLocationReviewRequired)) throw error;
      revalidatePath("/imports");
      redirect(`${url}&locationReview=1`);
    }
    revalidatePath("/imports");
    revalidatePath("/inventory");
    redirect(fallbackRows ? `${url}&fallbackRows=${fallbackRows}` : url);
  }

  const selectedBatch = params.batchId
    ? await prisma.importBatch.findUnique({
        where: { id: params.batchId },
        include: {
          selectedPlayer: true,
          resolutionJobs: {
            orderBy: { createdAt: "desc" },
            take: 1,
          },
          items: {
            include: {
              cardPrinting: true,
              resolutionAttempts: {
                orderBy: { attemptedAt: "desc" },
                take: 10,
              },
            },
            orderBy: { rowNumber: "asc" },
          },
        },
      })
    : null;
  if (
    selectedBatch &&
    !isAdmin &&
    selectedBatch.selectedPlayerId !== userWithPlayer?.playerId
  )
    redirect("/imports");
  const historyWhere = isAdmin
    ? {}
    : { selectedPlayerId: userWithPlayer?.playerId ?? "__none__" };
  const viewingHistory = params.view === "history";
  const historySize = listPageSize(params.pageSize, user.listPageSize ?? 25);
  const historyPage = listPageInfo(viewingHistory ? await prisma.importBatch.count({ where: historyWhere }) : 0,
    listPage(params.page), historySize);
  const history = await prisma.importBatch.findMany({
    where: historyWhere,
    include: {
      selectedPlayer: true,
      items: { select: { status: true } },
    },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    skip: viewingHistory ? (historyPage.page - 1) * historySize : 0,
    take: viewingHistory ? historySize : 25,
  });
  const latestImportedBatch = isAdmin && viewingHistory ? await prisma.importBatch.findFirst({
    where: { ...historyWhere, status: { in: ["IMPORTED", "imported"] } },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: { id: true, filename: true },
  }) : null;

  const selectedItems = selectedBatch?.items ?? [];
  const activeReviewFilter = normalizeImportReviewFilter(params.status);
  const reviewSearch = String(params.q || "").trim();
  const filteredItems = filterImportReviewItems(
    selectedItems,
    activeReviewFilter,
    reviewSearch,
  );
  const manualDefaultLocation = userWithPlayer?.playerId
    ? await ensureDefaultLocation(prisma, userWithPlayer.playerId)
    : null;
  const manualLocations = userWithPlayer?.playerId
    ? (await getLocationsForOwner(prisma, userWithPlayer.playerId)).filter(
        (location) =>
          location.active &&
          location.kind === InventoryLocationKind.NORMAL &&
          !location.systemManaged,
      )
    : [];
  const manualSectionSuggestions = userWithPlayer?.playerId
    ? (
        await prisma.inventoryItem.findMany({
          where: {
            currentOwnerId: userWithPlayer.playerId,
            locationSection: { not: null },
            quantity: { gt: 0 },
          },
          select: { locationSection: true },
          distinct: ["locationSection"],
          orderBy: { locationSection: "asc" },
        })
      ).flatMap((item) => (item.locationSection ? [item.locationSection] : []))
    : [];
  const exportOwnerIds = isAdmin
    ? players.map((player) => player.id)
    : userWithPlayer?.playerId
      ? [userWithPlayer.playerId]
      : [];
  const exportLocationRows = exportOwnerIds.length
    ? await prisma.inventoryLocation.findMany({
        where: {
          ownerPlayerId: { in: exportOwnerIds },
          active: true,
          kind: InventoryLocationKind.NORMAL,
          systemManaged: false,
        },
        select: {
          id: true,
          name: true,
          parentLocationId: true,
          ownerPlayerId: true,
        },
        orderBy: [{ ownerPlayerId: "asc" }, { name: "asc" }],
      })
    : [];
  const exportLocations = withLocationPaths(exportLocationRows);
  const exportOwners = (
    isAdmin
      ? players
      : players.filter((player) => player.id === userWithPlayer?.playerId)
  ).map((player) => ({
    id: player.id,
    name: player.displayName,
    locations: exportLocations
      .filter((location) => location.ownerPlayerId === player.id)
      .map((location) => ({ id: location.id, name: location.path })),
  }));
  const requestedExportOwnerId = String(params.ownerId || "");
  const initialExportOwnerId = exportOwners.some(
    (owner) => owner.id === requestedExportOwnerId,
  )
    ? requestedExportOwnerId
    : (defaultPlayer?.id ?? exportOwners[0]?.id ?? "");
  const requestedExportLocationId = Array.isArray(params.locationId)
    ? String(params.locationId[0] || "")
    : String(params.locationId || "");
  const locationsForSelectedOwner = selectedBatch
    ? (
        await getLocationsForOwner(prisma, selectedBatch.selectedPlayerId)
      ).filter(
        (location) =>
          location.active &&
          location.kind === InventoryLocationKind.NORMAL &&
          !location.systemManaged,
      )
    : [];
  const locationReview = reviewImportLocations(
    selectedItems.filter(isImportItemReadyToCommit), locationsForSelectedOwner,
  );
  const unavailableNames = [...new Set(locationReview.missing.values())];
  const listedNames = unavailableNames.slice(0, 5).join(", ");
  const otherNames = unavailableNames.length > 5 ? ` and ${unavailableNames.length - 5} more` : "";
  const selectedOwnerSectionSuggestions = selectedBatch
    ? (
        await prisma.inventoryItem.findMany({
          where: {
            currentOwnerId: selectedBatch.selectedPlayerId,
            locationSection: { not: null },
            quantity: { gt: 0 },
          },
          select: { locationSection: true },
          distinct: ["locationSection"],
          orderBy: { locationSection: "asc" },
        })
      ).flatMap((item) => (item.locationSection ? [item.locationSection] : []))
    : [];
  const summary = getImportReviewSummary(selectedItems);
  const importStorageLocations = await getStorageLocations(
    prisma,
    locationsForSelectedOwner,
  );
  const manualStorageLocations = await getStorageLocations(
    prisma,
    manualLocations,
  );
  const filterCounts = {
    all: selectedItems.length,
    resolved: filterImportReviewItems(selectedItems, "resolved").length,
    "needs-review": filterImportReviewItems(selectedItems, "needs-review")
      .length,
    unresolved: filterImportReviewItems(selectedItems, "unresolved").length,
    failed: filterImportReviewItems(selectedItems, "failed").length,
    skipped: filterImportReviewItems(selectedItems, "skipped").length,
    committed: filterImportReviewItems(selectedItems, "committed").length,
  };
  const unresolvedCount =
    summary.needsReview + summary.unresolved + summary.failed;
  const firstProblemItem = selectedItems.find((item) =>
    ["needs-review", "unresolved", "failed"].includes(
      getImportReviewBucket(item),
    ),
  );
  const resolverItem = params.resolveItemId
    ? selectedItems.find((item) => item.id === params.resolveItemId)
    : null;
  const resolverParsed = resolverItem?.parsedRowJson as ParsedRow | undefined;
  const resolverQuery = resolverParsed
    ? buildResolverQuery(resolverParsed, params.resolverQ)
    : "";
  const resolverSearch =
    resolverItem && resolverQuery
      ? await searchLocalThenScryfallCards(resolverQuery)
      : { cards: [], message: "" };
  const resolverResults = resolverSearch.cards;
  const maintenanceSummary = isAdmin
    ? {
        previewFailed: await prisma.importBatch.count({
          where: {
            status: {
              in: [
                "PREVIEW",
                "FAILED",
                "CANCELLED",
                "preview",
                "failed",
                "cancelled",
              ],
            },
          },
        }),
        totalBatches: await prisma.importBatch.count(),
        unresolvedItems: await prisma.importBatchItem.count({
          where: {
            status: {
              in: ["unmatched", "ambiguous", "error", "suggested_match"],
            },
          },
        }),
      }
    : null;
  const undoPreview = selectedBatch
    ? {
        totalItems: selectedItems.length,
        legacySourceRecords: selectedItems.filter((item) =>
          Boolean(item.pullId),
        ).length,
        inventoryDeletes: selectedItems.filter(
          (item) =>
            item.status === "imported" &&
            item.createdNewInventoryItem &&
            item.beforeQuantity === 0 &&
            item.inventoryItemId,
        ).length,
        quantityReductions: selectedItems.filter(
          (item) =>
            item.status === "imported" &&
            item.updatedExistingInventoryItem &&
            item.inventoryItemId,
        ).length,
        cannotUndo: selectedItems.filter(
          (item) =>
            item.status === "imported" &&
            (Boolean(item.pullId) ||
              !item.quantityImported ||
              item.beforeQuantity === null ||
              item.beforeQuantity === undefined ||
              item.afterQuantity === null ||
              item.afterQuantity === undefined),
        ).length,
      }
    : null;
  const selectedProgress = selectedBatch
    ? calculateImportProgress({
        batchStatus: selectedBatch.status,
        itemStatuses: selectedItems.map((item) => item.status),
      })
    : null;
  const selectedResolutionJob = selectedBatch?.resolutionJobs?.[0] ?? null;
  const selectedResolutionJobSnapshot = serializeImportResolutionJob(
    selectedResolutionJob,
  );
  const importResolutionConfig = getImportResolutionJobConfig();
  const canCommitSelectedBatch = Boolean(
    selectedBatch &&
    selectedBatch.status === "PREVIEW" &&
    !selectedBatch.importType.endsWith(":preview") &&
    summary.readyToCommit > 0,
  );
  const commitBlockedReason = selectedBatch?.importType.endsWith(":preview")
    ? "This batch is preview only. Upload again with an import behavior to commit records."
    : selectedBatch && ["IMPORTED", "UNDONE"].includes(selectedBatch.status)
      ? "This import has already been committed or closed."
      : summary.readyToCommit <= 0
        ? "No cards are ready to commit."
        : unresolvedCount > 0
          ? `${unresolvedCount} rows still need review. You can commit ${summary.readyToCommit} ready rows now or resolve remaining rows first.`
          : "Ready to commit.";
  const defaultDestinationLocation = locationsForSelectedOwner[0];
  const inventoryLink = defaultDestinationLocation
    ? `/inventory?locationId=${defaultDestinationLocation.id}`
    : "/inventory";

  const workspaceView = selectedBatch
    ? "review"
    : params.exportTools === "1"
      ? "export"
      : params.singleCardAdded === "1"
        ? "add"
        : ["add", "export", "history"].includes(params.view ?? "")
          ? params.view!
          : "csv";
  const addedItem = workspaceView === "add" && params.singleCardAdded === "1" && params.addedItem && user.playerId
    ? await prisma.inventoryItem.findFirst({
        where: { id: params.addedItem, currentOwnerId: user.playerId },
        select: { card: { select: { name: true, setCode: true, collectorNumber: true } }, location: { select: { id: true, name: true } }, locationSection: true },
      })
    : null;
  const addedFilter = new URLSearchParams();
  if (addedItem) {
    addedFilter.set("cardName", addedItem.card.name);
    addedFilter.set("set", addedItem.card.setCode);
    if (addedItem.location) addedFilter.set("locationId", addedItem.location.id);
    if (addedItem.locationSection) addedFilter.set("locationSection", addedItem.locationSection);
    addedFilter.set("locationSectionMatch", addedItem.locationSection ? "exact" : "empty");
  }
  const readyCopyCount = selectedItems
    .filter(isImportItemReadyToCommit)
    .reduce(
      (sum, item) => sum + Number((item.parsedRowJson as ParsedRow).quantity),
      0,
    );
  const duplicatePolicy = selectedBatch?.importType.split(":")[1] || "add";
  const duplicateLabel =
    duplicatePolicy === "preview"
      ? "Preview only"
      : duplicatePolicy === "separate"
        ? "Keep separate rows where possible"
        : "Add to matching inventory";
  const recentBatches = [
    ...history.filter((batch) =>
      ["PREVIEW", "PARTIALLY_IMPORTED"].includes(batch.status),
    ),
    ...history.filter(
      (batch) => !["PREVIEW", "PARTIALLY_IMPORTED"].includes(batch.status),
    ),
  ].slice(0, 6);

  return (
    <main className="imports-workspace min-w-0 p-3 sm:p-6 space-y-4">
      <Nav />
      <ImportTaskNav selected={workspaceView}>
        {selectedBatch && (
          <a
            href={buildImportReviewUrl(selectedBatch.id)}
            aria-current="page"
          >
            Batch review
          </a>
        )}
      </ImportTaskNav>
      {workspaceView === "add" && (
        <section
          className={cn(filterPanelClass, "space-y-3")}
          aria-labelledby="manual-add-title"
        >
          <h1 id="manual-add-title" className="collection-heading">Add one card</h1>
          <p className="text-sm text-[var(--app-muted)]">
            Adding to {userWithPlayer?.player?.displayName ?? "your inventory"}.

          </p>
          {addedItem && <p role="status" className="app-panel flex flex-wrap items-center justify-between gap-2 p-3">
            <span>Added {addedItem.card.name} ({addedItem.card.setCode.toUpperCase()} #{addedItem.card.collectorNumber}) to {addedItem.location?.name || "Inventory"}{addedItem.locationSection && `, section ${addedItem.locationSection}`}.</span>
            <a href={`/inventory?${addedFilter}`} className="underline">View in Inventory</a>
          </p>}
          {params.alreadyAdded === "1" && <p role="status">This addition was already saved. Your quantity was recorded once.</p>}
          <SingleCardInventoryAdd
            key={params.receipt || user.id}
            userId={user.id}
            receipt={params.singleCardAdded === "1" ? params.receipt : undefined}
            storageLocations={manualStorageLocations}
            locations={manualLocations.map((location) => ({
              id: location.id,
              name: location.path,
            }))}
            defaultLocationId={manualDefaultLocation?.id}
            sectionSuggestions={manualSectionSuggestions}
            added={params.singleCardAdded === "1" && !addedItem}
            embedded
          />
        </section>
      )}
      {workspaceView === "export" && (
        <section className={cn(filterPanelClass, "space-y-3")}>
          <h1 className="collection-heading">Export inventory</h1>
          <InventoryExportForm
            owners={exportOwners}
            initialOwnerId={initialExportOwnerId}
            initialLocationId={requestedExportLocationId}
            adminMode={isAdmin}
          />
        </section>
      )}
      {workspaceView === "csv" && (
        <section className={cn(filterPanelClass, "space-y-4")}>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h1 className="collection-heading">Import a file</h1>
              <p className="text-sm text-[var(--app-muted)]">
                MTG Inventory sample files and Moxfield collection exports are
                supported.
              </p>
            </div>
            <span className="rounded-md border border-[var(--app-border)] bg-[var(--app-surface-2)] px-3 py-2 text-xs text-[var(--app-muted)]">
              {isAdmin
                ? "Admin mode: choose target owner"
                : defaultPlayer
                  ? `Importing for ${defaultPlayer.displayName}`
                  : "Importing into your inventory"}
            </span>
          </div>
          <form
            action={previewImport}
            className="grid gap-3 lg:grid-cols-[minmax(180px,0.8fr)_minmax(220px,1fr)_minmax(220px,1.1fr)_auto] lg:items-end"
            encType="multipart/form-data"
          >
            {isAdmin ? (
              <>
                <label className={filterFieldClass}>
                  Current owner
                  <select
                    name="selectedPlayerId"
                    defaultValue={defaultPlayer?.id}
                    className={cn(filterSelectClass, "mt-1 w-full")}
                  >
                    {players.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.displayName}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            ) : (
              <>
                <input
                  type="hidden"
                  name="selectedPlayerId"
                  value={defaultPlayer?.id ?? ""}
                />
              </>
            )}
            <label className={filterFieldClass}>
              Duplicate behavior
              <select
                name="duplicateBehavior"
                className={cn(filterSelectClass, "mt-1 w-full")}
              >
                <option value="add">
                  Add quantities to existing matching inventory item
                </option>
                <option value="separate">
                  Create separate inventory rows where possible
                </option>
                <option value="preview">Preview only</option>
              </select>
            </label>
            <label className={filterFieldClass}>
              CSV file
              <input
                name="csvFile"
                type="file"
                accept=".csv,text/csv"
                required
                className={cn(filterInputClass, "mt-1 w-full")}
              />
            </label>
            <a className="text-sm underline lg:row-start-2" href="/api/imports/sample">Download sample CSV</a>
            <SubmitButton
              pendingLabel="Identifying cards…"
              className={cn(filterPrimaryButtonClass, "lg:min-w-36")}
            >
              Preview Import
            </SubmitButton>
          </form>
          <div className="border-t border-[var(--app-border)] pt-3">
            <div className="mb-2 flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">Recent imports</h3>
              <a
                className="text-xs underline"
                href="/imports?view=history#import-history"
              >
                Full history
              </a>
            </div>
            <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
              {recentBatches.map((batch) => (
                <a
                  key={batch.id}
                  className={cn(
                    "rounded-md border p-3 text-sm transition-colors",
                    selectedBatch?.id === batch.id
                      ? "border-[var(--app-accent)] bg-[var(--app-accent-soft)]"
                      : "border-[var(--app-border)] bg-[var(--app-surface)] hover:border-[var(--app-border-strong)]",
                  )}
                  href={`${buildImportReviewUrl(batch.id)}#import-review`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="block truncate font-medium">
                      {batch.filename}
                    </span>
                    <span className="rounded border border-[var(--app-border)] px-2 py-0.5 text-[10px] uppercase text-[var(--app-muted)]">
                      {batch.status}
                    </span>
                  </div>
                  <div className="mt-1 text-xs text-[var(--app-muted)]">
                    {batch.createdAt.toLocaleString()} -{" "}
                    {batch.selectedPlayer.displayName}
                  </div>
                  <div className="mt-1 text-xs text-[var(--app-muted)]">
                    {batch.totalRows} rows - {batch.errorRows} need review
                  </div>
                </a>
              ))}
              {history.length === 0 ? (
                <p className="rounded-md border border-[var(--app-border)] bg-[var(--app-surface)] p-3 text-sm text-[var(--app-muted)]">
                  No imports yet. Upload a CSV to start a review batch.
                </p>
              ) : null}
            </div>
          </div>
        </section>
      )}

      {workspaceView === "history" && (
        <section id="import-history" className="space-y-2 scroll-mt-4">
          <h1 className="collection-heading">Import History</h1>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[var(--app-border)]">
                  <th>Filename</th>
                  <th>Date</th>
                  <th>Owner</th>
                  <th>Total</th>
                  <th>Imported</th>
                  <th>Skipped</th>
                  <th>Manual</th>
                  <th>Warnings</th>
                  <th>Unmatched</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {history.map((batch) => {
                  const manual = batch.items.filter((i) =>
                    ["resolved", "manually_resolved", "changed"].includes(
                      i.status,
                    ),
                  ).length;
                  return (
                    <tr
                      key={batch.id}
                      className="border-b border-[var(--app-border)]"
                    >
                      <td>
                        <a
                          className="underline"
                          href={`/imports?batchId=${batch.id}`}
                        >
                          {batch.filename}
                        </a>
                      </td>
                      <td>{batch.createdAt.toLocaleString()}</td>
                      <td>{batch.selectedPlayer.displayName}</td>
                      <td>{batch.totalRows}</td>
                      <td>{batch.matchedRows}</td>
                      <td>{batch.skippedRows}</td>
                      <td>{manual}</td>
                      <td>{batch.warningRows}</td>
                      <td>{batch.errorRows}</td>
                      <td>{batch.status}</td>
                      <td>
                        <details className="min-w-48 rounded border border-[var(--app-border)] px-2 py-1">
                          <summary className="cursor-pointer">Actions</summary>
                          <div className="mt-2 space-y-2">
                            <a
                              className="block underline"
                              href={`${buildImportReviewUrl(batch.id)}#import-review`}
                            >
                              Open review
                            </a>
                            <form action={deleteImportHistory}>
                              <input
                                type="hidden"
                                name="batchId"
                                value={batch.id}
                              />
                              <SubmitButton
                                pendingLabel="Clearingâ€¦"
                                className="underline"
                                minWidthClassName="min-w-24"
                              >
                                Clear this history
                              </SubmitButton>
                            </form>
                            {isAdmin &&
                            ["IMPORTED", "imported"].includes(batch.status) ? (
                              <form
                                action={undoImportBatch}
                                className="space-y-1"
                              >
                                <input
                                  type="hidden"
                                  name="batchId"
                                  value={batch.id}
                                />
                                <label className="block">
                                  Type DELETE IMPORT
                                  <input
                                    name="confirmation"
                                    className="mt-1 w-full border p-1 bg-[var(--app-surface-2)]"
                                  />
                                </label>
                                <SubmitButton
                                  pendingLabel="Undoingâ€¦"
                                  className="underline text-red-200"
                                  minWidthClassName="min-w-20"
                                >
                                  Undo import
                                </SubmitButton>
                              </form>
                            ) : null}
                          </div>
                        </details>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <ServerListPagination label="Import history" path="/imports" anchor="#import-history"
            query={params} page={historyPage} rememberSize />
        </section>
      )}

      {workspaceView === "history" && isAdmin && maintenanceSummary ? (
        <section className="border border-[var(--app-border)] rounded p-4 space-y-3">
          <h2 className="text-xl font-semibold">Import Maintenance</h2>
          <div className="grid md:grid-cols-3 gap-2 text-sm">
            <div className="border border-[var(--app-border)] rounded p-2">
              <div className="text-[var(--app-muted)]">
                Preview / failed imports
              </div>
              <div className="text-2xl font-bold">
                {maintenanceSummary.previewFailed}
              </div>
            </div>
            <div className="border border-[var(--app-border)] rounded p-2">
              <div className="text-[var(--app-muted)]">
                Total import batches
              </div>
              <div className="text-2xl font-bold">
                {maintenanceSummary.totalBatches}
              </div>
            </div>
            <div className="border border-[var(--app-border)] rounded p-2">
              <div className="text-[var(--app-muted)]">Unresolved rows</div>
              <div className="text-2xl font-bold">
                {maintenanceSummary.unresolvedItems}
              </div>
            </div>
          </div>
          <div className="grid gap-3 text-sm md:grid-cols-2 xl:grid-cols-4">
            {latestImportedBatch ? (
              <details className="border border-red-800 rounded p-3">
                <summary className="cursor-pointer font-semibold">
                  Undo most recent import
                </summary>
                <p className="my-2 text-[var(--app-muted)]">
                  Reverses tracked inventory changes from{" "}
                  <strong>{latestImportedBatch.filename}</strong>. This is for
                  the newest committed import only.
                </p>
                <form action={undoImportBatch} className="space-y-2">
                  <input
                    type="hidden"
                    name="batchId"
                    value={latestImportedBatch.id}
                  />
                  <label className="block">
                    Type DELETE IMPORT
                    <input
                      name="confirmation"
                      className="mt-1 w-full border p-2 bg-[var(--app-surface-2)]"
                    />
                  </label>
                  <SubmitButton
                    pendingLabel="Undoing importâ€¦"
                    className="border border-red-700 px-3 py-2"
                  >
                    Undo latest import
                  </SubmitButton>
                </form>
              </details>
            ) : null}
            <details className="border border-amber-800 rounded p-3">
              <summary className="cursor-pointer font-semibold">
                Clear preview / failed imports
              </summary>
              <p className="my-2 text-[var(--app-muted)]">
                Deletes PREVIEW, FAILED, and CANCELLED import batches and their
                row history only. Inventory is not touched.
              </p>
              <form action={purgePreviewFailedImports}>
                <SubmitButton
                  pendingLabel="Clearing…"
                  className="border border-amber-600 px-3 py-2"
                >
                  Confirm clear preview / failed
                </SubmitButton>
              </form>
            </details>
            <details className="border border-red-800 rounded p-3">
              <summary className="cursor-pointer font-semibold">
                Clear all import history
              </summary>
              <p className="my-2 text-[var(--app-muted)]">
                Deletes all ImportBatch and ImportBatchItem history. Inventory
                is not touched.
              </p>
              <form action={deleteImportHistory}>
                <SubmitButton
                  pendingLabel="Deleting history…"
                  className="border border-red-700 px-3 py-2"
                >
                  Confirm delete history
                </SubmitButton>
              </form>
            </details>
            <form
              action={retryUnresolvedRows}
              className="border border-[var(--app-border)] rounded p-3 space-y-2"
            >
              <input type="hidden" name="scope" value="all" />
              <div className="font-semibold">Retry all unresolved rows</div>
              <p className="text-[var(--app-muted)]">
                Admin-only retry across every batch.
              </p>
              <SubmitButton
                pendingLabel="Retrying rows…"
                name="mode"
                value="normal_retry"
                className="border px-3 py-2 mr-2"
              >
                Retry unresolved rows
              </SubmitButton>
              <SubmitButton
                pendingLabel="Deep resolving…"
                name="mode"
                value="deep_resolve"
                className="border px-3 py-2"
              >
                Deep resolve unresolved rows
              </SubmitButton>
            </form>
          </div>
        </section>
      ) : null}

      {workspaceView === "history" && !isAdmin && history.length ? (
        <section className={cn(filterPanelClass, "space-y-3")}>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-semibold">Import history tools</h2>
              <p className="text-sm text-[var(--app-muted)]">
                Clear your own import batch history. Inventory records are not
                changed.
              </p>
            </div>
            <form action={deleteImportHistory}>
              <SubmitButton
                pendingLabel="Clearing historyâ€¦"
                className="border border-red-700 px-3 py-2"
              >
                Clear my import history
              </SubmitButton>
            </form>
          </div>
        </section>
      ) : null}

      {selectedBatch ? (
        <section
          id="import-review"
          className={cn(filterPanelClass, "scroll-mt-4 space-y-4")}
        >
          {params.locationReview === "1" && (
            <p role="alert">Review the unavailable CSV locations and confirm the destination before committing.</p>
          )}
          {Number(params.fallbackRows) > 0 && (
            <p role="status">{Number(params.fallbackRows)} CSV {Number(params.fallbackRows) === 1 ? "row used" : "rows used"} the confirmed fallback destination. Each row records where its copies went.</p>
          )}
          <div>
            <h1 className="text-xl font-semibold">
              {selectedBatch.status === "IMPORTED"
                ? "Completed"
                : selectedBatch.status === "UNDONE"
                  ? "Undone"
                  : "Review"}
              : {selectedBatch.filename}
            </h1>
            <p className="text-sm text-[var(--app-muted)]">
              Owner: {selectedBatch.selectedPlayer.displayName} · Status:{" "}
              {selectedBatch.status}
              {selectedResolutionJob &&
                isActiveImportResolutionStatus(selectedResolutionJob.status) &&
                ` · Identifying cards: ${selectedResolutionJob.processedRows} / ${selectedResolutionJob.eligibleRowsAtStart} rows`}
            </p>
          </div>
          <p className="text-sm text-[var(--app-muted)]">
            {summary.parsedLines} rows · {summary.totalCards} physical copies ·
            Duplicate policy: {duplicateLabel}. Uploaded rows and saved edits
            remain available in History; leaving does not commit cards. Unsaved
            destination and row edits are discarded.
          </p>
          <div
            data-import-summary
            className="sticky top-2 z-20 rounded-lg border border-[var(--app-border-strong)] bg-[var(--app-surface)] p-3 flex flex-wrap items-center justify-between gap-2"
          >
            <p className="text-sm">
              <strong>
                <span className="hidden sm:inline">
                  {summary.readyToCommit} ready rows ·{" "}
                </span>
                {readyCopyCount} copies<span className="sm:hidden"> ready</span>
              </strong>
              <span className="hidden sm:inline">
                {" "}
                · {unresolvedCount} need review · {summary.committed} committed
              </span>
            </p>
            <div className="flex flex-wrap gap-2">
              {!["IMPORTED", "UNDONE"].includes(selectedBatch.status) &&
              duplicatePolicy !== "preview" ? (
                <a href="#import-commit" className={filterPrimaryButtonClass}>
                  Review &amp; commit
                </a>
              ) : (
                <a className={filterButtonClass} href={inventoryLink}>
                  View Inventory
                </a>
              )}
              <a
                className={cn(filterButtonClass, "hidden sm:block")}
                href="/imports?view=history"
              >
                Back to history
              </a>
            </div>
          </div>

          <div className="flex flex-wrap gap-2 text-sm">
            <form action={startImportResolutionJob}>
              <input type="hidden" name="batchId" value={selectedBatch.id} />
              <input
                type="hidden"
                name="returnStatus"
                value={activeReviewFilter}
              />
              <input type="hidden" name="returnQ" value={reviewSearch} />
              <SubmitButton
                pendingLabel="Starting resolution…"
                disabled={Boolean(
                  selectedResolutionJob &&
                  isActiveImportResolutionStatus(selectedResolutionJob.status),
                )}
                className="border px-3 py-2 disabled:opacity-50"
              >
                {selectedResolutionJob &&
                ["FAILED", "STALE"].includes(selectedResolutionJob.status)
                  ? "Resume Resolution"
                  : selectedResolutionJob?.status === "COMPLETED_WITH_REVIEW"
                    ? "Resolve Remaining"
                    : "Resolve Import"}
              </SubmitButton>
            </form>
            {selectedResolutionJob &&
            isActiveImportResolutionStatus(selectedResolutionJob.status) ? (
              <form action={cancelResolutionJobAction}>
                <input
                  type="hidden"
                  name="returnStatus"
                  value={activeReviewFilter}
                />
                <input type="hidden" name="returnQ" value={reviewSearch} />
                <input
                  type="hidden"
                  name="jobId"
                  value={selectedResolutionJob.id}
                />
                <SubmitButton
                  pendingLabel="Cancelling…"
                  className="border border-red-700 px-3 py-2 text-red-200"
                >
                  Cancel Resolution
                </SubmitButton>
              </form>
            ) : null}
            {firstProblemItem ? (
              <a
                className="border px-3 py-2"
                href={buildImportReviewUrl(selectedBatch.id, {
                  status: activeReviewFilter,
                  q: reviewSearch,
                  resolveItemId: firstProblemItem.id,
                })}
              >
                Review unresolved rows
              </a>
            ) : null}
            {isAdmin ? (
              <details className="border border-[var(--app-border)] rounded px-3 py-2">
                <summary className="cursor-pointer">Batch maintenance</summary>
                <div className="mt-3 space-y-3">
                  <form action={deleteImportHistory}>
                    <input
                      type="hidden"
                      name="batchId"
                      value={selectedBatch.id}
                    />
                    <SubmitButton
                      pendingLabel="Deleting history…"
                      className="border px-3 py-2"
                    >
                      Delete history only
                    </SubmitButton>
                  </form>
                  {undoPreview ? (
                    <div className="border border-red-800 rounded p-3 space-y-2">
                      <p className="font-semibold">
                        Undo preview for {selectedBatch.filename}
                      </p>
                      <p>
                        Total items: {undoPreview.totalItems} • Legacy source
                        records requiring manual review:{" "}
                        {undoPreview.legacySourceRecords} • Inventory entries
                        emptied: {undoPreview.inventoryDeletes} • Quantity
                        reductions: {undoPreview.quantityReductions} • Cannot
                        undo: {undoPreview.cannotUndo}
                      </p>
                      <p className="text-sm text-[var(--app-muted)]">
                        Inventory and audit history are retained. Rows changed
                        since import require manual review and will not be
                        reversed.
                      </p>
                      {undoPreview.cannotUndo ? (
                        <p className="text-amber-300">
                          Some rows cannot be automatically undone because they
                          lack safe undo tracking or reference legacy source
                          records.
                        </p>
                      ) : null}
                      <form action={undoImportBatch} className="space-y-2">
                        <input
                          type="hidden"
                          name="batchId"
                          value={selectedBatch.id}
                        />
                        <label className="block">
                          Type DELETE IMPORT
                          <input
                            name="confirmation"
                            className="ml-2 border p-1 bg-[var(--app-surface-2)]"
                          />
                        </label>
                        <SubmitButton
                          pendingLabel="Undoing import…"
                          className="border border-red-700 px-3 py-2"
                        >
                          Undo import quantities
                        </SubmitButton>
                      </form>
                    </div>
                  ) : null}
                </div>
              </details>
            ) : null}
          </div>

          <div className="rounded border border-[var(--app-border)] bg-[var(--app-surface)] p-3 space-y-3">
            <form method="get" className="flex flex-wrap gap-2 items-end">
              <input type="hidden" name="batchId" value={selectedBatch.id} />
              <input type="hidden" name="status" value={activeReviewFilter} />
              <label className="flex-1 min-w-0 basis-64 text-sm">
                Search import rows
                <input
                  name="q"
                  defaultValue={reviewSearch}
                  placeholder="Card, raw row, set, collector #, error, location…"
                  className="mt-1 w-full border p-2 bg-[var(--app-surface-2)]"
                />
              </label>
              <BrowseSubmitButton className="border px-3 py-2" pendingLabel="Searching rows...">Search</BrowseSubmitButton>
              {reviewSearch ? (
                <a
                  className="border px-3 py-2"
                  href={buildImportReviewUrl(selectedBatch.id, {
                    status: activeReviewFilter,
                  })}
                >
                  Clear search
                </a>
              ) : null}
            </form>
            <div
              className="flex flex-wrap gap-2 text-sm"
              aria-label="Import row status filters"
            >
              {importReviewFilters.map((filter) => {
                const count = filterCounts[filter.key];
                const active = activeReviewFilter === filter.key;
                return (
                  <a
                    key={filter.key}
                    className={`rounded border px-3 py-2 ${
                      active
                        ? "border-sky-500 bg-sky-950 text-sky-100"
                        : "border-[var(--app-border)] text-[var(--app-text)]"
                    }`}
                    href={buildImportReviewUrl(selectedBatch.id, {
                      status: filter.key,
                      q: reviewSearch,
                    })}
                  >
                    {filter.label} {count}
                  </a>
                );
              })}
              <a
                className="rounded border border-amber-600 px-3 py-2 text-amber-100"
                href={buildImportReviewUrl(selectedBatch.id, {
                  status: "unresolved",
                  q: reviewSearch,
                })}
              >
                Needs review / unresolved only
              </a>
            </div>
            <p className="text-sm text-[var(--app-muted)]">
              Showing {filteredItems.length} of {selectedItems.length} parsed
              rows.
            </p>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[var(--app-border)]">
                  <th>Row</th>
                  <th>Qty</th>
                  <th>Imported Name</th>
                  <th>Image</th>
                  <th>Matched Card</th>
                  <th>Set</th>
                  <th>#</th>
                  <th>Foil Raw</th>
                  <th>Foil Status</th>
                  <th>Condition</th>
                  <th>Language</th>
                  <th>Location</th>
                  <th>Status</th>
                  <th>Message</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredItems.map((item) => {
                  const parsed = item.parsedRowJson as ParsedRow;
                  const parseError = ["skipped", "imported"].includes(item.status)
                    ? null : importRowParseError(parsed);
                  const displayStatus = parseError ? "error" : item.status;
                  const img = cardImage(item.cardPrinting);
                  const actionLabel =
                    item.status === "ambiguous"
                      ? "Choose Match"
                      : item.cardPrintingId
                        ? "Change Match"
                        : "Resolve";
                  return (
                    <tr
                      key={item.id}
                      id={`import-row-${item.id}`}
                      className="border-b border-[var(--app-border)] align-top"
                    >
                      <td>{item.rowNumber}</td>
                      <td>{parsed.quantity}</td>
                      <td>{parsed.name}</td>
                      <td>
                        {img ? (
                          <img
                            src={img}
                            alt=""
                            loading="lazy"
                            className="h-16 rounded"
                          />
                        ) : (
                          <div className="h-16 w-12 rounded border border-[var(--app-border)] text-[10px] flex items-center justify-center text-zinc-500">
                            No image
                          </div>
                        )}
                      </td>
                      <td>{item.cardPrinting?.name ?? "—"}</td>
                      <td>
                        {item.cardPrinting?.setCode?.toUpperCase() ??
                          parsed.setCode?.toUpperCase() ??
                          "—"}
                      </td>
                      <td>
                        {item.cardPrinting?.collectorNumber ??
                          parsed.collectorNumber ??
                          "—"}
                      </td>
                      <td>{parsed.foilRaw ?? ""}</td>
                      <td>{item.parsedFoilStatus}</td>
                      <td>{item.parsedCondition}</td>
                      <td>{parsed.language}</td>
                      <td>
                        {parsed.locationName || "—"}
                        {locationReview.missing.has(item.id) && (
                          <span className="block text-amber-300">Unavailable for this owner</span>
                        )}
                        {parsed.locationSection
                          ? ` / ${parsed.locationSection}`
                          : ""}
                      </td>
                      <td>
                        <span
                          className={`inline-block rounded border px-2 py-1 text-xs ${statusBadgeClass(displayStatus)}`}
                        >
                          {displayStatus}
                        </span>
                      </td>
                      <td className="max-w-xs">
                        {parseError ?? item.message ?? parsed.warning ?? ""}
                      </td>
                      <td className="space-y-1">
                        <a
                          className="block underline"
                          href={buildImportReviewUrl(selectedBatch.id, {
                            status: activeReviewFilter,
                            q: reviewSearch,
                            resolveItemId: item.id,
                          })}
                        >
                          {actionLabel}
                        </a>
                        <form action={retryUnresolvedRows}>
                          <input
                            type="hidden"
                            name="batchId"
                            value={selectedBatch.id}
                          />
                          <input type="hidden" name="itemId" value={item.id} />
                          <input
                            type="hidden"
                            name="returnStatus"
                            value={activeReviewFilter}
                          />
                          <input
                            type="hidden"
                            name="returnQ"
                            value={reviewSearch}
                          />
                          <SubmitButton
                            pendingLabel="Retrying…"
                            name="mode"
                            value="normal_retry"
                            className="underline"
                            minWidthClassName="min-w-20"
                          >
                            Retry row
                          </SubmitButton>
                        </form>
                        <form action={setRowSkipped}>
                          {item.status === "skipped" ? (
                            <>
                              <input
                                type="hidden"
                                name="itemId"
                                value={item.id}
                              />
                              <input
                                type="hidden"
                                name="returnStatus"
                                value={activeReviewFilter}
                              />
                              <input
                                type="hidden"
                                name="returnQ"
                                value={reviewSearch}
                              />
                              <input type="hidden" name="unskip" value="true" />
                              <SubmitButton
                                pendingLabel="Restoring…"
                                className="underline"
                                minWidthClassName="min-w-16"
                              >
                                Unskip
                              </SubmitButton>
                            </>
                          ) : (
                            <>
                              <input
                                type="hidden"
                                name="itemId"
                                value={item.id}
                              />
                              <input
                                type="hidden"
                                name="returnStatus"
                                value={activeReviewFilter}
                              />
                              <input
                                type="hidden"
                                name="returnQ"
                                value={reviewSearch}
                              />
                              <SubmitButton
                                pendingLabel="Skipping…"
                                className="underline"
                                minWidthClassName="min-w-16"
                              >
                                Skip
                              </SubmitButton>
                            </>
                          )}
                        </form>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <details
            open={Boolean(
              selectedResolutionJob &&
              isActiveImportResolutionStatus(selectedResolutionJob.status),
            )}
            className="rounded border border-[var(--app-border)] p-3"
          >
            <summary className="cursor-pointer">
              Identification progress and diagnostics
            </summary>
            {selectedProgress ? (
              <ImportProgressPanel
                batchId={selectedBatch.id}
                initialProgress={selectedProgress}
                initialResolutionJob={selectedResolutionJobSnapshot}
                pollIntervalMs={importResolutionConfig.pollIntervalMs}
              />
            ) : null}
          </details>
          <details className="rounded border border-[var(--app-border)] p-3">
            <summary className="cursor-pointer">
              All row counts and warnings
            </summary>
            <div className="grid grid-cols-2 md:grid-cols-5 lg:grid-cols-9 gap-2 text-sm">
              {[
                [
                  "Parsed lines",
                  summary.parsedLines,
                  "border-[var(--app-border)]",
                ],
                [
                  "Ready to commit",
                  summary.readyToCommit,
                  "border-emerald-700",
                ],
                ["Resolved", summary.resolved, "border-emerald-700"],
                ["Needs review", summary.needsReview, "border-amber-700"],
                ["Unresolved", summary.unresolved, "border-red-800"],
                ["Failed", summary.failed, "border-red-900"],
                ["Skipped", summary.skipped, "border-zinc-600"],
                ["Committed", summary.committed, "border-emerald-800"],
                ["Warnings", summary.warnings, "border-yellow-700"],
              ].map(([label, value, border]) => (
                <div
                  key={String(label)}
                  className={`rounded border ${border} bg-[var(--app-surface)] p-2`}
                >
                  <div className="text-[var(--app-muted)]">{label}</div>
                  <div className="text-2xl font-bold">{value}</div>
                </div>
              ))}
            </div>
            <div className="h-3 overflow-hidden rounded bg-[var(--app-surface-2)] flex">
              {summary.parsedLines
                ? [
                    ["bg-emerald-600", summary.resolved],
                    ["bg-amber-600", summary.needsReview],
                    ["bg-red-700", summary.unresolved + summary.failed],
                    ["bg-zinc-600", summary.skipped],
                    ["bg-emerald-800", summary.committed],
                  ].map(([cls, count], index) => (
                    <div
                      key={index}
                      className={String(cls)}
                      style={{
                        width: `${(Number(count) / summary.parsedLines) * 100}%`,
                      }}
                    />
                  ))
                : null}
            </div>
          </details>
          {unresolvedCount > 0 ? (
            <p className="rounded border border-red-800 bg-red-950/40 p-3 text-sm text-red-100">
              {commitBlockedReason}
            </p>
          ) : null}
          {!["IMPORTED", "UNDONE"].includes(selectedBatch.status) &&
          !selectedBatch.importType.endsWith(":preview") ? (
            <form
              action={confirmImport}
              id="import-commit"
              aria-label="Commit reviewed import"
              className={cn(filterPanelClass, "scroll-mt-32 space-y-3")}
            >
              <h3 className="text-lg font-semibold">
                Review destination and commit
              </h3>
              <p>
                {readyCopyCount} physical copies from {summary.readyToCommit}{" "}
                ready rows for {selectedBatch.selectedPlayer.displayName}.
              </p>
              <p className="text-sm text-[var(--app-muted)]">
                Duplicate policy: {duplicateLabel}. {commitBlockedReason}
              </p>
              <input type="hidden" name="batchId" value={selectedBatch.id} />
              <input
                type="hidden"
                name="returnStatus"
                value={activeReviewFilter}
              />
              <input type="hidden" name="returnQ" value={reviewSearch} />
              {locationReview.confirmation && (
                <label className="block rounded border border-amber-700 p-3">
                  <input key={locationReview.confirmation} type="checkbox" name="fallbackConfirmation" value={locationReview.confirmation} required />{" "}
                  Use the selected fallback destination for {locationReview.missing.size} ready {locationReview.missing.size === 1 ? "row" : "rows"} with unavailable CSV locations ({listedNames}{otherNames}).
                </label>
              )}
              <StorageDestinationFields
                locations={importStorageLocations}
                defaultLocationId={locationsForSelectedOwner[0]?.id}
                incomingQuantity={readyCopyCount}
              />
              <p className="w-full text-xs text-[var(--app-muted)]">
                Capacity preview assumes all ready copies use this destination.
                Row-specific locations or sections in the file take precedence;
                check those placements in the review before committing.
              </p>
              <datalist id="import-location-sections">
                {selectedOwnerSectionSuggestions.map((section) => (
                  <option key={section} value={section} />
                ))}
              </datalist>
              <SubmitButton
                pendingLabel="Committing import…"
                disabled={!canCommitSelectedBatch}
                confirmMessage={`Commit ${readyCopyCount} physical copies from ${summary.readyToCommit} ready rows to inventory? Row-specific locations and sections take precedence over the fallback destination.`}
                className="rounded-md border border-emerald-700 bg-emerald-950/30 px-3 py-2 text-sm text-emerald-100 transition-colors hover:border-emerald-500 disabled:opacity-50"
              >
                {unresolvedCount > 0 ? "Commit Ready Cards" : "Commit Import"}
              </SubmitButton>
            </form>
          ) : null}
          {selectedBatch.importType.endsWith(":preview") ? (
            <p className="text-sm text-amber-300">
              This batch is preview only. Upload it again with an import
              behavior to commit records.
            </p>
          ) : null}
        </section>
      ) : null}

      {resolverItem && resolverParsed && selectedBatch ? (
        <ImportResolverDialog
          closeHref={`${buildImportReviewUrl(selectedBatch.id, { status: activeReviewFilter, q: reviewSearch })}#import-row-${resolverItem.id}`}
        >
          <div className="flex items-start justify-between">
            <div>
              <h2 id="import-resolver-title" className="text-xl font-bold">
                Resolve Row {resolverItem.rowNumber}
              </h2>
              <p className="text-sm text-[var(--app-muted)]">
                {resolverParsed.name} •{" "}
                {resolverParsed.setCode?.toUpperCase() || "no set"} #
                {resolverParsed.collectorNumber || "—"}
              </p>
            </div>
            <a
              className="border px-2"
              href={`${buildImportReviewUrl(selectedBatch.id, {
                status: activeReviewFilter,
                q: reviewSearch,
              })}#import-row-${resolverItem.id}`}
            >
              Close
            </a>
          </div>
          <div className="grid md:grid-cols-2 gap-3 text-sm">
            <div className="border border-[var(--app-border)] rounded p-3 space-y-1">
              <h3 className="font-semibold">Imported Row</h3>
              {importRowParseError(resolverParsed) && (
                <p role="status">
                  {importRowParseError(resolverParsed)}{" "}
                  {resolverParsed.name?.trim()
                    ? "Save a positive whole quantity before matching this row."
                    : "Supply the missing name in the CSV and upload it again."}
                </p>
              )}
              <p>Quantity: {resolverParsed.quantity}</p>
              <p>Foil: {resolverParsed.foilStatus}</p>
              <p>Condition: {resolverItem.parsedCondition}</p>
              <p>Language: {resolverParsed.language}</p>
              <p>
                Imported location: {resolverParsed.locationName || "—"}
                {resolverParsed.locationSection
                  ? ` / ${resolverParsed.locationSection}`
                  : ""}
              </p>
              <p>Notes: {resolverParsed.notes || "—"}</p>
            </div>
            <div className="border border-[var(--app-border)] rounded p-3 space-y-1">
              <h3 className="font-semibold">Current Match</h3>
              {resolverItem.cardPrinting ? (
                <>
                  <p>{resolverItem.cardPrinting.name}</p>
                  <p>
                    {resolverItem.cardPrinting.setName} (
                    {resolverItem.cardPrinting.setCode.toUpperCase()}) #
                    {resolverItem.cardPrinting.collectorNumber}
                  </p>
                  {cardImage(resolverItem.cardPrinting) ? (
                    <img
                      src={cardImage(resolverItem.cardPrinting)}
                      alt=""
                      className="h-28 rounded"
                    />
                  ) : null}
                </>
              ) : (
                <p className="text-[var(--app-muted)]">No card selected yet.</p>
              )}
            </div>
          </div>
          <details className="border border-[var(--app-border)] rounded p-3">
            <summary className="cursor-pointer font-semibold">
              View Attempts
            </summary>
            <div className="mt-2 space-y-2 text-sm">
              {resolverItem.resolutionAttempts.length ? (
                resolverItem.resolutionAttempts.map((attempt) => (
                  <div
                    key={attempt.id}
                    className="border border-[var(--app-border)] rounded p-2"
                  >
                    <div>
                      {attempt.mode} • {attempt.resolutionMethod} •{" "}
                      {attempt.confidence}
                    </div>
                    <div className="text-[var(--app-muted)]">
                      {attempt.previousStatus} → {attempt.newStatus} • Query:{" "}
                      {attempt.queryUsed || "—"}
                    </div>
                    <div>{attempt.message || "—"}</div>
                  </div>
                ))
              ) : (
                <p className="text-[var(--app-muted)]">
                  No retry attempts have been recorded for this row yet.
                </p>
              )}
            </div>
          </details>
          <form
            action={updateImportRow}
            className="border border-[var(--app-border)] rounded p-3 grid md:grid-cols-5 gap-2"
          >
            <input type="hidden" name="itemId" value={resolverItem.id} />
            <input
              type="hidden"
              name="returnStatus"
              value={activeReviewFilter}
            />
            <input type="hidden" name="returnQ" value={reviewSearch} />
            <label className="text-sm">
              Quantity
              <input
                name="quantity"
                type="number"
                min={1}
                defaultValue={resolverParsed.quantity}
                className="w-full border p-2 bg-[var(--app-surface-2)]"
              />
            </label>
            <label className="text-sm">
              Foil
              <select
                name="foilStatus"
                defaultValue={resolverParsed.foilStatus}
                className="w-full border p-2 bg-[var(--app-surface-2)]"
              >
                <option value="NONFOIL">nonfoil</option>
                <option value="FOIL">foil</option>
                <option value="ETCHED">etched</option>
              </select>
            </label>
            <label className="text-sm">
              Condition
              <input
                name="condition"
                defaultValue={
                  resolverItem.parsedCondition || resolverParsed.condition
                }
                className="w-full border p-2 bg-[var(--app-surface-2)]"
              />
            </label>
            <label className="text-sm">
              Language
              <input
                name="language"
                defaultValue={resolverParsed.language}
                className="w-full border p-2 bg-[var(--app-surface-2)]"
              />
            </label>
            <label className="text-sm md:col-span-5">
              Notes / row warning
              <input
                name="rowNote"
                defaultValue={resolverParsed.warning || ""}
                className="w-full border p-2 bg-[var(--app-surface-2)]"
              />
            </label>
            <label className="text-sm md:col-span-5">
              Card notes
              <input
                name="notes"
                defaultValue={resolverParsed.notes || ""}
                className="w-full border p-2 bg-[var(--app-surface-2)]"
              />
            </label>
            <SubmitButton
              pendingLabel="Saving row…"
              className="border px-3 py-2 md:col-span-5"
            >
              Save Row Edits
            </SubmitButton>
          </form>
          <form
            method="get"
            className="border border-[var(--app-border)] rounded p-3 flex gap-2"
          >
            <input type="hidden" name="batchId" value={selectedBatch.id} />
            <input type="hidden" name="resolveItemId" value={resolverItem.id} />
            <input type="hidden" name="status" value={activeReviewFilter} />
            <input type="hidden" name="q" value={reviewSearch} />
            <CatalogCardNameInput
              key={JSON.stringify([resolverItem.id, resolverQuery])}
              aria-label="Search for a replacement printing"
              name="resolverQ"
              defaultValue={resolverQuery}
              className="min-w-0 flex-1 border p-2 bg-[var(--app-surface-2)]"
              placeholder="Card name or Scryfall query, e.g. command tower set:c20"
            />
            <BrowseSubmitButton className="border px-3" pendingLabel="Searching history...">Search</BrowseSubmitButton>
          </form>
          <div className="space-y-2">
            <h3 className="font-semibold">Card Printing Results</h3>
            {resolverSearch.message ? (
              <p className="text-sm text-[var(--app-muted)]" role="status">
                {resolverSearch.message}
              </p>
            ) : null}
            {resolverResults.slice(0, 20).map((card) => (
              <form
                key={card.id}
                action={resolveImportRow}
                className="border border-[var(--app-border)] rounded p-2 flex gap-3 items-center"
              >
                <input type="hidden" name="itemId" value={resolverItem.id} />
                <input
                  type="hidden"
                  name="returnStatus"
                  value={activeReviewFilter}
                />
                <input type="hidden" name="returnQ" value={reviewSearch} />
                <input type="hidden" name="scryfallId" value={card.id ?? ""} />
                {cardImage({
                  imageUris:
                    card.image_uris ?? card.card_faces?.[0]?.image_uris ?? {},
                  imageUri:
                    card.image_uris?.normal ??
                    card.card_faces?.[0]?.image_uris?.normal,
                }) ? (
                  <img
                    src={cardImage({
                      imageUris:
                        card.image_uris ??
                        card.card_faces?.[0]?.image_uris ??
                        {},
                      imageUri:
                        card.image_uris?.normal ??
                        card.card_faces?.[0]?.image_uris?.normal,
                    })}
                    alt=""
                    className="h-20 rounded"
                  />
                ) : (
                  <div className="h-20 w-14 border border-[var(--app-border)] rounded" />
                )}
                <div className="flex-1 text-sm">
                  <div className="font-semibold">{card.name}</div>
                  <div>
                    {card.set_name} ({card.set.toUpperCase()}) #
                    {card.collector_number} • {card.rarity}
                  </div>
                  <div className="text-[var(--app-muted)]">
                    {card.type_line}
                  </div>
                </div>
                <SubmitButton
                  pendingLabel="Resolving…"
                  className="border px-3 py-2"
                >
                  Select
                </SubmitButton>
              </form>
            ))}
            {resolverResults.length === 0 ? (
              <p className="text-sm text-[var(--app-muted)]">
                No results yet. Try card name, <code>set:cmr cn:57</code>, or
                exact name plus set.
              </p>
            ) : null}
          </div>
        </ImportResolverDialog>
      ) : null}
    </main>
  );
}
