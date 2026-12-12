-- The preceding migration committed the write guard. Readers and writers can
-- continue while this migration checks earlier rows.
DO $$
BEGIN
  IF EXISTS (SELECT FROM "InventoryItem" WHERE quantity < 0) THEN
    RAISE WARNING 'Inventory quantity validation deferred. New writes are protected.'
      USING HINT = 'Review every legacy discrepancy with SELECT id, quantity FROM "InventoryItem" WHERE quantity < 0 ORDER BY id.';
  ELSE
    ALTER TABLE "InventoryItem" VALIDATE CONSTRAINT "InventoryItem_quantity_nonnegative";
  END IF;
END $$;
