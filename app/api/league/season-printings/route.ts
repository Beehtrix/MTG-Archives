import { cardNameContains } from "@/lib/card-name-search";
import { NextRequest } from "next/server";
import { requireLogin } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export async function GET(request: NextRequest) {
  const user = await requireLogin();
  const params = request.nextUrl.searchParams;
  const member = await prisma.commanderLeagueMember.findFirst({
    where: {
      leagueId: params.get("leagueId") ?? "",
      userId: user.id,
      active: true,
      league: { seasonLocationTypeId: { not: null } },
    },
    select: { id: true },
  });
  if (!member) return Response.json([], { status: 403 });
  const q = (params.get("q") ?? "").trim().slice(0, 160);
  if (q.length < 2) return Response.json([]);
  const [name, set = "", number = ""] = q.split("|").map((part) => part.trim());
  const cards = await prisma.card.findMany({
    where: {
      OR: [{ digital: false }, { digital: null }],
      ...cardNameContains(name),
      ...(set ? { setCode: { equals: set, mode: "insensitive" } } : {}),
      ...(number ? { collectorNumber: number } : {}),
    },
    select: {
      id: true,
      name: true,
      setCode: true,
      collectorNumber: true,
      lang: true,
      imageUri: true,
      finishes: true,
    },
    orderBy: [
      { name: "asc" },
      { releasedAt: "desc" },
      { collectorNumber: "asc" },
      { id: "asc" },
    ],
    take: 100,
  });
  return Response.json(cards);
}
