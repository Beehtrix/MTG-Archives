import { Prisma, type PrismaClient } from "@prisma/client";
import { cardNameContains, foldCardName } from "./card-name-search";

type Db = Pick<PrismaClient, "$queryRaw" | "card">;

export type QuickAddName = { name: string; printings: number };
export type QuickAddPrinting = {
  cardId: string;
  name: string;
  setCode: string;
  setName: string | null;
  collectorNumber: string;
  rarity: string;
  lang: string | null;
  imageUri: string | null;
  finishes: string[];
  releasedAt: string | null;
};

export const QUICK_ADD_NAME_LIMIT = 12;
export const QUICK_ADD_PRINTING_LIMIT = 400;

/**
 * Distinct paper card names for type-ahead. Uses the trigram-indexed
 * searchName column; names that start with the query come first, then shorter
 * names, so "sol r" offers Sol Ring before longer matches.
 */
export async function searchQuickAddNames(db: Db, query: string): Promise<QuickAddName[]> {
  const folded = foldCardName(query);
  if (folded.length < 2) return [];
  const escaped = cardNameContains(query).searchName.contains;
  const rows = await db.$queryRaw<{ name: string; printings: number }[]>(Prisma.sql`
    SELECT name, count(*)::int AS printings
    FROM "Card"
    WHERE "searchName" LIKE ${"%" + escaped + "%"} AND digital IS NOT TRUE
    GROUP BY name
    ORDER BY min(CASE WHEN "searchName" LIKE ${escaped + "%"} THEN 0 ELSE 1 END), length(name), name
    LIMIT ${QUICK_ADD_NAME_LIMIT}
  `);
  return rows.map((row) => ({ name: row.name, printings: Number(row.printings) }));
}

function finishList(value: Prisma.JsonValue) {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

/** Every paper printing with this exact name, newest first. */
export async function listQuickAddPrintings(db: Db, name: string): Promise<QuickAddPrinting[]> {
  const cards = await db.card.findMany({
    where: { name, OR: [{ digital: false }, { digital: null }] },
    orderBy: [{ releasedAt: "desc" }, { setCode: "asc" }, { collectorNumber: "asc" }],
    take: QUICK_ADD_PRINTING_LIMIT,
    select: {
      id: true, name: true, setCode: true, setName: true, collectorNumber: true, rarity: true,
      lang: true, imageUri: true, finishes: true, releasedAt: true,
    },
  });
  return cards.map((card) => ({
    cardId: card.id, name: card.name, setCode: card.setCode, setName: card.setName,
    collectorNumber: card.collectorNumber, rarity: card.rarity, lang: card.lang,
    imageUri: card.imageUri, finishes: finishList(card.finishes),
    releasedAt: card.releasedAt ? new Date(card.releasedAt).toISOString().slice(0, 10) : null,
  }));
}
