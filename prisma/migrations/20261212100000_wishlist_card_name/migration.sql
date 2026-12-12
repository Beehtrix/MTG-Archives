-- Legacy deck entries can identify a printing by name when their oracle ID is absent.
-- Normalize whitespace and Unicode case the same way as matchesDeckCardPrinting.
CREATE FUNCTION mtg_wishlist_card_name(value text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT lower(btrim(regexp_replace(value COLLATE "C",
    U&'[\0009-\000D\0020\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]+', ' ', 'g')) COLLATE "und-x-icu")
$$;
CREATE INDEX "Card_wishlist_name_idx" ON "Card" (mtg_wishlist_card_name(name));
