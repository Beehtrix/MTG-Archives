-- Give receipts from earlier installations one final full undo window during upgrade.
ALTER TABLE "WishlistRemoval" ADD COLUMN "expiresAt" TIMESTAMP(3) NOT NULL
  DEFAULT (CURRENT_TIMESTAMP + interval '5 minutes');
