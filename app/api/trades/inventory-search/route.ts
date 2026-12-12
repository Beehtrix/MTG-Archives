import { cardNameContains } from "@/lib/card-name-search";
import { ordinaryTradeStock } from "@/lib/trade-inventory";
import { NextResponse } from "next/server";
import { InventoryLocationKind, TradeStatus } from "@prisma/client";
import { getAccessScope, requireLogin } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { buildReservedInventoryQuantities } from "@/lib/trade-lines";
import { selectTradeCardPrice } from "@/lib/trade-value";

const activeTradeStatuses: TradeStatus[] = [
  TradeStatus.PROPOSED,
  TradeStatus.ACCEPTED_PENDING_EXCHANGE,
  TradeStatus.PARTIALLY_COMMITTED,
];

function cardImage(card: { imageUri?: string | null; imageUris?: unknown }) {
  const imageUris = card.imageUris as
    { small?: string | null; normal?: string | null } | null | undefined;
  return imageUris?.small ?? imageUris?.normal ?? card.imageUri ?? "";
}

export async function GET(request: Request) {
  const actor = await requireLogin();
  const scope = await getAccessScope(actor);
  const isAdmin = scope?.mode === "admin";
  const url = new URL(request.url);
  const ownerId = url.searchParams.get("ownerId") || "";
  const query = (url.searchParams.get("q") || "").trim();
  const counterTradeId = url.searchParams.get("counterTradeId") || undefined;

  if (!ownerId) {
    return NextResponse.json({ items: [] });
  }
  if (!isAdmin && !actor.playerId) {
    return NextResponse.json(
      { error: "Missing player account." },
      { status: 403 },
    );
  }
  const owner = await prisma.player.findFirst({
    where: { id: ownerId, active: true },
    select: { id: true },
  });
  if (!owner) {
    return NextResponse.json(
      { error: "Trade owner not found." },
      { status: 404 },
    );
  }
  if (counterTradeId) {
    const parent = await prisma.trade.findUnique({ where: { id: counterTradeId }, select: {
      proposerPlayerId: true, receiverPlayerId: true, status: true,
    } });
    if (!parent || parent.status !== "PROPOSED" || parent.receiverPlayerId !== actor.playerId ||
        (ownerId !== parent.proposerPlayerId && ownerId !== parent.receiverPlayerId)) {
      return NextResponse.json({ error: "This counter proposal is unavailable. Refresh the trade." }, { status: 404 });
    }
  }
  if (query.length < 2) {
    return NextResponse.json({ items: [] });
  }

  const rows = await prisma.inventoryItem.findMany({
    where: {
      ...ordinaryTradeStock,
      currentOwnerId: ownerId,
      quantity: { gt: 0 },
      OR: [
        { locationId: null },
        { location: { kind: InventoryLocationKind.NORMAL } },
      ],
      card: {
        OR: [
          cardNameContains(query),
          { setCode: { contains: query.toLowerCase() } },
          { setName: { contains: query, mode: "insensitive" } },
          { collectorNumber: { contains: query, mode: "insensitive" } },
        ],
      },
    },
    include: { card: true, location: true },
    orderBy: [{ card: { name: "asc" } }, { card: { setCode: "asc" } }],
    take: 24,
  });

  const itemIds = rows.map((row) => row.id);
  const [activeLineReservations, activeLegacyReservations] = itemIds.length
    ? await Promise.all([
        prisma.tradeLine.findMany({
          where: {
            inventoryItemId: { in: itemIds },
            trade: { status: { in: activeTradeStatuses }, ...(counterTradeId ? { id: { not: counterTradeId } } : {}) },
          },
          select: { inventoryItemId: true, quantity: true },
        }),
        prisma.trade.findMany({
          where: {
            status: { in: activeTradeStatuses },
            ...(counterTradeId ? { id: { not: counterTradeId } } : {}),
            lines: { none: {} },
            OR: [
              { offeredInventoryItemId: { in: itemIds } },
              { requestedInventoryItemId: { in: itemIds } },
            ],
          },
          select: {
            offeredInventoryItemId: true,
            requestedInventoryItemId: true,
          },
        }),
      ])
    : [[], []];
  const reservedCount = buildReservedInventoryQuantities(
    activeLineReservations,
    activeLegacyReservations,
  );

  return NextResponse.json({
    items: rows.map((item) => {
      const price = selectTradeCardPrice(
        item.card.prices,
        item.foilStatus,
        actor.preferredPriceProvider,
      );
      return {
        id: item.id,
        cardName: item.card.name,
        setCode: item.card.setCode,
        collectorNumber: item.card.collectorNumber,
        condition: item.condition,
        foilStatus: item.foilStatus,
        quantity: item.quantity,
        available: Math.max(
          0,
          item.quantity - (reservedCount.get(item.id) || 0),
        ),
        imageUri: cardImage(item.card),
        typeLine: item.card.typeLine,
        colorIdentity: item.card.colorIdentity,
        priceLabel: price.label,
        priceAmount: price.amount,
        priceProvider: price.provider,
        locationName: item.location?.name ?? "Unassigned",
      };
    }),
  });
}
