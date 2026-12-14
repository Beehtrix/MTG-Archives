-- CreateEnum
CREATE TYPE "CardRequestStatus" AS ENUM ('NEW', 'IN_PROGRESS', 'DONE', 'DECLINED');

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "publicCardRequestsEnabled" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "CardRequest" (
    "id" TEXT NOT NULL,
    "ownerUserId" TEXT NOT NULL,
    "reference" TEXT NOT NULL,
    "guestName" TEXT,
    "note" TEXT,
    "status" "CardRequestStatus" NOT NULL DEFAULT 'NEW',
    "lineCount" INTEGER NOT NULL,
    "cardCount" INTEGER NOT NULL,
    "closedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CardRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CardRequestLine" (
    "id" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "cardId" TEXT,
    "anyPrinting" BOOLEAN NOT NULL DEFAULT false,
    "finish" "FoilStatus",
    "quantity" INTEGER NOT NULL,
    "cardName" TEXT NOT NULL,
    "setCode" TEXT NOT NULL,
    "collectorNumber" TEXT NOT NULL,
    "availableAtSubmit" INTEGER NOT NULL,

    CONSTRAINT "CardRequestLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PublicSubmissionThrottle" (
    "key" TEXT NOT NULL,
    "count" INTEGER NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PublicSubmissionThrottle_pkey" PRIMARY KEY ("key")
);

-- CreateIndex
CREATE UNIQUE INDEX "CardRequest_reference_key" ON "CardRequest"("reference");

-- CreateIndex
CREATE INDEX "CardRequest_ownerUserId_status_createdAt_idx" ON "CardRequest"("ownerUserId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "CardRequest_status_closedAt_idx" ON "CardRequest"("status", "closedAt");

-- CreateIndex
CREATE INDEX "CardRequestLine_cardId_idx" ON "CardRequestLine"("cardId");

-- CreateIndex
CREATE UNIQUE INDEX "CardRequestLine_requestId_position_key" ON "CardRequestLine"("requestId", "position");

-- CreateIndex
CREATE INDEX "PublicSubmissionThrottle_expiresAt_idx" ON "PublicSubmissionThrottle"("expiresAt");

-- AddForeignKey
ALTER TABLE "CardRequest" ADD CONSTRAINT "CardRequest_ownerUserId_fkey" FOREIGN KEY ("ownerUserId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CardRequestLine" ADD CONSTRAINT "CardRequestLine_requestId_fkey" FOREIGN KEY ("requestId") REFERENCES "CardRequest"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CardRequestLine" ADD CONSTRAINT "CardRequestLine_cardId_fkey" FOREIGN KEY ("cardId") REFERENCES "Card"("id") ON DELETE SET NULL ON UPDATE CASCADE;

