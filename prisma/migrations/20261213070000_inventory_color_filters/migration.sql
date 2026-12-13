BEGIN;

-- Match effectiveCardColors and normalizeColorArray for normal arrays and
-- legacy strings. -1 delegates uncommon representations to the existing reader.
CREATE FUNCTION inventory_filter_color_mask(input_value jsonb, expand_identity boolean)
RETURNS smallint LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  tokens text[];
  token text;
  letters text := '';
BEGIN
  CASE jsonb_typeof(input_value)
    WHEN 'string' THEN
      token := input_value #>> '{}';
      IF octet_length(token) <> length(token) THEN RETURN -1; END IF;
      tokens := regexp_split_to_array(translate(token, $strip$[]"'$strip$, ''), '[,[:space:]]+' COLLATE "C");
    WHEN 'array' THEN
      IF EXISTS (SELECT FROM jsonb_array_elements(input_value) e WHERE jsonb_typeof(e) <> 'string') THEN RETURN -1; END IF;
      tokens := ARRAY(SELECT jsonb_array_elements_text(input_value));
    ELSE RETURN 0;
  END CASE;
  FOREACH token IN ARRAY tokens LOOP
    IF octet_length(token) <> length(token) THEN RETURN -1; END IF;
    token := upper(token COLLATE "C");
    IF token IN ('W','U','B','R','G') OR (expand_identity AND strpos(token,' ') = 0) THEN
      letters := letters || token;
    END IF;
  END LOOP;
  RETURN (strpos(letters,'W') > 0)::int + 2 * (strpos(letters,'U') > 0)::int
       + 4 * (strpos(letters,'B') > 0)::int + 8 * (strpos(letters,'R') > 0)::int
       + 16 * (strpos(letters,'G') > 0)::int;
END $$;

CREATE FUNCTION inventory_front_color_mask(colors jsonb, faces jsonb)
RETURNS smallint LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE
  mask smallint := inventory_filter_color_mask(colors, false);
  front_face jsonb := faces -> 0;
BEGIN
  IF mask <> 0 OR front_face IS NULL THEN RETURN mask; END IF;
  mask := inventory_filter_color_mask(front_face -> 'colors', false);
  IF mask <> 0 THEN RETURN mask; END IF;
  RETURN inventory_filter_color_mask(coalesce(nullif(front_face -> 'colorIndicator','null'::jsonb),
                                              front_face -> 'color_indicator'), false);
END $$;

ALTER TABLE "Card"
  ADD COLUMN "inventoryColorMask" smallint GENERATED ALWAYS AS (inventory_front_color_mask(colors, "cardFaces")) STORED,
  ADD COLUMN "inventoryIdentityMask" smallint GENERATED ALWAYS AS (inventory_filter_color_mask("colorIdentity", true)) STORED;
CREATE INDEX "Card_inventoryColorMask_idx" ON "Card" ("inventoryColorMask");
CREATE INDEX "Card_inventoryIdentityMask_idx" ON "Card" ("inventoryIdentityMask");
ANALYZE "Card" ("inventoryColorMask", "inventoryIdentityMask");
COMMIT;
