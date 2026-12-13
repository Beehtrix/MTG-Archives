import { createHmac, randomBytes, randomInt } from "node:crypto";
import { Prisma, type FoilStatus, type PrismaClient } from "@prisma/client";
import { z } from "zod";
import { buildPublicInventoryWhere } from "./public-collection";

// Guests send a list of wanted cards to the owner of a personalized public
// Inventory link. Requests place no hold on stock: the owner decides what to
// pull when opening the request as a Card Hunt.

export const CARD_REQUEST_LIMITS = {
  maxLines: 200,
  maxQuantity: 999,
  maxNameLength: 80,
  maxNoteLength: 1000,
  maxBodyBytes: 64 * 1024,
  perClientPerHour: 10,
  perOwnerPerHour: 30,
  maxOpenNewPerOwner: 50,
  minFillMs: 2000,
  retainClosedDays: 90,
} as const;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const finishes = ["NONFOIL", "FOIL", "ETCHED"] as const;

// Control characters other than tab and newline never belong in a name or note.
function plainText(value: string, allowNewlines: boolean) {
  const cleaned = value.replace(
    allowNewlines ? /[\u0000-\u0008\u000B-\u001F\u007F]/g : /[\u0000-\u001F\u007F]/g,
    allowNewlines ? "" : " ",
  );
  return allowNewlines ? cleaned.replace(/\r\n?/g, "\n") : cleaned.replace(/\s+/g, " ");
}

const lineInput = z
  .object({
    cardId: z.string().trim().min(1).max(100),
    finish: z.enum(finishes).nullable().default(null),
    anyPrinting: z.boolean().default(false),
    quantity: z
      .number()
      .int("Quantities must be whole numbers.")
      .min(1, "Each card needs a quantity of at least 1.")
      .max(CARD_REQUEST_LIMITS.maxQuantity),
  })
  .strict();

export const cardRequestInput = z
  .object({
    name: z
      .string()
      .transform((value) => plainText(value, false).trim())
      .pipe(
        z
          .string()
          .min(1, "Enter your name so the store knows whose list this is.")
          .max(CARD_REQUEST_LIMITS.maxNameLength, `Use at most ${CARD_REQUEST_LIMITS.maxNameLength} characters for your name.`),
      ),
    note: z
      .string()
      .optional()
      .transform((value) => plainText(value ?? "", true).trim())
      .pipe(z.string().max(CARD_REQUEST_LIMITS.maxNoteLength, `Use at most ${CARD_REQUEST_LIMITS.maxNoteLength} characters for the note.`)),
    lines: z
      .array(lineInput)
      .min(1, "Add at least one card to your request.")
      .max(CARD_REQUEST_LIMITS.maxLines, `A request can hold at most ${CARD_REQUEST_LIMITS.maxLines} different cards.`),
    // Hidden from people; automated form fillers tend to complete it.
    website: z.string().max(500).optional(),
    // When the guest opened the send form, in milliseconds since the epoch.
    startedAt: z.number().int().nonnegative(),
  })
  .strict();

export type CardRequestInput = z.input<typeof cardRequestInput>;
export type CardRequestLineInput = z.output<typeof lineInput>;

export type CardRequestLineIssue = {
  position: number;
  cardId: string;
  requested: number;
  available: number;
  reason: "not_listed" | "not_enough";
};

export type CardRequestOutcome =
  | { ok: true; reference: string; lineCount: number; cardCount: number }
  | {
      ok: false;
      status: 400 | 403 | 404 | 409 | 429;
      code:
        | "invalid"
        | "not_found"
        | "not_accepting"
        | "unavailable"
        | "rate_limited"
        | "owner_busy";
      error: string;
      issues?: CardRequestLineIssue[];
    };

function lineKey(line: Pick<CardRequestLineInput, "cardId" | "finish" | "anyPrinting">) {
  return `${line.anyPrinting ? "any" : "exact"}:${line.cardId}:${line.anyPrinting ? "" : line.finish ?? "ANY"}`;
}

// Adding the same card twice should read as one line with the combined quantity.
export function mergeCardRequestLines(lines: CardRequestLineInput[]) {
  const merged = new Map<string, CardRequestLineInput>();
  for (const line of lines) {
    const normalized = line.anyPrinting ? { ...line, finish: null } : line;
    const key = lineKey(normalized);
    const existing = merged.get(key);
    if (existing)
      existing.quantity = Math.min(existing.quantity + normalized.quantity, CARD_REQUEST_LIMITS.maxQuantity);
    else merged.set(key, { ...normalized });
  }
  return [...merged.values()];
}

/**
 * The client address as seen by the outermost trusted proxy. Each trusted
 * proxy appends the address it received the request from, so the entry
 * `hops` places from the right is the first one a client cannot forge.
 * Without a trusted proxy (hops 0) Next.js only fills the header from the
 * socket when the client sent none, so the value is advisory.
 */
export function cardRequestClientAddress(
  headers: Headers,
  hops = Number.parseInt(process.env.PUBLIC_TRUSTED_PROXY_HOPS ?? "1", 10),
) {
  const chain = (headers.get("x-forwarded-for") ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (!chain.length) return null;
  const index = chain.length - Math.max(1, Number.isFinite(hops) ? hops : 1);
  return chain[Math.max(0, index)] ?? null;
}

// A per-process salt keeps stored keys from being reversed into addresses by
// trying every IPv4 address. A restart starts fresh windows.
const throttleSalt = randomBytes(32);

export function throttleKey(scope: string, subject: string, windowStart: number) {
  const digest = createHmac("sha256", throttleSalt).update(`${scope}\u0000${subject}`).digest("base64url");
  return `${scope}:${digest.slice(0, 32)}:${windowStart}`;
}

type ThrottleStore = Pick<PrismaClient, "$queryRaw">;

/** Count one attempt in the current hour; true while still within the limit. */
export async function consumeHourlyAllowance(
  db: ThrottleStore,
  scope: string,
  subject: string,
  limit: number,
  now: number,
) {
  const windowStart = Math.floor(now / HOUR_MS) * HOUR_MS;
  const key = throttleKey(scope, subject, windowStart);
  const expiresAt = new Date(windowStart + 2 * HOUR_MS);
  const rows = await db.$queryRaw<Array<{ count: number }>>`
    INSERT INTO "PublicSubmissionThrottle" ("key", "count", "expiresAt")
    VALUES (${key}, 1, ${expiresAt})
    ON CONFLICT ("key") DO UPDATE SET "count" = "PublicSubmissionThrottle"."count" + 1
    RETURNING "count"`;
  return Number(rows[0]?.count ?? limit + 1) <= limit;
}

const referenceAlphabet = "ABCDEFGHJKMNPQRSTVWXYZ23456789";

/** A short code the guest can quote to the store, such as K7P4-QX2M. */
export function newCardRequestReference() {
  let code = "";
  for (let index = 0; index < 8; index += 1)
    code += referenceAlphabet[randomInt(referenceAlphabet.length)];
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

type RequestCard = {
  id: string;
  name: string;
  oracleId: string | null;
  setCode: string;
  collectorNumber: string;
};

type StockRow = {
  cardId: string;
  foilStatus: FoilStatus;
  quantity: number;
  card: { name: string; oracleId: string | null };
};

function samePrintingGroup(card: RequestCard, stock: StockRow["card"]) {
  return card.oracleId ? stock.oracleId === card.oracleId : stock.name === card.name;
}

/** How many public copies the owner lists for each requested line. */
export function evaluateCardRequestLines(
  lines: CardRequestLineInput[],
  cards: RequestCard[],
  stock: StockRow[],
) {
  const cardsById = new Map(cards.map((card) => [card.id, card]));
  const issues: CardRequestLineIssue[] = [];
  const evaluated = lines.map((line, position) => {
    const card = cardsById.get(line.cardId);
    const available = card
      ? stock
          .filter((row) =>
            line.anyPrinting
              ? samePrintingGroup(card, row.card)
              : row.cardId === line.cardId && (!line.finish || row.foilStatus === line.finish),
          )
          .reduce((total, row) => total + Math.max(0, row.quantity), 0)
      : 0;
    if (!card || available === 0)
      issues.push({ position, cardId: line.cardId, requested: line.quantity, available: 0, reason: "not_listed" });
    else if (line.quantity > available)
      issues.push({ position, cardId: line.cardId, requested: line.quantity, available, reason: "not_enough" });
    return { line, card, available };
  });
  return { evaluated, issues };
}

/** Public copies the owner lists now for each line, with per-line problems. */
export async function readPublicRequestAvailability(
  db: Pick<PrismaClient, "card" | "inventoryItem">,
  ownerPlayerId: string,
  lines: Array<Pick<CardRequestLineInput, "cardId" | "finish" | "anyPrinting" | "quantity">>,
) {
  const cards = await db.card.findMany({
    where: { id: { in: [...new Set(lines.map((line) => line.cardId))] } },
    select: { id: true, name: true, oracleId: true, setCode: true, collectorNumber: true },
  });
  const oracleIds = [...new Set(cards.flatMap((card) => (card.oracleId ? [card.oracleId] : [])))];
  const anyPrintingNames = [
    ...new Set(
      lines.flatMap((line) => {
        const card = cards.find((entry) => entry.id === line.cardId);
        return line.anyPrinting && card && !card.oracleId ? [card.name] : [];
      }),
    ),
  ];
  const stock = cards.length
    ? await db.inventoryItem.findMany({
        where: {
          AND: [
            buildPublicInventoryWhere({ owner: ownerPlayerId }),
            { quantity: { gt: 0 } },
            {
              OR: [
                { cardId: { in: cards.map((card) => card.id) } },
                ...(lines.some((line) => line.anyPrinting) && oracleIds.length
                  ? [{ card: { oracleId: { in: oracleIds } } }]
                  : []),
                ...(anyPrintingNames.length ? [{ card: { name: { in: anyPrintingNames } } }] : []),
              ],
            },
          ],
        },
        select: { cardId: true, foilStatus: true, quantity: true, card: { select: { name: true, oracleId: true } } },
      })
    : [];
  return evaluateCardRequestLines(lines as CardRequestLineInput[], cards, stock);
}

type CardRequestStore = Pick<
  PrismaClient,
  "$queryRaw" | "$transaction" | "user" | "card" | "inventoryItem" | "cardRequest" | "publicSubmissionThrottle"
>;

export type CreatedCardRequest = {
  id: string;
  ownerUserId: string;
  reference: string;
  guestName: string;
  cardCount: number;
};

type Notifier = (tx: Prisma.TransactionClient, request: CreatedCardRequest) => Promise<unknown>;

function failure(
  status: 400 | 403 | 404 | 409 | 429,
  code: Extract<CardRequestOutcome, { ok: false }>["code"],
  error: string,
  issues?: CardRequestLineIssue[],
): CardRequestOutcome {
  return { ok: false, status, code, error, issues };
}

export async function submitCardRequest(
  db: CardRequestStore,
  input: {
    username: string;
    body: unknown;
    clientAddress: string | null;
    now?: number;
    /** Tell the owner, inside the same transaction as the saved request. */
    notify?: Notifier;
  },
): Promise<CardRequestOutcome> {
  const now = input.now ?? Date.now();
  const parsed = cardRequestInput.safeParse(input.body);
  if (!parsed.success)
    return failure(400, "invalid", parsed.error.issues[0]?.message ?? "Check the request and try again.");
  const body = parsed.data;
  if (body.website?.trim() || now - body.startedAt < CARD_REQUEST_LIMITS.minFillMs)
    return failure(400, "invalid", "We couldn't send this request. Wait a moment, then send it again.");

  const owner = await db.user.findUnique({
    where: { username: input.username },
    select: { id: true, isActive: true, playerId: true, publicCardRequestsEnabled: true },
  });
  if (!owner?.isActive || !owner.playerId)
    return failure(404, "not_found", "This collection link doesn't exist.");
  if (!owner.publicCardRequestsEnabled)
    return failure(403, "not_accepting", "This collection isn't taking card requests right now. Contact the owner directly.");

  // Counted before any heavier work; rejected attempts still count.
  if (
    input.clientAddress &&
    !(await consumeHourlyAllowance(db, "card-request-client", input.clientAddress, CARD_REQUEST_LIMITS.perClientPerHour, now))
  )
    return failure(429, "rate_limited", "You've sent several requests in the last hour. Wait a while, then try again.");
  if (!(await consumeHourlyAllowance(db, "card-request-owner", owner.id, CARD_REQUEST_LIMITS.perOwnerPerHour, now)))
    return failure(429, "owner_busy", "This collection is receiving a lot of requests. Try again in an hour.");

  const openNew = await db.cardRequest.count({ where: { ownerUserId: owner.id, status: "NEW" } });
  if (openNew >= CARD_REQUEST_LIMITS.maxOpenNewPerOwner)
    return failure(429, "owner_busy", "This collection has many unanswered requests. Try again later or contact the owner directly.");

  const lines = mergeCardRequestLines(body.lines);
  if (lines.length > CARD_REQUEST_LIMITS.maxLines)
    return failure(400, "invalid", `A request can hold at most ${CARD_REQUEST_LIMITS.maxLines} different cards.`);

  const { evaluated, issues } = await readPublicRequestAvailability(db, owner.playerId, lines);
  if (issues.length)
    return failure(
      409,
      "unavailable",
      issues.length === 1
        ? "One card in your request is no longer available in that quantity."
        : `${issues.length} cards in your request are no longer available in those quantities.`,
      issues,
    );

  const cardCount = lines.reduce((total, line) => total + line.quantity, 0);
  for (let attempt = 0; ; attempt += 1) {
    const reference = newCardRequestReference();
    try {
      await db.$transaction(async (tx) => {
        const created = await tx.cardRequest.create({
          data: {
            ownerUserId: owner.id,
            reference,
            guestName: body.name,
            note: body.note || null,
            lineCount: lines.length,
            cardCount,
            lines: {
              create: evaluated.map(({ line, card, available }, position) => ({
                position,
                cardId: line.cardId,
                anyPrinting: line.anyPrinting,
                finish: line.anyPrinting ? null : line.finish,
                quantity: line.quantity,
                cardName: card!.name,
                setCode: card!.setCode,
                collectorNumber: card!.collectorNumber,
                availableAtSubmit: available,
              })),
            },
          },
          select: { id: true },
        });
        await input.notify?.(tx, { id: created.id, ownerUserId: owner.id, reference, guestName: body.name, cardCount });
      });
      await purgeExpiredCardRequestData(db, now).catch(() => undefined);
      return { ok: true, reference, lineCount: lines.length, cardCount };
    } catch (error) {
      const duplicateReference =
        error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
      if (!duplicateReference || attempt >= 4) throw error;
    }
  }
}

/** Erase guest details 90 days after closing, and drop finished throttle windows. */
export async function purgeExpiredCardRequestData(
  db: Pick<PrismaClient, "cardRequest" | "publicSubmissionThrottle">,
  now = Date.now(),
) {
  const cutoff = new Date(now - CARD_REQUEST_LIMITS.retainClosedDays * DAY_MS);
  await db.cardRequest.updateMany({
    where: {
      status: { in: ["DONE", "DECLINED"] },
      closedAt: { lt: cutoff },
      OR: [{ guestName: { not: null } }, { note: { not: null } }],
    },
    data: { guestName: null, note: null },
  });
  await db.publicSubmissionThrottle.deleteMany({ where: { expiresAt: { lt: new Date(now) } } });
}
