import { getCurrentUser } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { getWishlistView } from "@/lib/wishlist";
import { filterWishlistGroups } from "@/lib/wishlist-filter";
import { orderedWishes, wishlistPagination } from "@/lib/owner-wishlist-sort";
import { ownerWishlistRow } from "@/lib/owner-wishlist-row";

export async function GET(request: Request) {
  const user = await getCurrentUser();
  if (!user || user.forcePasswordChange) {
    return Response.json({ error: "Sign in to browse your Wishlist." }, { status: 401, headers: { "Cache-Control": "private, no-store" } });
  }
  const params = Object.fromEntries(new URL(request.url).searchParams);
  const source = params.reason ?? params.tab;
  const reason = source === "manual" || source === "decks" ? source : "combined";
  const view = await getWishlistView(prisma, user.id, user.playerId, reason);
  const groups = orderedWishes(filterWishlistGroups(view.groups, params), params.sort, params.sortDir);
  const { page, pageSize: size } = wishlistPagination(params);
  const end = page * size;
  return Response.json({ rows: groups.slice(end - size, end).map(ownerWishlistRow), totalMatchingCount: groups.length,
    hasNextPage: end < groups.length, nextPage: page + 1 }, { headers: { "Cache-Control": "private, no-store" } });
}
