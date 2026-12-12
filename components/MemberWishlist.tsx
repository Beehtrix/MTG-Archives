import { ServerListPagination } from "./ServerListPagination";
import { listPage, listPageInfo } from "@/lib/list-browse";
import { TradeWishlistOwnership } from "./TradeWishlistOwnership";
import { readWishlistOwnership } from "@/lib/trade-wishlist-ownership";
import { TradeWishlistStatus } from "@prisma/client";
import Link from "next/link";
import { filterButtonClass } from "@/components/filterStyles";
import { prisma } from "@/lib/prisma";

const membersHref = "/wishlist?reason=members";

export async function MemberWishlist({
  ownerUserId,
  viewerPlayerId,
  page,
  preview = false,
  size = 25,
}: {
  ownerUserId: string;
  viewerPlayerId: string | null;
  page?: string;
  preview?: boolean;
  size?: number;
}) {
  const pageSize = preview ? 5 : size;
  const where = { ownerUserId, status: TradeWishlistStatus.OPEN };
  const total = preview ? 0 : await prisma.tradeWishlistItem.count({ where });
  const paging = listPageInfo(total, listPage(page), size);
  const wishes = await prisma.tradeWishlistItem.findMany({
    where,
    orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
    skip: (paging.page - 1) * pageSize,
    take: pageSize,
    select: {
      id: true,
      quantity: true,
      card: { select: { id: true, name: true, setCode: true, collectorNumber: true } },
      targetOwnerPlayer: { select: { displayName: true } },
    },
  });
  const ownership = await readWishlistOwnership(prisma, viewerPlayerId, wishes.map(wish => wish.card.id));
  return (
    <section aria-labelledby="member-wishlist-heading" className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="member-wishlist-heading" className="text-xl font-semibold">
          From members
        </h2>
        <Link
          href={preview ? membersHref : "/trades?view=wishlist"}
          className={filterButtonClass}
        >
          {preview ? "View all member wishes" : "Manage in Trades"}
        </Link>
      </div>
      <p className="text-sm text-zinc-400">
        {preview
          ? "Recent open member wishes. Quantities are tracked separately from manual wishes and deck needs."
          : "Open wishes for cards from specific members."}
      </p>
      {wishes.length ? (
        <ul className="divide-y divide-zinc-800 rounded border border-zinc-800">
          {wishes.map(({ id, card, targetOwnerPlayer, quantity }) => (
            <li key={id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 p-3">
              <div className="min-w-0 break-words">
                <p className="font-medium">{card.name}</p>
                <p className="text-sm text-zinc-400">
                  {card.setCode.toUpperCase()} #{card.collectorNumber} · {targetOwnerPlayer.displayName}
                </p>
                <TradeWishlistOwnership warning={ownership.get(card.id)} />
              </div>
              <p className="shrink-0 text-sm text-zinc-200">Wanted {quantity}</p>
            </li>
          ))}
        </ul>
      ) : (
        <p className="rounded border border-zinc-800 p-3 text-sm text-zinc-400">
          No open member wishes.
        </p>
      )}
      {!preview && <ServerListPagination label="Member wish pages" ariaLabel="Member wish pages" path="/wishlist"
        query={{ reason: "members", pageSize: String(size) }} pageKey="memberPage" page={paging} rememberSize />}
    </section>
  );
}
