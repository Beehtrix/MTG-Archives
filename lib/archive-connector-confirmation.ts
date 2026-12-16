import { bulkCleanupChange, confirmBulkCleanup, describeBulkCleanup } from "./connector-bulk-cleanup";
import { applyLibraryChange, describeLibraryChange, libraryChange } from "./connector-deck-folders";
import { MemberInputError } from "./connector-input-error";
import { applyDeckLabels, deckLabelsChange, describeDeckLabels } from "./connector-deck-labels";
import { readWishlistOwnership } from "./trade-wishlist-ownership";
import { matchesDeckCardPrinting } from "./deck-commitments";
import { getDeckRowCommittedQuantity } from "./deck-committed-printings";
import { readPublicWishTarget, savePublicTradeWish } from "./public-trade-wish";
import {
  loadTradeForAction,
  planPhysicalConfirmation,
  recordPhysicalConfirmation,
  completeTradeInTransaction,
} from "./trade-exchange";
import {
  createTradeInTransaction,
  validateProposedTrade,
} from "./trade-create";
import { buildPublicInventoryWhere } from "./public-collection";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { Prisma, type ScanConnectorGrant } from "@prisma/client";
import { z } from "zod";
import {
  HandoffError,
  readHandoffOptions,
  giveInventoryCardInTransaction,
} from "./card-handoffs";
import { handoffInput, handoffStamp } from "./card-handoff-policy";
import { commitInventoryToDeckRow } from "./deck-commit-row";
import { deleteInventoryStack } from "./inventory-delete";
import { respondToTrade } from "./trade-response";
import { credentialDigest } from "./scan-connector-policy";
import {
  assertCanAcceptTrade,
  assertCanDeclineTrade,
  assertCanCancelTrade,
} from "./trade-policy";
import { bulkReservations } from "./bulk-cleanup-service";

const id = z.string().min(1).max(200);
const lines = z
  .array(
    z.object({
      inventoryItemId: id,
      quantity: z.number().int().min(1).max(999),
    }),
  )
  .max(30)
  .refine(
    (rows) =>
      new Set(rows.map((row) => row.inventoryItemId)).size === rows.length,
    "Select each stack once.",
  );
export const memberChange = z.discriminatedUnion("kind", [
  deckLabelsChange, bulkCleanupChange,
  libraryChange,
  z.object({
    kind: z.literal("wish_from_member"),
    inventoryItemId: id,
    quantity: z.number().int().min(1).max(999),
  }),
  z.object({
    kind: z.literal("confirm_physical_exchange"),
    tradeId: id,
    destinationLocationId: id,
    cardsChangedHands: z.literal(true),
  }),
  z.object({
    kind: z.literal("propose_trade"),
    receiverPlayerId: id,
    offeredLines: lines,
    requestedLines: lines,
    counterTradeId: id.optional(),
    message: z.string().max(500).optional(),
  }),
  z.object({
    kind: z.literal("respond_to_trade"),
    tradeId: id,
    decision: z.enum(["accept", "decline", "cancel"]),
    reason: z.string().max(500).optional(),
  }),
  z.object({ kind: z.literal("give_cards"), handoff: handoffInput }),
  z.object({
    kind: z.literal("delete_stack"),
    inventoryItemId: id,
    reason: z.string().trim().min(1).max(500),
  }),
  z.object({
    kind: z.literal("commit_to_deck"),
    inventoryItemId: id,
    deckCardId: id,
    quantity: z.number().int().positive(),
  }),
]);
const ticket = z.object({
  grantId: id,
  expiresAt: z.number().int(),
  nonce: z.string().uuid(),
  change: memberChange,
  digest: z.string().length(64),
});
type Change = z.infer<typeof memberChange>;
type Tx = Prisma.TransactionClient;
type Grant = Pick<ScanConnectorGrant, "id" | "securityKey">;
type Actor = { id: string; displayName: string; playerId: string | null };
export { MemberInputError } from "./connector-input-error";

function summaryCard(
  raw: Prisma.JsonValue,
  fallback?: {
    name: string;
    setCode: string | null;
    collectorNumber: string | null;
  },
) {
  const s = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  return {
    name: s.cardName ?? s.name ?? fallback?.name,
    set: s.setCode ?? fallback?.setCode,
    number: s.collectorNumber ?? fallback?.collectorNumber,
    finish: s.foilStatus,
    language: s.language,
    condition: s.condition,
  };
}
export async function tradeDetails(tx: Tx, actor: Actor, tradeId: string) {
  if (!actor.playerId)
    throw new MemberInputError("A linked player is required.");
  const trade = await tx.trade.findFirstOrThrow({
    where: {
      id: tradeId,
      OR: [
        { proposerPlayerId: actor.playerId },
        { receiverPlayerId: actor.playerId },
      ],
    },
    select: {
      id: true,
      status: true,
      message: true,
      updatedAt: true,
      proposerPlayer: { select: { id: true, displayName: true } },
      receiverPlayer: { select: { id: true, displayName: true } },
      lines: {
        orderBy: [{ side: "asc" }, { position: "asc" }, { id: "asc" }],
        select: {
          id: true,
          side: true,
          quantity: true,
          snapshotJson: true,
          deckBundleId: true,
        },
      },
      deckBundles: {
        orderBy: { id: "asc" },
        select: {
          id: true,
          side: true,
          snapshotDigest: true,
          snapshotJson: true,
          deck: { select: { name: true } },
        },
      },
      offeredSnapshotJson: true,
      requestedSnapshotJson: true,
      offeredInventoryItem: {
        select: {
          card: {
            select: { name: true, setCode: true, collectorNumber: true },
          },
        },
      },
      requestedInventoryItem: {
        select: {
          card: {
            select: { name: true, setCode: true, collectorNumber: true },
          },
        },
      },
    },
  });
  const stockCardIds = new Set<string>();
  for (const line of trade.lines) {
    const stock = line.snapshotJson;
    if (
      line.deckBundleId &&
      stock &&
      typeof stock === "object" &&
      !Array.isArray(stock) &&
      typeof stock.cardId === "string"
    )
      stockCardIds.add(stock.cardId);
  }
  const printings = new Map(
    (stockCardIds.size
      ? await tx.card.findMany({
          where: { id: { in: [...stockCardIds] } },
          select: {
            id: true,
            name: true,
            setCode: true,
            collectorNumber: true,
          },
        })
      : []
    ).map((card) => [card.id, card]),
  );
  const decks = trade.deckBundles.map(({ snapshotJson, ...bundle }) => {
    const snapshot = z
      .object({
        deck: z.object({ name: z.string() }),
        cards: z.array(
          z.object({
            cardName: z.string(),
            quantity: z.number(),
            section: z.string(),
          }),
        ),
      })
      .safeParse(snapshotJson);
    return {
      id: bundle.id,
      side: bundle.side,
      digest: bundle.snapshotDigest,
      name: snapshot.success ? snapshot.data.deck.name : bundle.deck?.name,
      plannedCards: snapshot.success ? snapshot.data.cards : [],
    };
  });
  const lines = trade.lines.map((l) => ({
    side: l.side,
    quantity: l.quantity,
    printing: summaryCard(
      l.snapshotJson,
      printings.get(
        String((l.snapshotJson as Prisma.JsonObject)?.cardId ?? ""),
      ),
    ),
    deckBundleId: l.deckBundleId,
  }));
  if (!lines.length && !trade.deckBundles.length) {
    for (const [side, snapshot, item] of [
      ["PROPOSER", trade.offeredSnapshotJson, trade.offeredInventoryItem],
      ["RECEIVER", trade.requestedSnapshotJson, trade.requestedInventoryItem],
    ] as const) {
      if (snapshot || item)
        lines.push({
          side,
          quantity: 1,
          printing: summaryCard(snapshot ?? item!.card),
          deckBundleId: null,
        });
    }
  }
  return {
    id: trade.id,
    status: trade.status,
    updatedAt: trade.updatedAt.toISOString(),
    message: trade.message,
    proposer: trade.proposerPlayer,
    receiver: trade.receiverPlayer,
    lines,
    decks,
  };
}

async function describe(tx: Tx, actor: Actor, change: Change, confirming = false) {
  if (change.kind === "record_bulk_cleanup") {
    try {
      return await describeBulkCleanup(tx, actor.id, change);
    } catch (error) {
      if (error instanceof HandoffError) throw new MemberInputError(error.message);
      throw error;
    }
  }
  if (change.kind === "manage_deck_folder")
    return { action: change.kind, ...await describeLibraryChange(tx, actor.id, change.operation, confirming) };
  if (change.kind === "organize_decks")
    return { action: change.kind, decks: await describeDeckLabels(tx, actor.id, change.decks, confirming) };
  if (!actor.playerId)
    throw new MemberInputError("A linked player is required.");
  if (change.kind === "wish_from_member") {
    const item = await readPublicWishTarget(tx, actor, change.inventoryItemId);
    const ownership = await readWishlistOwnership(tx, actor.playerId, [item.cardId]);
    const previous = await tx.tradeWishlistItem.findUnique({
      where: {
        ownerUserId_targetOwnerPlayerId_cardId: {
          ownerUserId: actor.id,
          targetOwnerPlayerId: item.currentOwnerId,
          cardId: item.cardId,
        },
      },
      select: { status: true, quantity: true },
    });
    return {
      action: change.kind,
      partner: item.currentOwner.displayName,
      ownerPlayerId: item.currentOwnerId,
      card: item.card.name,
      set: item.card.setCode,
      number: item.card.collectorNumber,
      ownershipWarning: ownership.get(item.cardId),
      previousQuantity: previous?.status === "OPEN" ? previous.quantity : 0,
      requestedQuantity: change.quantity,
    };
  }
  if (change.kind === "confirm_physical_exchange") {
    const trade = await tradeDetails(tx, actor, change.tradeId);
    if (trade.decks.length)
      throw new MemberInputError(
        "Choose receipt settings for whole-deck exchanges on the Trades page.",
      );
    const full = await loadTradeForAction(change.tradeId, tx);
    const plan = await planPhysicalConfirmation(
      tx,
      actor,
      full,
      change.destinationLocationId,
    );
    const destination = await tx.inventoryLocation.findFirstOrThrow({
      where: {
        id: change.destinationLocationId,
        ownerPlayerId: actor.playerId,
      },
      select: { id: true, name: true },
    });
    return {
      action: change.kind,
      attestation: "The physical cards have changed hands.",
      trade,
      destination,
      completesExchange: plan.willComplete,
    };
  }
  if (change.kind === "propose_trade") {
    const receiver = await tx.player.findFirstOrThrow({
      where: {
        id: change.receiverPlayerId,
        active: true,
        users: { some: { isActive: true } },
      },
      select: { id: true, displayName: true },
    });
    const requestedIds = change.requestedLines.map(
      (line) => line.inventoryItemId,
    );
    const visible = await tx.inventoryItem.count({
      where: {
        AND: [
          buildPublicInventoryWhere({}),
          { id: { in: requestedIds }, currentOwnerId: receiver.id },
        ],
      },
    });
    if (visible !== requestedIds.length)
      throw new MemberInputError(
        "Select the partner's cards from publicly shared inventory.",
      );
    const counter = change.counterTradeId
      ? await tradeDetails(tx, actor, change.counterTradeId)
      : null;
    if (
      counter &&
      (counter.receiver.id !== actor.playerId ||
        counter.proposer.id !== receiver.id ||
        counter.status !== "PROPOSED")
    )
      throw new MemberInputError(
        "Only a pending offer from this partner can be countered.",
      );
    const { offered, requested } = await validateProposedTrade(
      { ...change, proposerPlayerId: actor.playerId },
      change.counterTradeId,
      tx,
    );
    const describeLine = ({ item, quantity }: (typeof offered)[number]) => ({
      stackId: item.id,
      card: item.card.name,
      set: item.card.setCode,
      number: item.card.collectorNumber,
      finish: item.foilStatus,
      condition: item.condition,
      language: item.language,
      quantity,
    });
    return {
      action: change.kind,
      proposer: actor.displayName,
      receiver,
      offered: offered.map(describeLine),
      requested: requested.map(describeLine),
      replaces: counter,
      message: change.message,
    };
  }
  if (change.kind === "respond_to_trade") {
    const trade = await tradeDetails(tx, actor, change.tradeId);
    const policy = {
      accept: assertCanAcceptTrade,
      decline: assertCanDeclineTrade,
      cancel: assertCanCancelTrade,
    }[change.decision];
    policy({
      actorOwnerId: actor.playerId,
      isAdmin: false,
      proposerOwnerId: trade.proposer.id,
      recipientOwnerId: trade.receiver.id,
      status: trade.status,
    });
    return {
      action: change.kind,
      decision: change.decision,
      reason: change.reason,
      trade,
    };
  }
  if (change.kind === "give_cards") {
    const input = change.handoff;
    const options = await readHandoffOptions(
      tx,
      { userId: actor.id, adminMode: false },
      [input.inventoryItemId],
    );
    const lot = options.lots[0];
    if (
      !lot ||
      lot.blocked ||
      lot.stamp !== input.expectedStamp ||
      lot.available < input.quantity
    )
      throw new MemberInputError(
        "The selected copies have changed. Review the available stack.",
      );
    const recipient = input.recipient;
    const recipientName =
      recipient.type === "EXTERNAL"
        ? recipient.name
        : options.recipients.find((r) => r.id === recipient.playerId)
            ?.displayName;
    if (!recipientName)
      throw new MemberInputError("The selected recipient is unavailable.");
    return {
      action: change.kind,
      kind: input.kind,
      quantity: input.quantity,
      recipient: recipientName,
      lot,
    };
  }
  const item = await tx.inventoryItem.findFirstOrThrow({
    where: {
      id: change.inventoryItemId,
      currentOwnerId: actor.playerId,
      quantity: { gt: 0 },
    },
    include: {
      card: {
        select: {
          id: true,
          oracleId: true,
          name: true,
          setCode: true,
          collectorNumber: true,
        },
      },
      location: { select: { id: true, name: true, kind: true } },
    },
  });
  const stack = {
    id: item.id,
    card: item.card,
    finish: item.foilStatus,
    language: item.language,
    condition: item.condition,
    quantity: item.quantity,
    location: item.location?.name ?? "Unassigned",
    section: item.locationSection,
    stamp: handoffStamp(item),
  };
  const reserved = (await bulkReservations(tx, [item.id])).get(item.id) ?? 0;
  if (change.kind === "delete_stack") {
    if (reserved)
      throw new MemberInputError("This stack is reserved in an active trade.");
    return { action: change.kind, stack, reason: change.reason };
  }
  const row = await tx.deckCard.findFirstOrThrow({
    where: {
      id: change.deckCardId,
      deck: { ownerUserId: actor.id, commanderLeagueDeck: null },
    },
    select: {
      id: true,
      cardId: true,
      oracleId: true,
      card: {
        select: { id: true, name: true, setCode: true, collectorNumber: true },
      },
      cardName: true,
      quantity: true,
      section: true,
      updatedAt: true,
      deck: { select: { id: true, name: true } },
    },
  });
  if (change.quantity > item.quantity - reserved)
    throw new MemberInputError("There are too few available copies.");
  const match = matchesDeckCardPrinting(row, item);
  if (!match || item.location?.kind === "DECK")
    throw new MemberInputError(
      "Choose matching copies held in ordinary inventory.",
    );
  const stock = await tx.inventoryItem.findMany({
    where: {
      quantity: { gt: 0 },
      currentOwnerId: actor.playerId,
      location: { deckId: row.deck.id },
    },
    select: {
      id: true,
      cardId: true,
      quantity: true,
      card: { select: { id: true, oracleId: true, name: true } },
    },
  });
  const committed = await getDeckRowCommittedQuantity(
    tx,
    row.deck.id,
    row.id,
    stock,
  );
  if (change.quantity > row.quantity - committed)
    throw new MemberInputError("The deck row does not need that many copies.");
  return {
    action: change.kind,
    quantity: change.quantity,
    from: stack,
    to: row,
    alreadyCommitted: committed,
    printingChange:
      match === "other"
        ? { previous: row.card ?? { name: row.cardName }, next: item.card }
        : null,
  };
}

function sign(grant: Grant, body: string) {
  return createHmac("sha256", grant.securityKey)
    .update("member-change-v1.")
    .update(body)
    .digest();
}
export async function previewChange(
  tx: Tx,
  actor: Actor,
  grant: Grant,
  change: Change,
) {
  const summary = await describe(tx, actor, change);
  const expiresAt = Date.now() + 10 * 60_000;
  const body = Buffer.from(
    JSON.stringify({
      grantId: grant.id,
      expiresAt,
      nonce: randomUUID(),
      change,
      digest: credentialDigest(JSON.stringify(summary)),
    }),
  ).toString("base64url");
  // Allow room for the signature and JSON-RPC envelope under the MCP transport limit.
  if (body.length > 64000) throw new MemberInputError("This preview is too large. Split the selection into smaller groups.");
  return {
    summary,
    expiresAt: new Date(expiresAt).toISOString(),
    confirmationToken: body + "." + sign(grant, body).toString("base64url"),
  };
}
export async function confirmChange(
  tx: Tx,
  actor: Actor,
  grant: Grant,
  raw: string,
) {
  const invalid = () =>
    new MemberInputError(
      "The confirmation is invalid or expired. Request a new preview.",
    );
  const match = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/.exec(raw);
  if (
    !match ||
    !timingSafeEqual(sign(grant, match[1]), Buffer.from(match[2], "base64url"))
  )
    throw invalid();
  const payload = ticket.parse(
    JSON.parse(Buffer.from(match[1], "base64url").toString("utf8")),
  );
  if (payload.grantId !== grant.id || payload.expiresAt <= Date.now())
    throw invalid();
  const auditId = "mcp-confirm-" + payload.nonce;
  const receipt = await tx.inventoryAuditLog.findUnique({
    where: { id: auditId },
    select: { afterJson: true },
  });
  if (receipt) return { result: receipt.afterJson, replay: true };
  const result = payload.change.kind === "record_bulk_cleanup"
    ? await confirmBulkCleanup(tx, actor.id, payload.change, payload.nonce, payload.digest)
    : await applyReviewedChange(tx, actor, payload.change, payload.digest);
  await tx.inventoryAuditLog.create({
    data: {
      id: auditId,
      changedByUserId: actor.id,
      changeType: "connector_confirmed_change",
      beforeJson: { confirmation: payload.digest },
      afterJson: result,
    },
  });
  return { result, replay: false };
}

async function applyReviewedChange(
  tx: Tx, actor: Actor, change: Exclude<Change, { kind: "record_bulk_cleanup" }>, digest: string,
) {
  const summary = await describe(tx, actor, change, true);
  if (credentialDigest(JSON.stringify(summary)) !== digest)
    throw new MemberInputError(
      "The selection changed. Show the user a new preview.",
    );
  let result;
  switch (change.kind) {
    case "manage_deck_folder":
      result = await applyLibraryChange(tx, actor.id, change.operation);
      break;
    case "organize_decks":
      if (summary.action !== "organize_decks") throw new MemberInputError("Request a new deck preview.");
      result = { decks: await applyDeckLabels(tx, actor.id, summary.decks) };
      break;
    case "wish_from_member":
      result = await savePublicTradeWish(
        tx,
        actor,
        change.inventoryItemId,
        change.quantity,
        undefined,
      );
      break;
    case "confirm_physical_exchange": {
      const trade = await loadTradeForAction(change.tradeId, tx);
      const plan = await planPhysicalConfirmation(
        tx,
        actor,
        trade,
        change.destinationLocationId,
      );
      await recordPhysicalConfirmation(tx, actor, trade, plan, []);
      await completeTradeInTransaction(tx, trade.id, actor.id);
      result = await tx.trade.findUniqueOrThrow({
        where: { id: trade.id },
        select: { id: true, status: true },
      });
      break;
    }
    case "propose_trade": {
      const { preferredPriceProvider } = await tx.user.findUniqueOrThrow({
        where: { id: actor.id },
        select: { preferredPriceProvider: true },
      });
      result = await createTradeInTransaction(
        tx,
        { ...actor, preferredPriceProvider },
        false,
        { ...change, proposerPlayerId: actor.playerId! },
        change.counterTradeId ?? "",
        change.message ?? "",
      );
      break;
    }
    case "respond_to_trade":
      result = await respondToTrade(tx, actor, false, {
        tradeId: change.tradeId,
        action: change.decision,
        reason: change.reason,
      });
      break;
    case "give_cards":
      result = await giveInventoryCardInTransaction(
        tx,
        { userId: actor.id, adminMode: false },
        change.handoff,
      );
      break;
    case "delete_stack":
      await deleteInventoryStack(
        tx,
        actor,
        false,
        change.inventoryItemId,
        change.reason,
      );
      result = { deletedStackId: change.inventoryItemId };
      break;
    case "commit_to_deck": {
      const row = await tx.deckCard.findFirstOrThrow({
        where: { id: change.deckCardId, deck: { ownerUserId: actor.id } },
        select: { deckId: true },
      });
      await commitInventoryToDeckRow(tx, actor.id, actor.id, {
        ...change,
        deckId: row.deckId,
      });
      result = {
        deckId: row.deckId,
        deckCardId: change.deckCardId,
        committed: change.quantity,
      };
      break;
    }
  }
  return result;
}
