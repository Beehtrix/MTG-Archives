CREATE INDEX "ImportBatchItem_importBatchId_status_idx" ON "ImportBatchItem" ("importBatchId",status);
CREATE INDEX "ImportResolutionAttempt_importBatchItemId_attemptedAt_idx" ON "ImportResolutionAttempt" ("importBatchItemId","attemptedAt");
