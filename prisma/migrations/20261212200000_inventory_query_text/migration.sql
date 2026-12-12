BEGIN;
CREATE TABLE "CardQueryText" (
  id BIGSERIAL PRIMARY KEY,
  "cardId" TEXT NOT NULL REFERENCES "Card"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  field TEXT NOT NULL,
  value TEXT NOT NULL
);

-- Keep individual values separate so a match cannot span two faces or languages.
CREATE FUNCTION inventory_query_values(c "Card")
RETURNS TABLE(field text, value text) LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  WITH RECURSIVE faces AS (
    SELECT f FROM jsonb_array_elements(CASE
      WHEN jsonb_typeof(c."cardFaces") = 'array' THEN c."cardFaces"
      WHEN jsonb_typeof(c."rawScryfallJson"->'card_faces') = 'array' THEN c."rawScryfallJson"->'card_faces'
      ELSE '[]'::jsonb END) AS parts(f)
  ), roots(k,v) AS (
    VALUES ('name', to_jsonb(c.name)), ('name', to_jsonb(c."printedName")),
      ('type', to_jsonb(c."typeLine")), ('type', to_jsonb(c."printedTypeLine")),
      ('oracle', to_jsonb(c."oracleText")), ('oracle', to_jsonb(c."printedText")),
      ('oracle', c."rawScryfallJson"->'oracle_text'), ('flavor', c."rawScryfallJson"->'flavor_text')
    UNION ALL
    SELECT k, v FROM faces CROSS JOIN LATERAL (VALUES
      ('name', f->'name'),
      ('type', COALESCE(NULLIF(f->'typeLine','null'::jsonb), f->'type_line')),
      ('oracle', COALESCE(NULLIF(f->'oracleText','null'::jsonb), f->'oracle_text'))
    ) AS attrs(k,v)
  ), leaves(k,v) AS (
    SELECT k,v FROM roots
    UNION ALL
    SELECT l.k, child.v FROM leaves l CROSS JOIN LATERAL (
      SELECT value AS v FROM jsonb_each(CASE WHEN jsonb_typeof(l.v) = 'object' THEN l.v ELSE '{}'::jsonb END)
      UNION ALL
      SELECT value FROM jsonb_array_elements(CASE WHEN jsonb_typeof(l.v) = 'array' THEN l.v ELSE '[]'::jsonb END)
    ) AS child
  )
  SELECT DISTINCT k, v #>> '{}' FROM leaves WHERE jsonb_typeof(v) IN ('string','boolean','number');
$$;

CREATE FUNCTION refresh_inventory_query_text() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF ROW(NEW.name, NEW."printedName", NEW."typeLine", NEW."printedTypeLine", NEW."oracleText", NEW."printedText",
        NEW."cardFaces", NEW."rawScryfallJson"->'card_faces', NEW."rawScryfallJson"->'oracle_text', NEW."rawScryfallJson"->'flavor_text')
      IS NOT DISTINCT FROM ROW(OLD.name, OLD."printedName", OLD."typeLine", OLD."printedTypeLine", OLD."oracleText", OLD."printedText",
        OLD."cardFaces", OLD."rawScryfallJson"->'card_faces', OLD."rawScryfallJson"->'oracle_text', OLD."rawScryfallJson"->'flavor_text')
    THEN RETURN NEW; END IF;
    DELETE FROM "CardQueryText" WHERE "cardId" = NEW.id;
  END IF;
  INSERT INTO "CardQueryText" ("cardId",field,value)
    SELECT NEW.id, v.field, v.value FROM inventory_query_values(NEW) v;
  RETURN NEW;
END;
$$;

CREATE TRIGGER inventory_query_text_change
AFTER INSERT OR UPDATE OF name, "printedName", "typeLine", "printedTypeLine", "oracleText", "printedText", "cardFaces", "rawScryfallJson"
ON "Card" FOR EACH ROW EXECUTE FUNCTION refresh_inventory_query_text();

INSERT INTO "CardQueryText" ("cardId",field,value)
  SELECT c.id, v.field, v.value FROM "Card" c CROSS JOIN LATERAL inventory_query_values(c) v;
CREATE INDEX "CardQueryText_cardId_idx" ON "CardQueryText" ("cardId");
CREATE INDEX "CardQueryText_value_trgm_idx" ON "CardQueryText" USING GIN (value gin_trgm_ops);
COMMIT;
