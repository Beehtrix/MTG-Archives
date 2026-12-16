import type { CardRequestStatus, Prisma, PrismaClient } from "@prisma/client";
import { createNotification } from "./notifications";
import { notificationCategoryEnabled } from "./notification-preferences";
import { readPublicRequestAvailability, type CreatedCardRequest } from "./card-requests";

// The owner's side of guest card requests: the inbox, status changes and the
// notification that announces a new request.

export const CARD_REQUEST_NOTIFICATION_CATEGORY = "card_requests";
export const CARD_REQUESTS_PATH = "/card-requests";

export const CARD_REQUEST_TABS = [
  { key: "new", status: "NEW", label: "New" },
  { key: "in-progress", status: "IN_PROGRESS", label: "In progress" },
  { key: "done", status: "DONE", label: "Done" },
  { key: "declined", status: "DECLINED", label: "Declined" },
] as const satisfies ReadonlyArray<{ key: string; status: CardRequestStatus; label: string }>;

export type CardRequestTab = (typeof CARD_REQUEST_TABS)[number];

export function cardRequestTab(value: string | undefined): CardRequestTab {
  return CARD_REQUEST_TABS.find((tab) => tab.key === value) ?? CARD_REQUEST_TABS[0];
}

export function cardRequestStatusLabel(status: CardRequestStatus) {
  return CARD_REQUEST_TABS.find((tab) => tab.status === status)!.label;
}

export function cardRequestHref(id: string) {
  return `${CARD_REQUESTS_PATH}/${encodeURIComponent(id)}`;
}

export async function notifyCardRequestReceived(tx: Prisma.TransactionClient, request: CreatedCardRequest) {
  if (!(await notificationCategoryEnabled(request.ownerUserId, CARD_REQUEST_NOTIFICATION_CATEGORY, tx))) return null;
  return createNotification(
    {
      recipientUserId: request.ownerUserId,
      type: "card_request_received",
      category: CARD_REQUEST_NOTIFICATION_CATEGORY,
      title: `Card request from ${request.guestName}`,
      message: `${request.cardCount} ${request.cardCount === 1 ? "card" : "cards"} · reference ${request.reference}`,
      href: cardRequestHref(request.id),
      sourceType: "card_request",
      sourceId: request.id,
    },
    tx,
  );
}

type InboxStore = Pick<PrismaClient, "cardRequest">;

export async function cardRequestCounts(db: InboxStore, ownerUserId: string) {
  const rows = await db.cardRequest.groupBy({
    by: ["status"],
    where: { ownerUserId },
    _count: { _all: true },
  });
  const counts = Object.fromEntries(CARD_REQUEST_TABS.map((tab) => [tab.status, 0])) as Record<CardRequestStatus, number>;
  for (const row of rows) counts[row.status] = row._count._all;
  return counts;
}

export async function listCardRequests(
  db: InboxStore,
  ownerUserId: string,
  status: CardRequestStatus,
  skip: number,
  take: number,
) {
  return db.cardRequest.findMany({
    where: { ownerUserId, status },
    // New work is handled oldest first; finished requests show the latest first.
    orderBy: status === "NEW" || status === "IN_PROGRESS" ? [{ createdAt: "asc" }, { id: "asc" }] : [{ updatedAt: "desc" }, { id: "asc" }],
    skip,
    take,
    select: {
      id: true, reference: true, guestName: true, note: true, status: true,
      lineCount: true, cardCount: true, createdAt: true, closedAt: true,
      lines: { orderBy: { position: "asc" }, take: 3, select: { cardName: true, quantity: true } },
    },
  });
}

export async function getOwnedCardRequest(db: InboxStore, ownerUserId: string, id: string) {
  return db.cardRequest.findFirst({
    where: { id, ownerUserId },
    include: { lines: { orderBy: { position: "asc" } } },
  });
}

const allowedMoves: Record<CardRequestStatus, CardRequestStatus[]> = {
  NEW: ["IN_PROGRESS", "DONE", "DECLINED"],
  IN_PROGRESS: ["NEW", "DONE", "DECLINED"],
  DONE: ["IN_PROGRESS"],
  DECLINED: ["NEW"],
};

export async function getCardRequestDetail(
  db: Pick<PrismaClient, "cardRequest" | "card" | "inventoryItem">,
  owner: { id: string; playerId: string | null },
  requestId: string,
) {
  const request = await getOwnedCardRequest(db, owner.id, requestId);
  if (!request) return null;
  const lines = request.lines.flatMap(line => line.cardId
    ? [{ cardId: line.cardId, finish: line.finish, anyPrinting: line.anyPrinting, quantity: line.quantity }] : []);
  const { evaluated } = owner.playerId ? await readPublicRequestAvailability(db, owner.playerId, lines) : { evaluated: [] };
  const key = (line: { cardId: string | null; anyPrinting: boolean; finish: string | null }) =>
    JSON.stringify([line.cardId, line.anyPrinting, line.finish]);
  const available = new Map(evaluated.map(entry => [key(entry.line), entry.available]));
  return {
    id: request.id, reference: request.reference, guestName: request.guestName, note: request.note,
    status: request.status, createdAt: request.createdAt, closedAt: request.closedAt,
    cardCount: request.cardCount, lineCount: request.lineCount,
    lines: request.lines.map(line => ({
      id: line.id, cardId: line.cardId, cardName: line.cardName, setCode: line.setCode,
      collectorNumber: line.collectorNumber, finish: line.finish, anyPrinting: line.anyPrinting,
      quantity: line.quantity, availableAtSubmit: line.availableAtSubmit, availableNow: available.get(key(line)) ?? 0,
    })),
  };
}

export const CARD_REQUEST_STATUS_ERRORS = {
  missing: "That request no longer exists.",
  blocked: "That change isn't available from this request's current status.",
  conflict: "This request changed in another window. Its current status is shown below.",
} as const;

export function canMoveCardRequest(from: CardRequestStatus, to: CardRequestStatus) {
  return allowedMoves[from].includes(to);
}

/**
 * Change a request's status for its owner only. Closing records when, so the
 * guest's details can be erased later; reopening clears it.
 */
export async function setCardRequestStatus(
  db: InboxStore,
  ownerUserId: string,
  id: string,
  to: CardRequestStatus,
  now = new Date(),
  expectedStatus?: CardRequestStatus,
) {
  const current = await db.cardRequest.findFirst({ where: { id, ownerUserId }, select: { status: true } });
  if (!current) return { ok: false as const, code: "missing" as const };
  if (current.status === to) return { ok: true as const, status: to };
  if (expectedStatus && current.status !== expectedStatus) return { ok: false as const, code: "conflict" as const };
  if (!canMoveCardRequest(current.status, to))
    return { ok: false as const, code: "blocked" as const };
  const closing = to === "DONE" || to === "DECLINED";
  // Compare-and-set so two tabs can't both apply a move from the same state.
  const updated = await db.cardRequest.updateMany({
    where: { id, ownerUserId, status: current.status },
    data: { status: to, closedAt: closing ? now : null },
  });
  if (!updated.count) return { ok: false as const, code: "conflict" as const };
  return { ok: true as const, status: to };
}

type ListLine = { quantity: number; cardName: string; setCode: string; collectorNumber: string; anyPrinting: boolean; finish: string | null };

/** One line per card in deck-list form; Card Hunt reads set, number and foil markers. */
export function cardRequestListText(lines: ListLine[]) {
  return lines
    .map((line) => {
      if (line.anyPrinting) return `${line.quantity} ${line.cardName}`;
      const marker = line.finish === "FOIL" ? " *F*" : line.finish === "ETCHED" ? " *E*" : "";
      return `${line.quantity} ${line.cardName} (${line.setCode.toUpperCase()}) ${line.collectorNumber}${marker}`;
    })
    .join("\n");
}
