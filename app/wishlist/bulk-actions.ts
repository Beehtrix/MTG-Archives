"use server";

import { revalidatePath } from "next/cache";
import { requireLogin } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getWishlistView } from "@/lib/wishlist";
import {
  changeWishlistSelection,
  undoWishlistRemoval,
  WishlistSelectionError,
} from "@/lib/wishlist-bulk";
import { filterWishlistGroups } from "@/lib/wishlist-filter";
import {
  wishlistSelectionRow,
  type WishlistTarget,
  type WishlistChange,
} from "@/lib/wishlist-selection";

export async function getMatchingWishes(
  query: Record<string, string | undefined>,
) {
  const user = await requireLogin();
  const reason =
    query.reason === "manual" || query.reason === "decks"
      ? query.reason
      : "combined";
  const view = await getWishlistView(prisma, user.id, user.playerId, reason);
  return filterWishlistGroups(view.groups, query).map(wishlistSelectionRow);
}

export async function applyWishlistChange(
  targets: WishlistTarget[],
  change: WishlistChange,
) {
  const user = await requireLogin();
  try {
    await changeWishlistSelection(prisma, user.id, targets, change);
  } catch (error) {
    if (error instanceof WishlistSelectionError)
      return { error: error.message };
    throw error;
  }
  revalidatePath("/wishlist");
  return { error: null };
}

export async function restoreRemovedWishes(token: string) {
  const user = await requireLogin();
  try {
    await undoWishlistRemoval(prisma, user.id, token);
  } catch (error) {
    if (error instanceof WishlistSelectionError)
      return { error: error.message };
    throw error;
  }
  revalidatePath("/wishlist");
  return { error: null };
}
