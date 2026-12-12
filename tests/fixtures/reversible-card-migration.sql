-- Run from any directory using psql -X -v ON_ERROR_STOP=1 -f <this file>
-- against a disposable PostgreSQL database. Temporary tables shadow public
-- tables; no application rows are required or modified.
CREATE TEMP TABLE "Card" (
  "id" text PRIMARY KEY, "scryfallId" text UNIQUE, "layout" text,
  "name" text NOT NULL, "oracleId" text, "cardFaces" jsonb,
  "prices" jsonb, "rawScryfallJson" jsonb
);
CREATE TEMP TABLE "DeckCard" (
  "id" text PRIMARY KEY, "cardId" text, "scryfallId" text,
  "cardName" text NOT NULL, "oracleId" text, "quantity" integer NOT NULL
);
INSERT INTO "Card" VALUES
  ('rev', 'print-rev', 'reversible_card', 'Sol Ring // Sol Ring', NULL,
   '[{"name":"Sol Ring","oracle_id":"oracle-sol"},{"name":"Sol Ring","oracle_id":"oracle-sol"}]', '{"usd":"3.50"}', '{"original":true}'),
  ('normal', 'print-normal', 'normal', 'Sol Ring', 'oracle-sol', NULL, NULL, NULL),
  ('split', 'print-split', 'split', 'Sol Ring // Sol Ring', NULL,
   '[{"name":"Sol Ring","oracle_id":"oracle-sol"},{"name":"Sol Ring","oracle_id":"oracle-sol"}]', NULL, NULL),
  ('conflict', 'print-conflict', 'reversible_card', 'Sol Ring // Sol Ring', NULL,
   '[{"name":"Sol Ring","oracle_id":"oracle-sol"},{"name":"Sol Ring","oracle_id":"different"}]', NULL, NULL),
  ('malformed', 'print-malformed', 'reversible_card', 'Sol Ring // Sol Ring', NULL,
   '{"name":"Sol Ring"}', NULL, NULL),
  ('existing', 'print-existing', 'reversible_card', 'Sol Ring', 'oracle-sol',
   '[{"name":"Sol Ring","oracle_id":"oracle-sol"},{"name":"Sol Ring","oracle_id":"oracle-sol"}]', NULL, NULL);
INSERT INTO "DeckCard" VALUES
  ('linked', 'rev', 'print-rev', 'Sol Ring // Sol Ring', NULL, 2),
  ('external', NULL, 'print-rev', 'Sol Ring // Sol Ring', NULL, 1),
  ('unrelated', NULL, NULL, 'Sol Ring // Sol Ring', NULL, 3),
  ('stale', 'existing', 'print-existing', 'Sol Ring // Sol Ring', NULL, 1),
  ('conflicting', 'rev', 'print-rev', 'Sol Ring // Sol Ring', 'different', 1);
\ir ../../prisma/migrations/20261211230000_reversible_card_identity/migration.sql
-- Replay should be a safe no-op.
\ir ../../prisma/migrations/20261211230000_reversible_card_identity/migration.sql
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "Card" WHERE "id" = 'rev'
    AND "name" = 'Sol Ring' AND "oracleId" = 'oracle-sol'
    AND "scryfallId" = 'print-rev' AND "prices" = '{"usd":"3.50"}'::jsonb
    AND "rawScryfallJson" = '{"original":true}'::jsonb
    AND jsonb_array_length("cardFaces") = 2) THEN
    RAISE EXCEPTION 'Reversible card was not repaired in place';
  END IF;
  IF (SELECT count(*) FROM "Card" WHERE "id" IN ('split','conflict','malformed')
    AND "oracleId" IS NULL AND "name" = 'Sol Ring // Sol Ring') <> 3 THEN
    RAISE EXCEPTION 'Unverified card identity changed';
  END IF;
  IF (SELECT count(*) FROM "DeckCard" WHERE "id" IN ('linked','external','stale')
    AND "oracleId" = 'oracle-sol' AND "cardName" = 'Sol Ring') <> 3 THEN
    RAISE EXCEPTION 'Linked deck identity did not follow catalog repair';
  END IF;
  IF (SELECT sum("quantity") FROM "DeckCard") <> 8
    OR (SELECT count(*) FROM "DeckCard") <> 5
    OR NOT EXISTS (SELECT 1 FROM "DeckCard" WHERE "id" = 'unrelated' AND "oracleId" IS NULL AND "cardName" = 'Sol Ring // Sol Ring')
    OR NOT EXISTS (SELECT 1 FROM "DeckCard" WHERE "id" = 'conflicting' AND "oracleId" = 'different' AND "cardName" = 'Sol Ring // Sol Ring') THEN
    RAISE EXCEPTION 'Deck stock or unrelated identity changed';
  END IF;
END $$;
