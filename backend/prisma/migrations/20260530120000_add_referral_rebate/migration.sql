-- AlterTable: referral attribution on User
ALTER TABLE "User" ADD COLUMN "referredBy" TEXT,
ADD COLUMN "referredAt" TIMESTAMP(3);

-- CreateTable: referral rebate ledger
CREATE TABLE "Rebate" (
    "id" TEXT NOT NULL,
    "referrerAddress" TEXT NOT NULL,
    "refereeAddress" TEXT NOT NULL,
    "fillTid" TEXT NOT NULL,
    "coin" TEXT NOT NULL,
    "builderFeeUsd" DECIMAL(20,8) NOT NULL,
    "rebateUsd" DECIMAL(20,8) NOT NULL,
    "filledAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Rebate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "User_referredBy_idx" ON "User"("referredBy");

-- CreateIndex
CREATE UNIQUE INDEX "Rebate_fillTid_key" ON "Rebate"("fillTid");

-- CreateIndex
CREATE INDEX "Rebate_referrerAddress_idx" ON "Rebate"("referrerAddress");

-- CreateIndex
CREATE INDEX "Rebate_refereeAddress_idx" ON "Rebate"("refereeAddress");
