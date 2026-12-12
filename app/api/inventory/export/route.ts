import { browserWriteError } from "@/lib/browser-request";
import Papa from "papaparse";
import { NextRequest } from "next/server";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { mkdir, open, rename, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { Readable } from "node:stream";
import { InventoryLocationKind, Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { canExportInventory, getAccessScope, requireLogin } from "@/lib/auth";
import {
  buildInventoryWhereFromFilters,
  inventoryCardMatchesPostFilters,
  parseInventoryFilters,
} from "@/lib/inventory-filters";
import { constrainInventoryWhereToScryfallQuery, localScryfallQueryError } from "@/lib/inventory-scryfall-query";

function encodeCsvRows(rows: unknown[][]) {
  return Papa.unparse(rows, {
    newline: "\n",
    escapeFormulae: /^(?:[\t\r\n]|\s*[=+@-])/,
  }) + "\n";
}

function jsonList(value: unknown) {
  if (Array.isArray(value)) return value.join("");
  if (value && typeof value === "object") return JSON.stringify(value);
  return value ? String(value) : "";
}

function priceValue(prices: unknown, key: string) {
  return prices && typeof prices === "object"
    ? String((prices as Record<string, unknown>)[key] ?? "")
    : "";
}

function moxfieldFoilValue(foilStatus: string) {
  if (foilStatus === "ETCHED") return "etched";
  if (foilStatus === "FOIL") return "foil";
  return "";
}

function todayStamp() {
  return new Date().toISOString().slice(0, 10);
}

function safeFilenamePart(value: string) {
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/(^-|-$)/g, "") || "inventory"
  );
}

const MAX_SELECTED_EXPORT_ITEMS = 5_000;

function parseSelectedItemIds(params: URLSearchParams) {
  if (params.get("scope") !== "selection") return null;
  if (params.get("selectionMode") === "all") return null;

  try {
    const parsed = JSON.parse(params.get("itemIds") || "[]");
    if (!Array.isArray(parsed)) return null;
    const ids = Array.from(
      new Set(
        parsed.filter(
          (value): value is string =>
            typeof value === "string" &&
            value.length > 0 &&
            value.length <= 100,
        ),
      ),
    );
    return ids.length <= MAX_SELECTED_EXPORT_ITEMS ? ids : null;
  } catch {
    return null;
  }
}

function exportHeaders(format: "full" | "moxfield") {
  return format === "moxfield" ? [
      "Count",
      "Name",
      "Edition",
      "Condition",
      "Language",
      "Foil",
      "Collector Number",
      "Tag",
    ] : [
      "Quantity",
      "Name",
      "Set Code",
      "Set Name",
      "Collector Number",
      "Rarity",
      "Mana Cost",
      "Type Line",
      "Oracle Text",
      "Colors",
      "Color Identity",
      "Foil Status",
      "Condition",
      "Language",
      "Owner",
      "Location",
      "Section",
      "Source",
      "Scryfall ID",
      "Application Identity",
      "Application Identity Kind",
      "Source Faces JSON",
      "Oracle ID",
      "USD Price",
      "USD Foil Price",
      "Notes",
    ];
}

function exportColumns(full: boolean, filters: ReturnType<typeof parseInventoryFilters>) {
  return {
    id: true, quantity: true, condition: true, language: true, foilStatus: true, sourceType: true, locationSection: true, notes: full,
    currentOwner: { select: { displayName: true } }, location: { select: { name: true } },
    card: { select: {
      name: true, setCode: true, collectorNumber: true, setName: full, rarity: full, manaCost: full,
      typeLine: full, oracleText: full, scryfallId: full, oracleId: full, applicationIdentityKey: full, applicationIdentityKind: full,
      colors: full || filters.colors.length > 0, cardFaces: full || filters.colors.length > 0,
      colorIdentity: full || filters.colorIdentity.length > 0, keywords: Boolean(filters.keyword),
      prices: full || filters.priceMin !== undefined || filters.priceMax !== undefined,
    } },
  } as const satisfies Prisma.InventoryItemSelect;
}

type ExportLot = Prisma.InventoryItemGetPayload<{ select: ReturnType<typeof exportColumns> }>;

function exportFields(item: ExportLot, format: "full" | "moxfield") {
  return format === "moxfield" ? [
    item.quantity,
    item.card.name,
    item.card.setCode.toUpperCase(),
    item.condition || "NM",
    item.language || "EN",
    moxfieldFoilValue(item.foilStatus),
    item.card.collectorNumber,
    [
      "MTGInventory",
      `Owner:${item.currentOwner.displayName}`,
      `Source:${item.sourceType}`,
      `Location:${item.location?.name ?? "Unassigned"}`,
      ...(item.locationSection ? [`Section:${item.locationSection}`] : []),
    ].join(", "),
  ] : [
    item.quantity,
    item.card.name,
    item.card.setCode.toUpperCase(),
    item.card.setName || "",
    item.card.collectorNumber,
    item.card.rarity,
    item.card.manaCost || "",
    item.card.typeLine,
    item.card.oracleText || "",
    jsonList(item.card.colors),
    jsonList(item.card.colorIdentity),
    item.foilStatus,
    item.condition || "NM",
    item.language || "EN",
    item.currentOwner.displayName,
    item.location?.name ?? "Unassigned",
    item.locationSection ?? "",
    item.sourceType,
    item.card.scryfallId,
    item.card.applicationIdentityKey ?? "",
    item.card.applicationIdentityKind ?? "",
    item.card.applicationIdentityKey ? JSON.stringify(item.card.cardFaces) : "",
    item.card.oracleId || "",
    priceValue(item.card.prices, "usd"),
    priceValue(item.card.prices, "usd_foil"),
    item.notes || "",
  ];
}

async function exportInventory(params: URLSearchParams, signal: AbortSignal) {
  const user = await requireLogin();
  const accessScope = await getAccessScope(user);
  const adminModeActive = accessScope?.mode === "admin";
  const signedInPlayerId = user.playerId;

  if (!signedInPlayerId && !adminModeActive) {
    return new Response(
      "Your login is not linked to an inventory owner, so there is no inventory to export.",
      { status: 403 },
    );
  }

  const format = params.get("format") === "moxfield" ? "moxfield" : "full";
  const scope = params.get("scope") || "my";
  const selectionMode =
    params.get("selectionMode") === "all" ? "all" : "selected";
  const selectedItemIds = parseSelectedItemIds(params);
  if (
    scope === "selection" &&
    selectionMode === "selected" &&
    (!selectedItemIds || selectedItemIds.length === 0)
  ) {
    return new Response("Choose at least one inventory entry to export.", {
      status: 400,
    });
  }
  const ownerId = params.get("ownerId") || "";
  let effectiveOwnerId = ownerId || signedInPlayerId || "";
  let selectedLocation: {
    id: string;
    name: string;
    ownerPlayerId: string;
  } | null = null;

  if (scope === "location") {
    const locationId = params.get("locationId") || "";
    if (!locationId) {
      return new Response("Choose a location to export.", { status: 400 });
    }
    const location = await prisma.inventoryLocation.findUnique({
      where: { id: locationId },
      select: {
        id: true,
        name: true,
        ownerPlayerId: true,
        active: true,
        kind: true,
        systemManaged: true,
      },
    });
    if (
      !location ||
      !location.active ||
      location.kind !== InventoryLocationKind.NORMAL ||
      location.systemManaged
    ) {
      return new Response(
        "Choose an active, normal inventory location. Export deck contents from the deck.",
        { status: 400 },
      );
    }
    if (ownerId && ownerId !== location.ownerPlayerId) {
      return new Response(
        "The selected location does not belong to that owner.",
        {
          status: 400,
        },
      );
    }
    selectedLocation = location;
    effectiveOwnerId = location.ownerPlayerId;
  }

  if (!canExportInventory(user, effectiveOwnerId, adminModeActive)) {
    return new Response("Not authorized to export that inventory.", {
      status: 403,
    });
  }

  const filters = parseInventoryFilters(params);
  const where: any = buildInventoryWhereFromFilters(filters, {
    adminModeActive,
    playerId: signedInPlayerId,
  });
  if (selectedLocation) {
    where.currentOwnerId = selectedLocation.ownerPlayerId;
    where.locationId = selectedLocation.id;
  } else if (!adminModeActive) {
    where.currentOwnerId = signedInPlayerId;
  } else if (scope === "my" && signedInPlayerId) {
    where.currentOwnerId = signedInPlayerId;
  } else if ((scope === "owner" || scope === "filtered") && ownerId) {
    where.currentOwnerId = ownerId;
  } else if (scope === "all") {
    delete where.currentOwnerId;
  }
  if (scope === "selection" && selectionMode === "selected") {
    where.id = { in: selectedItemIds };
  }

  const queryError = localScryfallQueryError(filters.scryfallQuery);
  if (queryError) return Response.json({ error: queryError }, { status: 400 });

  const selectedOwner = effectiveOwnerId
    ? await prisma.player.findUnique({ where: { id: effectiveOwnerId }, select: { displayName: true } })
    : null;
  let filenameBase = selectedLocation
    ? `mtg-inventory-${safeFilenamePart(selectedLocation.name)}`
    : scope === "selection"
      ? `mtg-inventory-${selectionMode === "all" ? "filtered" : "selected"}`
      : "mtg-inventory-full";

  const select = exportColumns(format === "full", filters);
  if (format === "moxfield") {
    filenameBase =
      scope === "selection"
        ? `moxfield-inventory-${selectionMode === "all" ? "filtered" : "selected"}`
        : `moxfield-inventory-${safeFilenamePart(selectedLocation?.name || selectedOwner?.displayName || user.player?.displayName || (adminModeActive && scope === "all" ? "all" : "my"))}`;
  }
  const downloadFilename = `${filenameBase}-${todayStamp()}.csv`;
  const archive = process.env.EXPORTS_DATA_PATH;
  const directory = archive || tmpdir();
  if (archive) await mkdir(directory, { recursive: true });
  const temporary = path.join(directory, `.inventory-export-${randomUUID()}.partial`);
  const file = await open(temporary, "wx+", 0o600);
  let published = false;
  try {
    await file.writeFile(encodeCsvRows([exportHeaders(format)]));
    await prisma.$transaction(async tx => {
      // Sort the scoped IDs once. Every FETCH and relation read shares one snapshot.
      const scopeConditions = [Prisma.sql`i.quantity > 0`];
      if (typeof where.currentOwnerId === "string") scopeConditions.push(Prisma.sql`i."currentOwnerId" = ${where.currentOwnerId}`);
      if (selectedLocation) scopeConditions.push(Prisma.sql`i."locationId" = ${selectedLocation.id}`);
      if (selectedItemIds?.length) scopeConditions.push(Prisma.sql`i.id IN (${Prisma.join(selectedItemIds)})`);
      await tx.$executeRaw`DECLARE inventory_export NO SCROLL CURSOR FOR
        SELECT i.id FROM "InventoryItem" i JOIN "Player" owner ON owner.id=i."currentOwnerId"
        JOIN "Card" card ON card.id=i."cardId" WHERE ${Prisma.join(scopeConditions, " AND ")}
        ORDER BY owner."displayName", card.name, i.id`;
      for (;;) {
        signal.throwIfAborted();
        const ids = await tx.$queryRaw<{ id: string }[]>`FETCH FORWARD 256 FROM inventory_export`;
        if (!ids.length) break;
        const bounded = { AND: [where, { id: { in: ids.map(row => row.id) } }] };
        const constraint = await constrainInventoryWhereToScryfallQuery(tx, bounded, filters.scryfallQuery);
        const items = await tx.inventoryItem.findMany({
          where: constraint.where,
          select,
        });
        const byId = new Map(items.map(item => [item.id, item]));
        const rows: unknown[][] = [];
        for (const { id } of ids) {
          const item = byId.get(id);
          if (!item || !inventoryCardMatchesPostFilters(item.card, filters, item.foilStatus)) continue;
          rows.push(exportFields(item, format));
        }
        if (rows.length) await file.writeFile(encodeCsvRows(rows));
      }
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 300_000 });
    signal.throwIfAborted();
    if (archive) {
      await rename(temporary, path.join(directory, downloadFilename));
      published = true;
    }
    // Each download retains its own descriptor when a concurrent export replaces the daily file.
    const size = (await file.stat()).size;
    const stream = file.createReadStream({ start: 0 });
    if (!published) stream.once("close", () => { void unlink(temporary).catch(error => console.error("Inventory export cleanup failed", error)); });
    const body = Readable.toWeb(stream, {
      strategy: { highWaterMark: 65536, size: chunk => chunk.byteLength },
    }) as ReadableStream<Uint8Array>;
    return new Response(body, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${downloadFilename}"`,
        "Content-Length": String(size),
        "Cache-Control": "private, no-store",
      },
    });
  } catch (error) {
    await file.close();
    if (!published) await unlink(temporary);
    throw error;
  }
}

export async function GET(request: NextRequest) {
  return exportInventory(request.nextUrl.searchParams, request.signal);
}

export async function POST(request: NextRequest) {
  const requestError = browserWriteError(request);
  if (requestError) return requestError;
  const formData = await request.formData();
  const params = new URLSearchParams(String(formData.get("filterQuery") || ""));
  params.set("scope", "selection");
  params.set(
    "selectionMode",
    formData.get("selectionMode") === "all" ? "all" : "selected",
  );
  params.set("itemIds", String(formData.get("itemIds") || "[]"));
  params.set(
    "format",
    formData.get("format") === "moxfield" ? "moxfield" : "full",
  );
  return exportInventory(params, request.signal);
}
