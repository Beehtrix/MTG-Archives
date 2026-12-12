CREATE TABLE "LocationParentUndo" (
  "actorId" TEXT PRIMARY KEY REFERENCES "User"(id) ON DELETE CASCADE,
  token TEXT UNIQUE NOT NULL,
  "ownerId" TEXT NOT NULL REFERENCES "Player"(id) ON DELETE CASCADE,
  "locationId" TEXT NOT NULL REFERENCES "InventoryLocation"(id) ON DELETE CASCADE,
  "previousParentId" TEXT,
  "savedParentId" TEXT,
  "savedRevision" TIMESTAMP(3) NOT NULL,
  "expiresAt" TIMESTAMPTZ NOT NULL
);
