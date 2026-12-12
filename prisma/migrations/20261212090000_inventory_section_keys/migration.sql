BEGIN;
-- Preserve the displayed spelling and historic placement, with a lookup key for
-- current occupancy and section filters. The whitespace list matches ECMAScript.
CREATE FUNCTION mtg_storage_section_key(value text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE RETURNS NULL ON NULL INPUT AS $$
  SELECT nullif(lower(btrim(regexp_replace(value COLLATE "C",
    U&'[\0009-\000D\0020\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]+', ' ', 'g')) COLLATE "und-x-icu"), '')
$$;

ALTER TABLE "InventoryItem" ADD COLUMN "locationSectionKey" text;
CREATE FUNCTION mtg_inventory_section_key_write() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."locationSectionKey" := mtg_storage_section_key(NEW."locationSection");
  RETURN NEW;
END
$$;
CREATE TRIGGER inventory_section_key_write BEFORE INSERT OR UPDATE OF "locationSection", "locationSectionKey"
  ON "InventoryItem" FOR EACH ROW EXECUTE FUNCTION mtg_inventory_section_key_write();
UPDATE "InventoryItem" SET "locationSectionKey" = mtg_storage_section_key("locationSection")
  WHERE "locationSection" IS NOT NULL;
CREATE INDEX "InventoryItem_locationId_locationSectionKey_idx" ON "InventoryItem" ("locationId","locationSectionKey");
COMMIT;
