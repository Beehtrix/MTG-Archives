import { Prisma } from "@prisma/client";

export type CollectionValueRow = {
  id: string;
  label: string;
  quantity: number;
  value: number;
  missingPriceQuantity: number;
};

type GroupValue = CollectionValueRow & { isDeck: boolean };
type Holding = { mtgjsonUuid: string; finish: string; quantity: number; setCode: string | null };

export async function getCollectionValueSummary(
  db: Prisma.TransactionClient, ownerId: string | null, provider = "scryfall",
) {
  const rows = ownerId ? await db.$queryRaw<GroupValue[]>`
    WITH lots AS MATERIALIZED (
      SELECT i."cardId", i."locationId", CASE i."foilStatus" WHEN 'FOIL' THEN 'foil'
        WHEN 'ETCHED' THEN 'etched' ELSE 'normal' END AS finish, sum(i.quantity) AS quantity
      FROM "InventoryItem" i WHERE i."currentOwnerId" = ${ownerId} AND i.quantity > 0
      GROUP BY i."cardId", i."locationId", i."foilStatus"
    ), prices AS MATERIALIZED (
      SELECT h."cardId", h.finish, selected.amount
      FROM (SELECT DISTINCT "cardId", finish FROM lots) h JOIN "Card" c ON c.id = h."cardId"
      LEFT JOIN LATERAL (
        SELECT candidate::numeric AS amount FROM (
          SELECT 1 AS preference, '' AS source, 0 AS kind,
            c.prices->>(CASE h.finish WHEN 'foil' THEN 'usd_foil' WHEN 'etched' THEN 'usd_etched' ELSE 'usd' END) AS candidate
          UNION ALL
          SELECT CASE WHEN p.key = ${provider} THEN 0 ELSE 2 END, p.key, t.rank,
            COALESCE(q.quote->>'amount', q.quote #>> '{}')
          FROM jsonb_each(CASE WHEN jsonb_typeof(c.prices->'mtgjson') = 'object'
            THEN c.prices->'mtgjson' ELSE '{}'::jsonb END) p
          CROSS JOIN (VALUES ('retail',1),('market',2),('low',3)) t(kind,rank)
          CROSS JOIN LATERAL (SELECT p.value->h.finish->t.kind->'USD' AS quote) q
          WHERE ${provider} <> 'scryfall'
        ) candidates
        WHERE candidate IS NOT NULL AND pg_input_is_valid(candidate,'numeric')
          AND lower(trim(candidate)) NOT IN ('nan','infinity','+infinity','-infinity','inf','+inf','-inf')
        ORDER BY preference, source, kind LIMIT 1
      ) selected ON true
    )
    SELECT l."deckId" IS NOT NULL AS "isDeck",
      COALESCE(l."deckId",l.id,'unassigned') AS id, COALESCE(d.name,l.name,'Unassigned') AS label,
      sum(i.quantity)::float8 AS quantity, COALESCE(sum(i.quantity*p.amount),0)::float8 AS value,
      COALESCE(sum(i.quantity) FILTER (WHERE p.amount IS NULL),0)::float8 AS "missingPriceQuantity"
    FROM lots i JOIN prices p USING ("cardId",finish)
    LEFT JOIN "InventoryLocation" l ON l.id = i."locationId" LEFT JOIN "Deck" d ON d.id = l."deckId"
    GROUP BY l."deckId",l.id,d.name,l.name` : [];
  rows.sort((a,b) => b.value - a.value || a.label.localeCompare(b.label));
  return {
    totalQuantity: rows.reduce((sum,row) => sum + row.quantity,0),
    totalValue: rows.reduce((sum,row) => sum + row.value,0),
    missingPriceQuantity: rows.reduce((sum,row) => sum + row.missingPriceQuantity,0),
    locationRows: rows.filter(row => !row.isDeck),
    deckRows: rows.filter(row => row.isDeck),
  };
}

/** The historical pricing database needs only quantities for matching UUIDs and finishes. */
export async function getOwnedPriceScope(db: Prisma.TransactionClient, ownerId: string | null, filters: {
  finish?: string; set: string; name: string; uppercaseLabels: boolean;
}) {
  if (!ownerId) return {ownedCards: [], setOptions: []};
  const requested = filters.finish?.trim();
  const finish = requested && /^[a-zA-Z0-9_-]+$/.test(requested) ? requested : "normal";
  const sets = await db.$queryRaw<{value:string; label:string}[]>`
    SELECT upper(c."setCode") AS value, min(c."setCode") AS label
    FROM "InventoryItem" i JOIN "Card" c ON c.id=i."cardId"
    WHERE i."currentOwnerId"=${ownerId} AND i.quantity>0 AND c."setCode" <> ''
    GROUP BY upper(c."setCode") ORDER BY value`;
  const ownedCards = await db.$queryRaw<Holding[]>`
    SELECT c."mtgjsonUuid", ${finish}::text AS finish, min(c."setCode") AS "setCode", sum(i.quantity)::float8 AS quantity
    FROM "InventoryItem" i JOIN "Card" c ON c.id=i."cardId"
    WHERE i."currentOwnerId"=${ownerId} AND i.quantity>0 AND c."mtgjsonUuid" IS NOT NULL
      AND CASE i."foilStatus" WHEN 'FOIL' THEN 'foil' WHEN 'ETCHED' THEN 'etched' ELSE 'normal' END = ${finish}
      ${filters.set ? Prisma.sql`AND upper(c."setCode")=${filters.set}` : Prisma.empty}
      ${filters.name ? Prisma.sql`AND strpos(lower(c.name),lower(${filters.name}))>0` : Prisma.empty}
    GROUP BY c."mtgjsonUuid"`;
  return {ownedCards, setOptions: sets.map(set => ({value:set.value,label:filters.uppercaseLabels ? set.value : set.label}))};
}
