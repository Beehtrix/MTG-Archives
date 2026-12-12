CREATE TABLE "WishlistRemoval" (
    "ownerUserId" TEXT PRIMARY KEY REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    "token" TEXT NOT NULL,
    "items" JSONB NOT NULL
);
