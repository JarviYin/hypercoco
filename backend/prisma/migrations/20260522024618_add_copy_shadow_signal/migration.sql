-- CreateTable
CREATE TABLE "CopyShadowSignal" (
    "id" TEXT NOT NULL,
    "followId" TEXT NOT NULL,
    "leadAddress" TEXT NOT NULL,
    "coin" TEXT NOT NULL,
    "changeType" TEXT NOT NULL,
    "side" TEXT NOT NULL,
    "leadFraction" DECIMAL(12,6) NOT NULL,
    "leadNotionalUsd" DECIMAL(20,4) NOT NULL,
    "followerEquityUsd" DECIMAL(20,4) NOT NULL,
    "targetNotionalUsd" DECIMAL(20,4) NOT NULL,
    "targetLeverage" INTEGER NOT NULL,
    "capped" BOOLEAN NOT NULL DEFAULT false,
    "notionalRatio" DECIMAL(6,4) NOT NULL,
    "skipped" BOOLEAN NOT NULL DEFAULT false,
    "reason" TEXT NOT NULL,
    "computedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CopyShadowSignal_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CopyShadowSignal_followId_computedAt_idx" ON "CopyShadowSignal"("followId", "computedAt");

-- CreateIndex
CREATE INDEX "CopyShadowSignal_leadAddress_idx" ON "CopyShadowSignal"("leadAddress");

-- AddForeignKey
ALTER TABLE "CopyShadowSignal" ADD CONSTRAINT "CopyShadowSignal_followId_fkey" FOREIGN KEY ("followId") REFERENCES "Follow"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
