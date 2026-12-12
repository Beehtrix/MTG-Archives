import { browserWriteError } from "@/lib/browser-request";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth";
import { bulkReservations } from "@/lib/bulk-cleanup-service";
import { leagueInventoryItemWhere } from "@/lib/commander-league-inventory";
import { leagueInventoryScope } from "@/lib/league-inventory-scope";
import { prisma } from "@/lib/prisma";
import { ordinaryTradeStock } from "@/lib/trade-inventory";

const requestSchema = z.object({
  ids: z.array(z.string().min(1).max(150)).min(1).max(200),
  scope: z.enum(["personal", "season", "pool"]),
  leagueId: z.string().min(1).max(150).optional(),
}).strict();

export async function POST(request: Request) {
  const requestError = browserWriteError(request, true);
  if (requestError) return requestError;
  const user = await getCurrentUser();
  if (!user) return Response.json({ error: "Sign in to view stock." }, { status: 401 });
  const parsed = requestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "Invalid printing list." }, { status: 400 });
  const { scope, ids, leagueId } = parsed.data;
  let where: Prisma.InventoryItemWhereInput = {
    ...ordinaryTradeStock, currentOwnerId: user.playerId ?? "",
  };
  if (scope !== "personal") {
    if (!leagueId) return Response.json({ error: "League required." }, { status: 400 });
    if (scope === "season") {
      const season = await leagueInventoryScope(leagueId, user.id);
      if (!season) return Response.json({ error: "Season membership required." }, { status: 403 });
      where = { AND: [season.where, { currentOwnerId: user.playerId ?? "" }] };
    } else {
      const member = await prisma.commanderLeagueMember.findUnique({
        where: { leagueId_userId: { leagueId, userId: user.id } }, select: { active: true },
      });
      if (!member?.active) return Response.json({ error: "League membership required." }, { status: 403 });
      where = leagueInventoryItemWhere(leagueId);
    }
  }

  const counts = await prisma.$transaction(async tx => {
    const items = await tx.inventoryItem.findMany({
      where: { AND: [where, { cardId: { in: ids }, quantity: { gt: 0 } }] },
      select: { id: true, cardId: true, currentOwnerId: true, quantity: true,
        location: { select: { kind: true, active: true, ownerPlayerId: true } } },
    });
    const reservations = await bulkReservations(tx, items.map(item => item.id));
    const totals = new Map<string, { owned: number; available: number }>();
    for (const item of items) {
      const total = totals.get(item.cardId) ?? { owned: 0, available: 0 };
      total.owned += item.quantity;
      if (!item.location || (item.location.kind === "NORMAL" && item.location.active &&
        (scope === "pool" || item.location.ownerPlayerId === item.currentOwnerId))) {
        total.available += Math.max(0, item.quantity - (reservations.get(item.id) ?? 0));
      }
      totals.set(item.cardId, total);
    }
    return Object.fromEntries(totals);
  }, { isolationLevel: "RepeatableRead" });
  return Response.json(counts, { headers: { "Cache-Control": "private, no-store" } });
}
