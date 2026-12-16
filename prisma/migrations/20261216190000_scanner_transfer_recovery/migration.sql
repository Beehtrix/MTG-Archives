-- The original ScannerRun.agentId and its physical execution never change.
CREATE TABLE "ScannerTransferRecovery" (
  "runId" text PRIMARY KEY REFERENCES "ScannerRun"(id) ON DELETE CASCADE,
  "ownerId" text NOT NULL REFERENCES "User"(id) ON DELETE CASCADE,
  "replacementId" text REFERENCES "ScannerAgent"(id) ON DELETE SET NULL,
  epoch text NOT NULL,
  "executionId" text NOT NULL,
  "approvedAt" timestamptz,
  "closedAt" timestamptz,
  receipt jsonb
);
CREATE INDEX scanner_transfer_recovery_poll ON "ScannerTransferRecovery" ("replacementId", "approvedAt")
  WHERE "closedAt" IS NULL;

-- Preserve failed capture placeholders for history without reserving their capacity.
ALTER TABLE "AcquisitionSession" ADD COLUMN "scannerReleasedSlots" integer NOT NULL DEFAULT 0 CHECK ("scannerReleasedSlots" >= 0);
