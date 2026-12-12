CREATE TABLE "DeckListUndo" (
  "actorId" TEXT PRIMARY KEY REFERENCES "User"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  "ownerId" TEXT NOT NULL REFERENCES "User"(id) ON DELETE CASCADE ON UPDATE CASCADE,
  token TEXT NOT NULL,
  name TEXT NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  deck JSONB NOT NULL,
  cards JSONB NOT NULL,
  tags JSONB NOT NULL,
  bundles JSONB NOT NULL
);
CREATE UNIQUE INDEX "DeckListUndo_token_key" ON "DeckListUndo"(token);
CREATE INDEX "DeckListUndo_ownerId_idx" ON "DeckListUndo"("ownerId");
