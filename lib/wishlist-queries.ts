import { Prisma, type PrismaClient } from "@prisma/client";

type Reader = Pick<PrismaClient, "$queryRaw">;

type DeckNeed = { id: string; committed: number; committedElsewhere: number };

// A deck row may match its exact printing as well as its oracle or fallback name.
// UNION counts a printing only once for each row.
export function readWishlistDeckNeeds(db: Reader, userId: string, playerId: string | null) {
  return db.$queryRaw<DeckNeed[]>(Prisma.sql`
    WITH wanted AS MATERIALIZED (
      SELECT dc.id, dc."deckId", dc."cardId", dc."oracleId", dc."cardName", dc.quantity
      FROM "Deck" d JOIN "DeckCard" dc ON dc."deckId" = d.id
      WHERE d."ownerUserId" = ${userId} AND dc."cardId" IS NOT NULL
        AND NOT EXISTS (SELECT FROM "CommanderLeagueDeck" l WHERE l."archiveDeckId" = d.id)
    ), printings AS (
      SELECT id, "cardId" FROM wanted
      UNION SELECT w.id, c.id FROM wanted w JOIN "Card" c ON c."oracleId" = w."oracleId" WHERE w."oracleId" <> ''
      UNION SELECT w.id, c.id FROM wanted w JOIN "Card" c ON mtg_wishlist_card_name(c.name) = mtg_wishlist_card_name(w."cardName")
        WHERE COALESCE(w."oracleId",'') = ''
    ), committed AS (
      SELECT i."cardId", loc."deckId", sum(i.quantity) AS quantity
      FROM (SELECT DISTINCT "cardId" FROM printings) c
      JOIN "InventoryItem" i ON i."cardId" = c."cardId" AND i."currentOwnerId" = ${playerId} AND i.quantity > 0
      JOIN "InventoryLocation" loc ON loc.id = i."locationId" AND loc."deckId" IS NOT NULL
      GROUP BY i."cardId", loc."deckId"
    )
    SELECT w.id, coalesce(sum(h.quantity) FILTER (WHERE h."deckId" = w."deckId"),0)::float8 AS committed,
      coalesce(sum(h.quantity) FILTER (WHERE h."deckId" <> w."deckId"),0)::float8 AS "committedElsewhere"
    FROM wanted w JOIN printings p ON p.id = w.id LEFT JOIN committed h ON h."cardId" = p."cardId"
    GROUP BY w.id, w."deckId", w.quantity
    HAVING w.quantity > coalesce(sum(h.quantity) FILTER (WHERE h."deckId" = w."deckId"),0)
  `);
}

type WantedPrinting = { id: string; oracle: string | null; name: string; options: boolean };
type StockGroup = {
  id: string;
  cardId: string;
  quantity: number;
  card: { id: string; oracleId: string | null; name: string; setCode: string; collectorNumber: string };
  location: { id: string; name: string; kind: string; deckId: string | null } | null;
  lots: { id: string; quantity: number }[];
};

export function readWishlistStock(db: Reader, playerId: string, wanted: WantedPrinting[]) {
  if (!wanted.length) return Promise.resolve([] as StockGroup[]);
  return db.$queryRaw<StockGroup[]>(Prisma.sql`
    WITH wanted AS MATERIALIZED (SELECT * FROM jsonb_to_recordset(${JSON.stringify(wanted)}::jsonb)
      AS w(id text, oracle text, name text, options boolean)),
    matches AS (
      SELECT id, options FROM wanted
      UNION ALL SELECT c.id, w.options FROM wanted w JOIN "Card" c ON c."oracleId" = w.oracle WHERE w.oracle <> ''
      UNION ALL SELECT c.id, w.options FROM wanted w JOIN "Card" c ON mtg_wishlist_card_name(c.name) = mtg_wishlist_card_name(w.name)
        WHERE coalesce(w.oracle,'') = ''
    ), printings AS (SELECT id, bool_or(options) AS options FROM matches GROUP BY id)
    SELECT min(i.id) AS id, c.id AS "cardId", sum(i.quantity)::float8 AS quantity,
      jsonb_build_object('id',c.id,'oracleId',c."oracleId",'name',c.name,'setCode',c."setCode",'collectorNumber',c."collectorNumber") AS card,
      CASE WHEN loc.id IS NOT NULL THEN jsonb_build_object('id',loc.id,'name',loc.name,'kind',loc.kind,'deckId',loc."deckId") END AS location,
      coalesce(jsonb_agg(jsonb_build_object('id',i.id,'quantity',i.quantity) ORDER BY i.id)
        FILTER (WHERE p.options AND loc."deckId" IS NULL AND loc.kind IS DISTINCT FROM 'DECK'), '[]') AS lots
    FROM printings p JOIN "Card" c ON c.id = p.id
    JOIN "InventoryItem" i ON i."cardId" = c.id AND i."currentOwnerId" = ${playerId} AND i.quantity > 0
    LEFT JOIN "InventoryLocation" loc ON loc.id = i."locationId"
    GROUP BY c.id, loc.id ORDER BY c.id, loc.id
  `);
}
