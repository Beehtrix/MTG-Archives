DO $$
DECLARE
  negative_count bigint;
  sample_ids text;
BEGIN
  SELECT count(*) INTO negative_count FROM "InventoryItem" WHERE quantity < 0;
  IF negative_count > 0 THEN
    SELECT string_agg(id, ', ' ORDER BY id) INTO sample_ids
      FROM (SELECT id FROM "InventoryItem" WHERE quantity < 0 ORDER BY id LIMIT 10) sample;
    RAISE WARNING '% negative InventoryItem row(s) require review. Example IDs: %', negative_count, sample_ids
      USING HINT = 'List all affected rows with SELECT id, quantity FROM "InventoryItem" WHERE quantity < 0 ORDER BY id. See docs/UNRAID_UPDATES.md.';
  END IF;
END $$;

-- NOT VALID protects new writes even when an installation contains older
-- discrepancies. Leave those records for reconciliation against physical stock.
ALTER TABLE "InventoryItem" ADD CONSTRAINT "InventoryItem_quantity_nonnegative"
  CHECK (quantity >= 0) NOT VALID;
