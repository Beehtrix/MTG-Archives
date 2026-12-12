import { getAccessScope, requireLogin } from "@/lib/auth";
import { buildCsv, csvDownload } from "@/lib/list-csv";
import { prisma } from "@/lib/prisma";
import { tradeHistoryWhere, tradeVisibilityWhere } from "@/lib/trade-browse";

export async function GET(request: Request) {
  const user = await requireLogin();
  const scope = await getAccessScope(user);
  const filters = Object.fromEntries(new URL(request.url).searchParams);
  const visible = tradeVisibilityWhere(scope?.mode === "admin", user.playerId);
  const rows = await prisma.trade.findMany({
    where: tradeHistoryWhere(visible, filters),
    orderBy: [{ proposedAt: "desc" }, { id: "desc" }],
    select: {
      id: true,
      status: true,
      proposedAt: true,
      completedAt: true,
      message: true,
      proposerPlayer: { select: { displayName: true } },
      receiverPlayer: { select: { displayName: true } },
    },
  });
  return csvDownload(
    "trade-history.csv",
    buildCsv(
      [
        "Trade ID",
        "Proposer",
        "Receiver",
        "Status",
        "Proposed at",
        "Completed at",
        "Message",
      ],
      rows.map((trade) => [
        trade.id,
        trade.proposerPlayer.displayName,
        trade.receiverPlayer.displayName,
        trade.status,
        trade.proposedAt.toISOString(),
        trade.completedAt?.toISOString(),
        trade.message,
      ]),
    ),
  );
}
