CREATE TABLE "DeckFolderUndo" (
  "actorId" TEXT PRIMARY KEY REFERENCES "User"(id) ON DELETE CASCADE,
  "ownerId" TEXT NOT NULL REFERENCES "User"(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE,
  operation TEXT NOT NULL CHECK (operation IN ('move', 'delete')),
  folder JSONB NOT NULL,
  "expectedFolder" JSONB,
  children JSONB NOT NULL,
  decks JSONB NOT NULL,
  "expiresAt" TIMESTAMPTZ NOT NULL
);
