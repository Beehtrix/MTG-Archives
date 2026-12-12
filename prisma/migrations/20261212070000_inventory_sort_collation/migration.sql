-- Match the application's case- and accent-insensitive numeric text ordering.
-- PostgreSQL installations without ICU keep the existing application sort.
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_collation WHERE collprovider = 'i') THEN
    CREATE COLLATION "inventory_natural_order"
      (provider = icu, locale = 'en-u-kn-true-ks-level1', deterministic = false);
  END IF;
END $$;
