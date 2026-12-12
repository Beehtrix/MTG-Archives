import { requireLogin } from "@/lib/auth";
import { csvDownload } from "@/lib/list-csv";
import { prisma } from "@/lib/prisma";
import { getWishlistView } from "@/lib/wishlist";
import { wishlistCsv } from "@/lib/wishlist-csv";
import { filterWishlistGroups, sortGroups } from "@/lib/wishlist-filter";
import { wishlistSelectionRow } from "@/lib/wishlist-selection";

export async function GET(request: Request) {
  const user = await requireLogin();
  const params = Object.fromEntries(new URL(request.url).searchParams);
  const reason =
    params.reason === "manual" || params.reason === "decks"
      ? params.reason
      : "combined";
  const view = await getWishlistView(prisma, user.id, user.playerId, reason);
  const rows = sortGroups(
    filterWishlistGroups(view.groups, params),
    params.sort ?? "need",
  );
  return csvDownload(
    "wishlist.csv",
    wishlistCsv(rows.map(wishlistSelectionRow)),
  );
}
