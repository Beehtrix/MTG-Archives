"use server";

import { prisma } from "@/lib/prisma";
import { getAccessScope, requireLogin } from "@/lib/auth";
import { TradeWishlistStatus } from "@prisma/client";
import { revalidatePath } from "next/cache";

import { parseTradeLineSelections } from "@/lib/trade-lines";
import { recordTradeEvent } from "@/lib/trade-notifications";
import {
  asTradeProposalValidationError,
  tradeProposalValidationState,
  type TradeProposalActionState,
} from "@/lib/trade-proposal";
import { isDeckTradeUserError } from "@/lib/deck-trade-store";
import { parseTradeDeckSelections } from "@/lib/deck-trade-policy";
import { createTradeInTransaction } from "@/lib/trade-create";
import {
  physicalStatuses,
  loadTradeForAction,
  completeTradeInTransaction,
  planPhysicalConfirmation,
  recordPhysicalConfirmation,
} from "@/lib/trade-exchange";
import { respondToTrade } from "@/lib/trade-response";
import { parseTradeDeckReceipts } from "@/lib/deck-trade-transfer";
import { tradeActionFeedback } from "@/lib/trade-action-feedback";

function tradeLinesFromForm(fd: FormData) {
  const legacyOfferedId = String(fd.get("offeredInventoryItemId") || "");
  const legacyRequestedId = String(fd.get("requestedInventoryItemId") || "");
  try {
    return {
      offeredLines: parseTradeLineSelections(
        fd.get("offeredLinesJson"),
        legacyOfferedId || undefined,
      ),
      requestedLines: parseTradeLineSelections(
        fd.get("requestedLinesJson"),
        legacyRequestedId || undefined,
      ),
      offeredDecks: parseTradeDeckSelections(fd.get("offeredDecksJson")),
      requestedDecks: parseTradeDeckSelections(fd.get("requestedDecksJson")),
    };
  } catch (error) {
    throw asTradeProposalValidationError(error);
  }
}

async function createTradeMutation(fd: FormData) {
  const actor = await requireLogin();
  const actorScope = await getAccessScope(actor);
  const actorIsAdmin = actorScope?.mode === "admin";
  const proposerPlayerId = actorIsAdmin
    ? String(fd.get("proposerPlayerId") || "")
    : actor.playerId!;
  if (!actorIsAdmin && proposerPlayerId !== actor.playerId)
    throw new Error("Users cannot propose trades for another user.");
  const lineSelections = tradeLinesFromForm(fd);
  const data = {
    proposerPlayerId,
    receiverPlayerId: String(fd.get("receiverPlayerId") || ""),
    ...lineSelections,
  };
  const counterTradeId = String(fd.get("counterTradeId") || "").trim();
  await prisma.$transaction(
    (tx) =>
      createTradeInTransaction(
        tx,
        actor,
        actorIsAdmin,
        data,
        counterTradeId,
        String(fd.get("message") || ""),
      ),
    data.offeredDecks.length || data.requestedDecks.length
      ? { timeout: 30000 }
      : undefined,
  );
  revalidatePath("/trades");
  revalidatePath("/notifications");
}

export async function createTrade(
  _previousState: TradeProposalActionState,
  fd: FormData,
): Promise<TradeProposalActionState> {
  try {
    await createTradeMutation(fd);
    return {
      status: "success",
      message: "Trade proposal sent.",
    };
  } catch (error) {
    if (isDeckTradeUserError(error))
      error = asTradeProposalValidationError(error);
    const validationState = tradeProposalValidationState(error);
    if (validationState) return validationState;
    throw error;
  }
}

export async function cancelTradeWishlistItem(fd: FormData) {
  const actor = await requireLogin();
  const actorScope = await getAccessScope(actor);
  const actorIsAdmin = actorScope?.mode === "admin";
  const tradeWishlistItemId = String(fd.get("tradeWishlistItemId") || "");
  const item = await prisma.tradeWishlistItem.findUnique({
    where: { id: tradeWishlistItemId },
    select: { id: true, ownerUserId: true },
  });
  if (!item) throw new Error("Trade wishlist item not found.");
  if (!actorIsAdmin && item.ownerUserId !== actor.id)
    throw new Error("You can only cancel your own trade wishlist cards.");
  await prisma.tradeWishlistItem.update({
    where: { id: item.id },
    data: { status: TradeWishlistStatus.CANCELLED },
  });
  revalidatePath("/trades");
}

export async function updateTradeWishlistQuantity(fd: FormData) {
  const actor = await requireLogin();
  const actorScope = await getAccessScope(actor);
  const actorIsAdmin = actorScope?.mode === "admin";
  const tradeWishlistItemId = String(fd.get("tradeWishlistItemId") || "");
  const quantity = Number(fd.get("quantity"));
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 999) {
    throw new Error("Trade wishlist quantity must be between 1 and 999.");
  }
  const item = await prisma.tradeWishlistItem.findUnique({
    where: { id: tradeWishlistItemId },
    select: { id: true, ownerUserId: true, status: true },
  });
  if (!item) throw new Error("Trade wishlist item not found.");
  if (!actorIsAdmin && item.ownerUserId !== actor.id) {
    throw new Error("You can only update your own trade wishlist cards.");
  }
  if (item.status !== TradeWishlistStatus.OPEN) {
    throw new Error("Only open trade wishlist cards can be updated.");
  }
  await prisma.tradeWishlistItem.update({
    where: { id: item.id },
    data: { quantity },
  });
  revalidatePath("/trades");
  revalidatePath("/public/inventory");
}

export async function actOnTrade(fd: FormData) {
  const actor = await requireLogin();
  const actorScope = await getAccessScope(actor);
  const input = {
    tradeId: String(fd.get("tradeId") || ""),
    action: String(fd.get("action") || ""),
    reason: String(fd.get("reason") || ""),
  };
  await prisma.$transaction((tx) =>
    respondToTrade(tx, actor, actorScope?.mode === "admin", input),
  );
  revalidatePath("/trades");
  revalidatePath("/notifications");
}

export async function confirmPhysicalTrade(fd: FormData) {
  const actor = await requireLogin();
  const actorScope = await getAccessScope(actor);
  const actorIsAdmin = actorScope?.mode === "admin";
  const tradeId = String(fd.get("tradeId") || "");
  await prisma.$transaction(async tx => {
    // Serialize the plan, confirmation, event and transfer against the same trade.
    await tx.$queryRaw`SELECT id FROM "Trade" WHERE id=${tradeId} FOR UPDATE`;
    const trade = await loadTradeForAction(tradeId, tx);
    if (!physicalStatuses.includes(trade.status))
      throw new Error("This trade is not awaiting physical confirmation.");

    if (actorIsAdmin && fd.get("forceComplete")) {
      if (trade.deckBundles.length)
        throw new Error("Whole-deck trades require both participants' confirmations and recipient settings.");
      const reason = String(fd.get("reason") || "").trim();
      if (!reason) throw new Error("Admin force complete requires a reason.");
      await recordTradeEvent(tx, { tradeId, eventType: "admin_force_complete", actorUserId: actor.id,
        actorPlayerId: actor.playerId, message: reason });
      await completeTradeInTransaction(tx, tradeId, actor.id, true);
      return;
    }

    if (fd.get("finishConfirmed") === "1") {
      if (trade.deckBundles.length || !trade.proposerCommittedAt || !trade.receiverCommittedAt ||
          (actor.playerId !== trade.proposerPlayerId && actor.playerId !== trade.receiverPlayerId))
        throw new Error("Only a participant can finish an exchange that both people confirmed.");
    } else {
      const plan = await planPhysicalConfirmation(tx, actor, trade, String(fd.get("destinationLocationId") || ""));
      await recordPhysicalConfirmation(tx, actor, trade, plan,
        trade.deckBundles.length ? parseTradeDeckReceipts(fd.get("deckReceiptsJson")) : []);
    }
    await completeTradeInTransaction(tx, tradeId, actor.id);
  }, { timeout: 30000 });
  revalidatePath("/trades");
  revalidatePath("/notifications");
}

export async function confirmPhysicalTradeWithFeedback(
  _previous: TradeProposalActionState,
  fd: FormData,
): Promise<TradeProposalActionState> {
  try {
    await confirmPhysicalTrade(fd);
    return { status: "success", message: "Physical exchange confirmed." };
  } catch (error) {
    return tradeActionFeedback(error);
  }
}

export async function acceptTradeWithFeedback(
  _previous: TradeProposalActionState,
  fd: FormData,
): Promise<TradeProposalActionState> {
  const acceptance = new FormData();
  acceptance.set("tradeId", String(fd.get("tradeId") || ""));
  acceptance.set("action", "accept");
  try {
    await actOnTrade(acceptance);
    return {
      status: "success",
      message:
        "Offer accepted. Both participants must confirm physical exchange.",
    };
  } catch (error) {
    return tradeActionFeedback(error);
  }
}
