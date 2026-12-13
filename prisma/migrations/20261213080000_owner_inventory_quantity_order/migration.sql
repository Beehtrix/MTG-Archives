-- Match a quantity sort in either direction with ascending printing and finish ties.
DO $$
BEGIN
  IF to_regcollation('inventory_natural_order') IS NOT NULL THEN
    CREATE INDEX inventory_page_quantity_asc ON inventory_page_printing
      (owner_id, copies, card_id COLLATE inventory_natural_order, finish_order, card_id) WHERE indexable;
    CREATE INDEX inventory_page_quantity_desc ON inventory_page_printing
      (owner_id, copies DESC, card_id COLLATE inventory_natural_order, finish_order, card_id) WHERE indexable;
  END IF;
END $$;
