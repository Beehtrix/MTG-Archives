ALTER TABLE "User" DROP CONSTRAINT "User_listPageSize_check",
  ADD CONSTRAINT "User_listPageSize_check" CHECK ("listPageSize" IN (10, 25, 50, 100, 250));
