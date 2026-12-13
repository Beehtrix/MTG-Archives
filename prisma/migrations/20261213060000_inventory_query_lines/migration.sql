BEGIN;
-- Serialize the backfill with source edits that refresh a card's search rows.
LOCK TABLE "Card" IN SHARE ROW EXCLUSIVE MODE;

CREATE FUNCTION inventory_query_lines(original text) RETURNS SETOF text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT DISTINCT line FROM unnest(string_to_array(original, E'\n')) line
  WHERE strpos(original, E'\n') > 0 AND line <> '';
$$;

CREATE OR REPLACE FUNCTION refresh_inventory_query_text() RETURNS trigger LANGUAGE plpgsql AS $$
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
  -- Read the just-written values by card ID. Keeping line expansion out of
  -- the recursive extraction plan avoids compiling that larger plan per card.
  INSERT INTO "CardQueryText" ("cardId",field,value)
    SELECT DISTINCT NEW.id, t.field || ':line', line
    FROM "CardQueryText" t CROSS JOIN LATERAL inventory_query_lines(t.value) line
    WHERE t."cardId" = NEW.id AND strpos(t.value, E'\n') > 0;
  RETURN NEW;
END;
$$;

INSERT INTO "CardQueryText" ("cardId", field, value)
  SELECT DISTINCT t."cardId", t.field || ':line', line
  FROM "CardQueryText" t CROSS JOIN LATERAL inventory_query_lines(t.value) line
  WHERE strpos(t.value, E'\n') > 0;

COMMIT;
