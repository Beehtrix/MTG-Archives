-- Keep the searchable text in sync for historical rows, catalog refreshes
-- and locally created face pairs. No provider fetch or separate backfill job.
CREATE FUNCTION archive_card_search_text(card_name text, faces jsonb)
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT regexp_replace(normalize(lower(concat_name), NFD), U&'[\0300-\036f]', '', 'g')
  FROM (SELECT card_name || coalesce((
    SELECT ' / ' || string_agg(face->>'name', ' / ' ORDER BY ordinal)
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(faces) = 'array' THEN faces ELSE '[]'::jsonb END)
      WITH ORDINALITY AS elements(face, ordinal)
  ), '') AS concat_name) names;
$$;

ALTER TABLE "Card" ADD COLUMN "searchName" text
  GENERATED ALWAYS AS (archive_card_search_text(name, "cardFaces")) STORED;
CREATE INDEX "Card_searchName_trgm_idx" ON "Card" USING gin ("searchName" gin_trgm_ops);
