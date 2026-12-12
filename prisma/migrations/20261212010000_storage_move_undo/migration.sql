CREATE TABLE "StorageMoveUndo" (
  "id" TEXT PRIMARY KEY,
  "actorUserId" TEXT NOT NULL REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "ownerPlayerId" TEXT NOT NULL,
  "destination" TEXT NOT NULL,
  "movedCards" INTEGER NOT NULL,
  "expiresAt" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX "StorageMoveUndo_actorUserId_key" ON "StorageMoveUndo"("actorUserId");

CREATE TABLE "StorageMoveUndoLine" (
  "receiptId" TEXT NOT NULL REFERENCES "StorageMoveUndo"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "sourceId" TEXT NOT NULL,
  "splitId" TEXT,
  "originalLocation" TEXT,
  "originalSection" TEXT,
  "originalQuantity" INTEGER NOT NULL,
  "reserved" INTEGER NOT NULL,
  "sourceStamp" TEXT NOT NULL,
  "splitStamp" TEXT,
  "originStamp" TEXT,
  "destinationStamp" TEXT NOT NULL,
  PRIMARY KEY ("receiptId", "sourceId")
);
