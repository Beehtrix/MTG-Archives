import { formatMoney } from "@/lib/format-money";
export const dynamic = "force-dynamic";
import { filterButtonClass } from "@/components/filterStyles";
import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { Nav } from "@/components/Nav";
import { getAccessScope, getCurrentUser } from "@/lib/auth";
import { TradeStatus } from "@prisma/client";
import { getCollectionAdditions } from "@/lib/collection-additions-store";

const openTradeStatuses = [
  TradeStatus.PROPOSED,
  TradeStatus.ACCEPTED_PENDING_EXCHANGE,
  TradeStatus.PARTIALLY_COMMITTED,
];

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const params = await searchParams;
  const user = await getCurrentUser();
  const accessScope = user ? await getAccessScope(user) : null;
  const adminModeActive = accessScope?.mode === "admin";
  const ownerId = user?.playerId ?? "";
  const authMessage =
    params.auth === "required"
      ? "Please log in to access this page."
      : params.auth === "denied"
        ? "You do not have permission to access that page."
        : params.auth === "admin-mode"
          ? "Enter Admin Mode to use that action."
          : "";

  const [
    uniqueEntries,
    physicalCards,
    foilCards,
    incomingTrades,
    outgoingTrades,
    recentItems,
    adminUsers,
    adminCards,
    adminOpenTrades,
    additions,
    recentBatch,
  ] = await Promise.all([
    ownerId
      ? prisma.inventoryItem.count({
          where: { currentOwnerId: ownerId, quantity: { gt: 0 } },
        })
      : Promise.resolve(0),
    ownerId
      ? prisma.inventoryItem.aggregate({
          where: { currentOwnerId: ownerId, quantity: { gt: 0 } },
          _sum: { quantity: true },
        })
      : Promise.resolve({ _sum: { quantity: 0 } }),
    ownerId
      ? prisma.inventoryItem.aggregate({
          where: { currentOwnerId: ownerId, quantity: { gt: 0 }, foil: true },
          _sum: { quantity: true },
        })
      : Promise.resolve({ _sum: { quantity: 0 } }),
    ownerId
      ? prisma.trade.count({
          where: { receiverPlayerId: ownerId, status: TradeStatus.PROPOSED },
        })
      : Promise.resolve(0),
    ownerId
      ? prisma.trade.count({
          where: {
            proposerPlayerId: ownerId,
            status: { in: openTradeStatuses },
          },
        })
      : Promise.resolve(0),
    ownerId
      ? prisma.inventoryItem.findMany({
          where: { currentOwnerId: ownerId, quantity: { gt: 0 } },
          include: { card: true },
          orderBy: { updatedAt: "desc" },
          take: 5,
        })
      : Promise.resolve([]),
    adminModeActive
      ? prisma.user.count({ where: { isActive: true } })
      : Promise.resolve(0),
    adminModeActive
      ? prisma.inventoryItem.aggregate({
          where: { quantity: { gt: 0 } },
          _sum: { quantity: true },
        })
      : Promise.resolve({ _sum: { quantity: 0 } }),
    adminModeActive
      ? prisma.trade.count({ where: { status: { in: openTradeStatuses } } })
      : Promise.resolve(0),
    getCollectionAdditions(prisma, ownerId, user?.preferredPriceProvider),
    ownerId ? prisma.acquisitionSession.findFirst({
      where: { ownerPlayerId: ownerId, deletedAt: null, trashedAt: null, cancelledAt: null, phase: { in: ["DRAFT", "CAPTURING", "PAUSED", "STOPPING"] } },
      orderBy: { updatedAt: "desc" },
      select: { id: true, batchNumber: true },
    }) : null,
  ]);

  return (
    <main className="task-workspace min-w-0 space-y-4 p-4 sm:p-8">
      <Nav />
      <div>
        <h1 className="collection-heading">
          {adminModeActive ? "Admin Dashboard" : "My Dashboard"}
        </h1>
        <div className="mt-4 flex flex-wrap items-center gap-3" aria-label="Collection tasks">
          {user ? <>
            {incomingTrades > 0 ? <Link className="inventory-add-action" href="/trades?view=active">Review incoming proposals ({incomingTrades})</Link> : null}
            {recentBatch ? <Link className={incomingTrades ? filterButtonClass : "inventory-add-action"} href={`/imports/scan?batch=${encodeURIComponent(recentBatch.id)}`}>Resume batch {recentBatch.batchNumber}</Link> : null}
            <Link className={incomingTrades || recentBatch ? filterButtonClass : "inventory-add-action"} href="/imports">Add cards</Link>
            <Link className={filterButtonClass} href="/inventory">Find a card</Link>
          </> : <Link className="inventory-add-action" href="/login">Log in</Link>}
          <Link href="/public/inventory" className="underline">Public Inventory</Link>
        </div>
      </div>
      {authMessage ? (
        <p className="rounded border border-amber-800 bg-amber-950/40 p-3 text-amber-100">
          {authMessage}
        </p>
      ) : null}
      {!user ? (
        <p className="rounded border border-zinc-800 p-4 text-zinc-300">
          Log in to see personal inventory and trade counts. Public inventory
          browsing remains available.
        </p>
      ) : null}
      <section aria-label="Your collection and trades" className="space-y-2">
        <h2 className="font-semibold">Your collection and trades</h2>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
          {[
            ["Unique entries", uniqueEntries],
            ["Physical cards", physicalCards._sum.quantity ?? 0],
            ["Foil cards", foilCards._sum.quantity ?? 0],
            ["Incoming proposals", incomingTrades],
            ["Outgoing open trades", outgoingTrades],
          ].map(([label, value]) => (
            <div
              key={String(label)}
              className="rounded border border-zinc-800 p-4"
            >
              <p className="text-sm text-zinc-400">{label}</p>
              <p className="text-2xl font-bold">{String(value)}</p>
            </div>
          ))}
        </div>
      </section>
      {user?.playerId ? (
        <section
          aria-labelledby="collection-additions-heading"
          className="space-y-3"
        >
          <div>
            <h2
              id="collection-additions-heading"
              className="text-xl font-semibold"
            >
              Cards added
            </h2>
            <p className="text-sm text-zinc-400">
              Additions recorded in your collection over each rolling period,
              including cards later removed. Values use current USD prices.
            </p>
          </div>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            {additions.map((period) => (
              <div
                key={period.hours}
                className="rounded border border-zinc-800 p-3 sm:p-4"
              >
                <h3 className="text-sm text-zinc-400">Last {period.label}</h3>
                <p className="mt-1 text-2xl font-bold">
                  {period.copies.toLocaleString("en-US")}{" "}
                  <span className="text-sm font-normal">copies</span>
                </p>
                <p className="mt-2 font-semibold">
                  {formatMoney(period.valueUsd)}
                </p>
                <p className="text-xs text-zinc-400">
                  {period.unpricedCopies
                    ? "Priced subtotal"
                    : "Estimated value"}
                </p>
                {period.unpricedCopies > 0 ? (
                  <p className="mt-1 text-xs text-amber-300">
                    {period.unpricedCopies.toLocaleString("en-US")} unpriced{" "}
                    {period.unpricedCopies === 1 ? "copy" : "copies"}
                  </p>
                ) : null}
              </div>
            ))}
          </div>
          <p className="text-xs text-zinc-400">
            Based on recorded addition history. Moves, edits and restores are
            excluded. Price estimates are not purchase costs or profit.
          </p>
        </section>
      ) : null}
      <section className="rounded border border-zinc-800 p-4">
        <h2 className="mb-3 text-xl font-semibold">
          Recently updated inventory
        </h2>
        {recentItems.length ? (
          <ul className="space-y-2">
            {recentItems.map((item) => (
              <li
                key={item.id}
                className="flex justify-between gap-3 border-b border-zinc-900 pb-2"
              >
                <Link className="underline" href={`/inventory?${new URLSearchParams({cardName: item.card.name, set: item.card.setCode, ...(item.locationId ? {locationId: item.locationId} : {}), ...(item.locationSection ? {locationSection: item.locationSection, locationSectionMatch: "exact"} : {})})}`}>
                  {item.card.name} ({item.card.setCode.toUpperCase()} #
                  {item.card.collectorNumber})
                </Link>
                <span className="text-zinc-400">qty {item.quantity}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-zinc-400">
            No inventory entries yet. Open Add cards to upload a CSV or
            add cards.
          </p>
        )}
      </section>
      {adminModeActive ? (
        <section className="rounded border border-zinc-800 p-4">
          <h2 className="mb-3 text-xl font-semibold">Admin overview</h2>
          <div className="grid gap-4 md:grid-cols-3">
            {[
              ["Active users", adminUsers],
              ["Cards across all users", adminCards._sum.quantity ?? 0],
              ["Currently open trades", adminOpenTrades],
            ].map(([label, value]) => (
              <div
                key={String(label)}
                className="rounded border border-zinc-900 p-3"
              >
                <p className="text-sm text-zinc-400">{label}</p>
                <p className="text-2xl font-bold">{String(value)}</p>
              </div>
            ))}
          </div>
        </section>
      ) : null}
    </main>
  );
}
