-- Same-card reversible printings have two illustrations but one game identity.
-- Preserve physical printing IDs, raw provider JSON, prices and inventory.
BEGIN;

WITH candidates AS (
  SELECT c."id", c."scryfallId",
         c."cardFaces"->0->>'name' AS face_name,
         c."cardFaces"->0->>'oracle_id' AS face_oracle
  FROM "Card" c
  WHERE c."layout" = 'reversible_card'
    AND c."scryfallId" IS NOT NULL
    AND CASE WHEN jsonb_typeof(c."cardFaces") = 'array'
             THEN jsonb_array_length(c."cardFaces") = 2 ELSE false END
    AND jsonb_typeof(c."cardFaces"->0->'name') = 'string'
    AND jsonb_typeof(c."cardFaces"->1->'name') = 'string'
    AND jsonb_typeof(c."cardFaces"->0->'oracle_id') = 'string'
    AND jsonb_typeof(c."cardFaces"->1->'oracle_id') = 'string'
    AND btrim(c."cardFaces"->0->>'name') <> ''
    AND btrim(c."cardFaces"->0->>'oracle_id') <> ''
    AND c."cardFaces"->0->>'name' = c."cardFaces"->1->>'name'
    AND c."cardFaces"->0->>'oracle_id' = c."cardFaces"->1->>'oracle_id'
    AND (c."oracleId" IS NULL OR c."oracleId" = c."cardFaces"->0->>'oracle_id')
    AND c."name" IN (
      c."cardFaces"->0->>'name',
      (c."cardFaces"->0->>'name') || ' // ' || (c."cardFaces"->0->>'name')
    )
),
updated_cards AS (
  UPDATE "Card" c
  SET "oracleId" = candidate.face_oracle, "name" = candidate.face_name
  FROM candidates candidate
  WHERE c."id" = candidate."id"
    AND (c."oracleId" IS DISTINCT FROM candidate.face_oracle
         OR c."name" IS DISTINCT FROM candidate.face_name)
  RETURNING c."id"
)
-- Deck rows duplicate catalog identity fields. Repair linked rows only when
-- their old identity is consistent with the verified printing. Historical
-- league snapshots remain immutable; don't rewrite unrelated/free-text rows.
UPDATE "DeckCard" d
SET "oracleId" = candidate.face_oracle, "cardName" = candidate.face_name
FROM candidates candidate
WHERE (d."cardId" = candidate."id"
       OR (d."cardId" IS NULL AND d."scryfallId" = candidate."scryfallId"))
  AND (d."oracleId" IS NULL OR d."oracleId" = candidate.face_oracle)
  AND d."cardName" IN (candidate.face_name, candidate.face_name || ' // ' || candidate.face_name)
  AND (d."oracleId" IS DISTINCT FROM candidate.face_oracle
       OR d."cardName" IS DISTINCT FROM candidate.face_name);

COMMIT;
