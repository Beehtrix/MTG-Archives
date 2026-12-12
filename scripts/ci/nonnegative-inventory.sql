\set ON_ERROR_STOP on

DO $$
BEGIN
  IF current_database() NOT IN ('stock_quantity_1106_fixture', 'inventory_delete_fixture') THEN
    RAISE EXCEPTION 'Expected a dedicated quantity fixture database';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_constraint WHERE conrelid = 'public."InventoryItem"'::regclass
      AND conname = 'InventoryItem_quantity_nonnegative' AND convalidated) THEN
    RAISE EXCEPTION 'Clean migrated inventory must have a validated quantity guard';
  END IF;
END $$;

-- Shadow the installed table only in this psql session. These two migrations
-- must handle an older table that already contains discrepancies.
CREATE TEMP TABLE "InventoryItem" (id text PRIMARY KEY, quantity int NOT NULL);
INSERT INTO "InventoryItem" VALUES ('legacy', -2), ('ordinary', 5), ('zero', 0);
\ir ../../prisma/migrations/20261212063000_nonnegative_stock/migration.sql
\ir ../../prisma/migrations/20261212063100_validate_nonnegative_stock/migration.sql

DO $$
DECLARE
  rejected_by text;
BEGIN
  IF (SELECT quantity FROM "InventoryItem" WHERE id='legacy') IS DISTINCT FROM -2
      OR EXISTS (SELECT FROM pg_constraint WHERE conrelid = 'pg_temp."InventoryItem"'::regclass
          AND conname = 'InventoryItem_quantity_nonnegative' AND convalidated) THEN
    RAISE EXCEPTION 'Historical discrepancy must remain available for review';
  END IF;
  BEGIN
    UPDATE "InventoryItem" SET quantity = 4 WHERE id='ordinary';
    INSERT INTO "InventoryItem" VALUES ('new', -1);
    RAISE EXCEPTION 'New negative stock was accepted';
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS rejected_by = CONSTRAINT_NAME;
    IF rejected_by <> 'InventoryItem_quantity_nonnegative' THEN RAISE; END IF;
  END;
  IF (SELECT quantity FROM "InventoryItem" WHERE id='ordinary') IS DISTINCT FROM 5
      OR EXISTS (SELECT FROM "InventoryItem" WHERE id='new') THEN
    RAISE EXCEPTION 'Rejected insert failed to roll back its earlier stock change';
  END IF;
  BEGIN
    UPDATE "InventoryItem" SET quantity = quantity - 6 WHERE id='ordinary';
    RAISE EXCEPTION 'Decrement below zero was accepted';
  EXCEPTION WHEN check_violation THEN
    GET STACKED DIAGNOSTICS rejected_by = CONSTRAINT_NAME;
    IF rejected_by <> 'InventoryItem_quantity_nonnegative' THEN RAISE; END IF;
  END;
END $$;

UPDATE "InventoryItem" SET quantity = 0 WHERE id='ordinary';
-- Simulates an explicit, separately authorized correction to the fixture.
UPDATE "InventoryItem" SET quantity = 2 WHERE id='legacy';
ALTER TABLE "InventoryItem" VALIDATE CONSTRAINT "InventoryItem_quantity_nonnegative";
DO $$
BEGIN
  IF (SELECT count(*) FROM "InventoryItem" WHERE quantity = 0) <> 2 OR NOT EXISTS (
      SELECT FROM pg_constraint WHERE conrelid = 'pg_temp."InventoryItem"'::regclass
        AND conname = 'InventoryItem_quantity_nonnegative' AND convalidated) THEN
    RAISE EXCEPTION 'Corrected legacy stock did not validate or zero stock was lost';
  END IF;
END $$;
