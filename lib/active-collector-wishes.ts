import { Prisma, type CollectorWishlistItem } from "@prisma/client";

type Store = Pick<Prisma.TransactionClient, "$queryRaw">;
type Filter = { setCode?: string; cardName?: string };

// Evaluate saved preferences against positive English stock in this owner's
// collection. Two-sided application printings use the same complete source
// pair rule as Collector. Independent faces do not stand for a catalog pair.
function activeWishes(ownerUserId: string, filter: Filter) {
  return Prisma.sql`WITH wishes AS MATERIALIZED (
    SELECT w.*, CASE WHEN w.mode = 'variants' AND w."targetKey" ~* ':(nonfoil|foil|etched)$'
      THEN regexp_replace(w."targetKey", ':(nonfoil|foil|etched)$', '', 'i') END AS printing
    FROM "CollectorWishlistItem" w WHERE w."ownerUserId" = ${ownerUserId}
      ${filter.setCode === undefined ? Prisma.empty : Prisma.sql`AND w."setCode" = ${filter.setCode}`}
      ${filter.cardName === undefined ? Prisma.empty : Prisma.sql`AND lower(w."cardName") = lower(${filter.cardName})`}
  ), targets AS MATERIALIZED (
    SELECT w.*, CASE WHEN w.mode = 'grouped' AND w."targetKey" NOT LIKE 'name:%' THEN 'oracle:' || w."targetKey"
      WHEN c."oracleId" IS NOT NULL THEN 'oracle:' || c."oracleId" ELSE 'name:' || lower(w."cardName") END AS identity
    FROM wishes w LEFT JOIN "Card" c ON c."scryfallId" = w.printing
  ), stock AS MATERIALIZED (
    SELECT DISTINCT i."cardId", lower(i."foilStatus"::text) AS finish FROM "InventoryItem" i
    JOIN "User" u ON u."playerId" = i."currentOwnerId"
    WHERE u.id = ${ownerUserId} AND i.quantity > 0 AND lower(i.language) = 'en' AND EXISTS (SELECT FROM wishes)
  ), canonical AS (
    SELECT s."cardId", s.finish FROM stock s JOIN "Card" c ON c.id = s."cardId" WHERE c."scryfallId" IS NOT NULL
    UNION ALL
    SELECT pair.id, s.finish FROM stock s JOIN "Card" c ON c.id = s."cardId" AND c."scryfallId" IS NULL
    CROSS JOIN LATERAL (SELECT min(f."sourceCardId") AS id FROM "ApplicationCardFace" f
      WHERE f."cardId" = c.id HAVING count(DISTINCT f."sourceCardId") = 1 AND count(DISTINCT f."sourceFace") = 2) pair
  ), owned AS MATERIALIZED (
    SELECT DISTINCT k.identity, c."scryfallId", c."setCode", c."collectorNumber", s.finish
    FROM canonical s JOIN "Card" c ON c.id = s."cardId"
    CROSS JOIN LATERAL (VALUES ('name:' || lower(c.name)), ('oracle:' || c."oracleId")) k(identity)
    WHERE k.identity IS NOT NULL AND c."scryfallId" IS NOT NULL AND c.digital IS NOT TRUE
      AND (c.lang IS NULL OR lower(c.lang) = 'en')
  ), missing AS MATERIALIZED (
    SELECT t.* FROM targets t WHERE NOT EXISTS (
      SELECT FROM owned o WHERE o.identity = t.identity
        AND (t."allowOtherFinishes" OR o.finish = lower(t."preferredFinish"))
        AND (o."setCode" = t."setCode" AND (t.mode = 'grouped' OR o."scryfallId" = t.printing
          OR (t.printing IS NULL AND o."collectorNumber" = t."collectorNumber"))
          OR t."allowOtherSets" AND o."setCode" <> t."setCode")
    )
  ), active AS (
    SELECT m.* FROM missing m WHERE m.mode <> 'grouped' OR NOT EXISTS (
      SELECT FROM missing v WHERE v.mode = 'variants' AND v."setCode" = m."setCode"
        AND (v.identity = m.identity OR ((v.identity LIKE 'name:%' OR m.identity LIKE 'name:%')
          AND lower(v."cardName") = lower(m."cardName")))
        AND (m."allowOtherFinishes" OR lower(v."preferredFinish") = lower(m."preferredFinish"))
    )
  )`;
}

export async function countActiveCollectorWishes(db: Store, ownerUserId: string, filter: Filter = {}) {
  const [row] = await db.$queryRaw<{ count: bigint }[]>`${activeWishes(ownerUserId, filter)} SELECT count(*) FROM active`;
  return Number(row.count);
}

export async function listActiveCollectorWishes(db: Store, ownerUserId: string,
  options: Filter & { byId?: boolean; afterId?: string; take?: number; skip?: number } = {}) {
  return db.$queryRaw<CollectorWishlistItem[]>`${activeWishes(ownerUserId, options)}
    SELECT id, "ownerUserId", "cardName", "setCode", mode, "targetKey", "collectorNumber", "preferredFinish",
      "allowOtherSets", "allowOtherFinishes", "createdAt", "updatedAt" FROM active
    ${options.afterId ? Prisma.sql`WHERE id > ${options.afterId}` : Prisma.empty}
    ORDER BY ${options.byId ? Prisma.sql`id` : Prisma.sql`"createdAt" DESC, id DESC`}
    ${options.take === undefined ? Prisma.empty : Prisma.sql`LIMIT ${options.take}`}
    ${options.skip ? Prisma.sql`OFFSET ${options.skip}` : Prisma.empty}`;
}
