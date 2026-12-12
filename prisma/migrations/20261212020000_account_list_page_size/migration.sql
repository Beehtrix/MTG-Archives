ALTER TABLE "User" ADD COLUMN "listPageSize" INTEGER
  CHECK ("listPageSize" IN (10, 25, 50, 100));
