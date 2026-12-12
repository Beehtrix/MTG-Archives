CREATE TABLE "InitialAdminProvisioning" (
    "id" INTEGER PRIMARY KEY CHECK ("id" = 1)
);

-- Existing accounts establish that this installation has already been provisioned.
INSERT INTO "InitialAdminProvisioning" ("id")
SELECT 1 WHERE EXISTS (SELECT 1 FROM "User");
