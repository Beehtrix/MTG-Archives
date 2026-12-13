BEGIN;

-- These are derived from positive Inventory lots. A page can use them only
-- when its catalog generation is current and its owner has no pending keys.
CREATE TABLE inventory_page_catalog (
  singleton boolean PRIMARY KEY CHECK (singleton),
  generation bigint NOT NULL
);

CREATE TABLE inventory_page_owner (
  owner_id text PRIMARY KEY REFERENCES "Player"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  generation bigint NOT NULL, copies bigint NOT NULL, groups bigint NOT NULL
);
CREATE TABLE inventory_page_printing (
  owner_id text NOT NULL REFERENCES inventory_page_owner(owner_id) ON DELETE CASCADE ON UPDATE CASCADE,
  card_id text NOT NULL, finish "FoilStatus" NOT NULL, name text NOT NULL,
  copies bigint NOT NULL, lots bigint NOT NULL,
  finish_order smallint GENERATED ALWAYS AS
    (CASE finish WHEN 'ETCHED' THEN 0 WHEN 'FOIL' THEN 1 ELSE 2 END) STORED,
  -- Leave unusually long catalog strings to the live reader. They must still
  -- be valid inputs to Inventory writes and database upgrades.
  indexable boolean GENERATED ALWAYS AS
    (octet_length(owner_id) + 2 * octet_length(card_id) + octet_length(name) <= 1900) STORED,
  PRIMARY KEY (owner_id, card_id, finish)
);
CREATE INDEX inventory_page_large_keys ON inventory_page_printing(owner_id) WHERE NOT indexable;
DO $$
BEGIN
  IF to_regcollation('inventory_natural_order') IS NOT NULL THEN
    CREATE INDEX inventory_page_name_asc ON inventory_page_printing
      (owner_id, name COLLATE inventory_natural_order, card_id COLLATE inventory_natural_order, finish_order, card_id) WHERE indexable;
    CREATE INDEX inventory_page_name_desc ON inventory_page_printing
      (owner_id, name COLLATE inventory_natural_order DESC, card_id COLLATE inventory_natural_order, finish_order, card_id) WHERE indexable;
  END IF;
END $$;

CREATE TABLE inventory_page_dirty (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  owner_id text NOT NULL REFERENCES "Player"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  card_id text NOT NULL
);
CREATE INDEX inventory_page_dirty_keys ON inventory_page_dirty(owner_id, card_id);

-- One marker per changed printing in a statement. Replace visible older
-- markers while skipping those locked by a reader or another stock writer.
-- A transaction always publishes its own marker, even when it skips a lock.
CREATE FUNCTION inventory_page_mark_lots() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE changes text;
BEGIN
  IF TG_OP = 'INSERT' THEN
    changes := 'SELECT DISTINCT "currentOwnerId" AS owner_id, "cardId" AS card_id FROM new_lots WHERE quantity > 0';
  ELSIF TG_OP = 'DELETE' THEN
    changes := 'SELECT DISTINCT "currentOwnerId" AS owner_id, "cardId" AS card_id FROM old_lots WHERE quantity > 0';
  ELSE
    changes := 'SELECT DISTINCT owner_id, card_id FROM (
      SELECT owner_id, card_id, finish FROM (
        SELECT "currentOwnerId" AS owner_id, "cardId" AS card_id, "foilStatus" AS finish, quantity::bigint AS copies, 1 AS lots FROM new_lots WHERE quantity > 0
        UNION ALL
        SELECT "currentOwnerId", "cardId", "foilStatus", -quantity::bigint, -1 FROM old_lots WHERE quantity > 0
      ) deltas GROUP BY owner_id, card_id, finish HAVING sum(copies) <> 0 OR sum(lots) <> 0
    ) changed_finishes';
  END IF;
  EXECUTE 'WITH changed AS MATERIALIZED (' || changes || '),
    replaceable AS MATERIALIZED (
      SELECT d.id FROM inventory_page_dirty d JOIN changed USING (owner_id,card_id)
      FOR UPDATE OF d SKIP LOCKED
    ), retired AS (DELETE FROM inventory_page_dirty d USING replaceable r WHERE d.id=r.id)
    INSERT INTO inventory_page_dirty(owner_id,card_id)
    SELECT owner_id,card_id FROM changed JOIN "Player" p ON p.id=changed.owner_id';
  RETURN NULL;
END $$;
CREATE TRIGGER inventory_page_lots_insert AFTER INSERT ON "InventoryItem"
  REFERENCING NEW TABLE AS new_lots FOR EACH STATEMENT EXECUTE FUNCTION inventory_page_mark_lots();
CREATE TRIGGER inventory_page_lots_update AFTER UPDATE ON "InventoryItem"
  REFERENCING OLD TABLE AS old_lots NEW TABLE AS new_lots FOR EACH STATEMENT EXECUTE FUNCTION inventory_page_mark_lots();
CREATE TRIGGER inventory_page_lots_delete AFTER DELETE ON "InventoryItem"
  REFERENCING OLD TABLE AS old_lots FOR EACH STATEMENT EXECUTE FUNCTION inventory_page_mark_lots();

CREATE FUNCTION inventory_page_invalidate_catalog() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO inventory_page_catalog VALUES (true,1)
    ON CONFLICT (singleton) DO UPDATE SET generation=inventory_page_catalog.generation+1;
  RETURN NULL;
END $$;
CREATE TRIGGER inventory_page_card_rename AFTER UPDATE OF name ON "Card"
  FOR EACH ROW WHEN (OLD.name IS DISTINCT FROM NEW.name) EXECUTE FUNCTION inventory_page_invalidate_catalog();
CREATE TRIGGER inventory_page_lots_truncate AFTER TRUNCATE ON "InventoryItem"
  FOR EACH STATEMENT EXECUTE FUNCTION inventory_page_invalidate_catalog();

CREATE FUNCTION inventory_page_refresh(target text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  epoch bigint;
  saved_epoch bigint;
  changed text[];
  full_refresh boolean;
  old_copies bigint; old_groups bigint; new_copies bigint; new_groups bigint;
BEGIN
  SELECT coalesce((SELECT generation FROM inventory_page_catalog WHERE singleton),0),
    (SELECT generation FROM inventory_page_owner WHERE owner_id=target) INTO epoch,saved_epoch;
  IF saved_epoch=epoch AND NOT EXISTS (SELECT FROM inventory_page_dirty WHERE owner_id=target) THEN RETURN; END IF;
  -- A competing reader or read-only transaction can always use the live SQL
  -- reader. The page query checks both validity conditions in its own snapshot.
  IF current_setting('transaction_read_only')='on' OR
     NOT pg_try_advisory_xact_lock(hashtextextended('inventory-page:'||target,0)) THEN RETURN; END IF;
  SELECT coalesce((SELECT generation FROM inventory_page_catalog WHERE singleton),0),
    (SELECT generation FROM inventory_page_owner WHERE owner_id=target) INTO epoch,saved_epoch;
  full_refresh := saved_epoch IS DISTINCT FROM epoch;
  WITH claim AS MATERIALIZED (
    SELECT id FROM inventory_page_dirty WHERE owner_id=target FOR UPDATE SKIP LOCKED
  ), removed AS (
    DELETE FROM inventory_page_dirty d USING claim WHERE d.id=claim.id RETURNING d.card_id
  ) SELECT array_agg(DISTINCT card_id) INTO changed FROM removed;
  IF NOT full_refresh AND changed IS NULL THEN RETURN; END IF;
  IF saved_epoch IS NULL THEN
    INSERT INTO inventory_page_owner SELECT id, epoch, 0, 0 FROM "Player" WHERE id=target;
    IF NOT FOUND THEN RETURN; END IF;
  END IF;
  WITH removed AS (
    DELETE FROM inventory_page_printing WHERE owner_id=target AND (full_refresh OR card_id=ANY(changed))
    RETURNING copies
  ) SELECT coalesce(sum(copies),0),count(*) INTO old_copies,old_groups FROM removed;
  WITH inserted AS (
    INSERT INTO inventory_page_printing(owner_id,card_id,finish,name,copies,lots)
    SELECT target,i."cardId",i."foilStatus",c.name,sum(i.quantity),count(*)
    FROM "InventoryItem" i JOIN "Card" c ON c.id=i."cardId"
    WHERE i."currentOwnerId"=target AND i.quantity>0 AND (full_refresh OR i."cardId"=ANY(changed))
    GROUP BY i."cardId",i."foilStatus",c.name RETURNING copies
  ) SELECT coalesce(sum(copies),0),count(*) INTO new_copies,new_groups FROM inserted;
  UPDATE inventory_page_owner SET generation=epoch,copies=copies-old_copies+new_copies,
    groups=groups-old_groups+new_groups WHERE owner_id=target;
END $$;

-- Install the index for existing stock before serving the first upgraded
-- request. DDL on the two source tables fences concurrent writes until commit.
INSERT INTO inventory_page_owner
  SELECT DISTINCT "currentOwnerId",0,0,0 FROM "InventoryItem" WHERE quantity>0;
INSERT INTO inventory_page_printing(owner_id,card_id,finish,name,copies,lots)
  SELECT i."currentOwnerId",i."cardId",i."foilStatus",c.name,sum(i.quantity),count(*)
  FROM "InventoryItem" i JOIN "Card" c ON c.id=i."cardId" WHERE i.quantity>0
  GROUP BY i."currentOwnerId",i."cardId",i."foilStatus",c.name;
UPDATE inventory_page_owner o SET copies=t.copies,groups=t.groups
FROM (SELECT owner_id,sum(copies) AS copies,count(*) AS groups FROM inventory_page_printing GROUP BY owner_id) t
WHERE o.owner_id=t.owner_id;
-- Plan the first upgraded page against the newly backfilled owner and printing
-- counts, before autovacuum has had a chance to collect their statistics.
ANALYZE inventory_page_owner;
ANALYZE inventory_page_printing;
COMMIT;
