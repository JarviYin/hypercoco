-- User: activation/funnel timestamps
ALTER TABLE "User" ADD COLUMN "lastLoginAt" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN "firstDepositAt" TIMESTAMP(3);
ALTER TABLE "User" ADD COLUMN "fundedAt" TIMESTAMP(3);

-- Rebate: payout tracking
ALTER TABLE "Rebate" ADD COLUMN "paidAt" TIMESTAMP(3);
ALTER TABLE "Rebate" ADD COLUMN "paidTxHash" TEXT;
CREATE INDEX "Rebate_paidAt_idx" ON "Rebate"("paidAt");

-- CopyTrade: per-copy routed-volume estimate
ALTER TABLE "CopyTrade" ADD COLUMN "filledNotionalUsd" DECIMAL(20,4);

-- Event: append-only product-analytics log
CREATE TABLE "Event" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "anonymousId" TEXT,
    "address" TEXT,
    "userId" TEXT,
    "refCode" TEXT,
    "utmSource" TEXT,
    "utmMedium" TEXT,
    "utmCampaign" TEXT,
    "properties" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Event_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "Event_type_createdAt_idx" ON "Event"("type", "createdAt");
CREATE INDEX "Event_address_idx" ON "Event"("address");
CREATE INDEX "Event_anonymousId_idx" ON "Event"("anonymousId");
ALTER TABLE "Event" ADD CONSTRAINT "Event_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- UserEquitySnapshot: periodic per-user equity
CREATE TABLE "UserEquitySnapshot" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "perpEquityUsd" DECIMAL(20,4) NOT NULL,
    "spotEquityUsd" DECIMAL(20,4),
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "UserEquitySnapshot_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "UserEquitySnapshot_userId_capturedAt_idx" ON "UserEquitySnapshot"("userId", "capturedAt");
ALTER TABLE "UserEquitySnapshot" ADD CONSTRAINT "UserEquitySnapshot_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
