import { requireLogin } from "@/lib/auth";
import { csvDownload } from "@/lib/list-csv";
import { prisma } from "@/lib/prisma";
import { getWishlistView } from "@/lib/wishlist";
import { wishlistCsv } from "@/lib/wishlist-csv";
import { orderedWishes } from "@/lib/owner-wishlist-sort";
import { filterWishlistGroups } from "@/lib/wishlist-filter";
import { wishlistSelectionRow } from "@/lib/wishlist-selection";

export async function GET(request: Request) {
  const user = await requireLogin();
  const params = Object.fromEntries(new URL(request.url).searchParams);
  const reason =
    params.reason === "manual" || params.reason === "decks"
      ? params.reason
      : "combined";
  const view = await getWishlistView(prisma, user.id, user.playerId, reason);
  const rows = orderedWishes(
    filterWishlistGroups(view.groups, params),
    params.sort, params.sortDir,
  );
  return csvDownload(
    "wishlist.csv",
    wishlistCsv(rows.map(wishlistSelectionRow)),
  );
}
