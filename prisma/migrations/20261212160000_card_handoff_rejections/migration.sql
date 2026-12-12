CREATE TABLE "CardHandoffRejection" (
  "actorUserId" TEXT NOT NULL REFERENCES "User"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  "requestId" TEXT NOT NULL,
  "requestHash" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY ("actorUserId", "requestId")
);

-- Surface season integrity refusals as check violations, keeping operational
-- failures distinguishable from a rejected inventory mutation.
CREATE OR REPLACE FUNCTION protect_league_copy() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE season_type text;
BEGIN
  SELECT t.name INTO season_type FROM "LeagueOpeningCopy" c
    JOIN "CommanderLeague" l ON l.id = c."leagueId"
    JOIN "LocationType" t ON t.id = l."seasonLocationTypeId" WHERE c."inventoryItemId" = OLD.id;
  IF NOT FOUND THEN RETURN NEW; END IF;
  IF NEW.quantity <> 1 OR NEW."originalOpenerId" IS DISTINCT FROM OLD."originalOpenerId" THEN
    RAISE EXCEPTION 'A League copy must retain its individual quantity and opener.' USING ERRCODE = '23514';
  END IF;
  IF (NEW."cardId" <> OLD."cardId" OR NEW."currentOwnerId" <> OLD."currentOwnerId")
    AND current_setting('mtg.league_copy_write', true) IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'Use season trading or an organizer printing correction for this League copy.' USING ERRCODE = '23514';
  END IF;
  IF (NEW."locationId" IS DISTINCT FROM OLD."locationId" OR NEW."currentOwnerId" <> OLD."currentOwnerId") AND NOT EXISTS (
    SELECT FROM "InventoryLocation" WHERE id = NEW."locationId" AND active AND type = season_type AND "ownerPlayerId" = NEW."currentOwnerId"
  ) THEN RAISE EXCEPTION 'Choose a personal location of the season type for this League copy.' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
