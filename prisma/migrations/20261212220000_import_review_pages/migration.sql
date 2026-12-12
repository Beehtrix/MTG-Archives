CREATE INDEX "ImportBatchItem_importBatchId_rowNumber_id_idx" ON "ImportBatchItem" ("importBatchId","rowNumber",id);
CREATE INDEX "ImportResolutionAttempt_importBatchItemId_attemptedAt_idx" ON "ImportResolutionAttempt" ("importBatchItemId","attemptedAt");
