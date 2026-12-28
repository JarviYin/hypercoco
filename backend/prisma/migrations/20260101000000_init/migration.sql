-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "agentAddress" TEXT,
    "agentKmsKeyId" TEXT,
    "agentApprovedAt" TIMESTAMP(3),
    "liveTradingEnabledAt" TIMESTAMP(3),
    "builderApproved" BOOLEAN NOT NULL DEFAULT false,
    "builderMaxFeeBps" INTEGER,
    "builderApprovedAt" TIMESTAMP(3),
    "riskPreference" TEXT,
    "maxLeverage" INTEGER,
    "dailyLossLimitUsdc" DECIMAL(20,4),
    "favoriteCoins" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "copyTradingPreference" JSONB,
    "referredBy" TEXT,
    "referredAt" TIMESTAMP(3),
    "referralCode" TEXT,
    "telegramChatId" TEXT,
    "timezone" TEXT NOT NULL DEFAULT 'UTC',
    "locale" TEXT,
    "feedIntervalHours" INTEGER,
    "lastFeedAt" TIMESTAMP(3),
    "lastLoginAt" TIMESTAMP(3),
    "embeddedIdentityVerifiedAt" TIMESTAMP(3),
    "firstDepositAt" TIMESTAMP(3),
    "fundedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TradeExecution" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "decisionId" TEXT,
    "planId" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "cloid" TEXT,
    "status" TEXT NOT NULL DEFAULT 'prepared',
    "simulated" BOOLEAN NOT NULL DEFAULT true,
    "request" JSONB NOT NULL,
    "response" JSONB,
    "submittedAt" TIMESTAMP(3),
    "acceptedAt" TIMESTAMP(3),
    "filledAt" TIMESTAMP(3),
    "failedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TradeExecution_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApiKey" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "lastUsedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ApiKey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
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

-- CreateTable
CREATE TABLE "UserEquitySnapshot" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "perpEquityUsd" DECIMAL(20,4) NOT NULL,
    "spotEquityUsd" DECIMAL(20,4),
    "capturedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserEquitySnapshot_pkey" PRIMARY KEY ("id")
);

-- CreateTable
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
    "paidAt" TIMESTAMP(3),
    "paidTxHash" TEXT,

    CONSTRAINT "Rebate_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SmartMoney" (
    "id" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "htRank" INTEGER,
    "cohort" TEXT,
    "walletAgeAt" TIMESTAMP(3),
    "perpEquity" DECIMAL(20,4),
    "openValue" DECIMAL(20,4),
    "bias" DECIMAL(10,4),
    "pnlDay" DECIMAL(20,4),
    "pnlWeek" DECIMAL(20,4),
    "pnlMonth" DECIMAL(20,4),
    "pnlAllTime" DECIMAL(20,4),
    "volumeDay" DECIMAL(20,4),
    "volumeWeek" DECIMAL(20,4),
    "volumeMonth" DECIMAL(20,4),
    "volumeAllTime" DECIMAL(20,4),
    "pnlPercentAllTime" DECIMAL(10,4),
    "winRate30d" DECIMAL(6,4),
    "sharpe30d" DECIMAL(10,4),
    "maxDrawdown30d" DECIMAL(6,4),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "lastSyncedAt" TIMESTAMP(3),
    "specialtiesSyncedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SmartMoney_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Follow" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "smartMoneyId" TEXT NOT NULL,
    "notionalRatio" DECIMAL(6,4) NOT NULL,
    "maxLeverage" INTEGER NOT NULL,
    "takeProfitPct" DECIMAL(6,4),
    "stopLossPct" DECIMAL(6,4),
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "state" TEXT NOT NULL DEFAULT 'active',
    "pausedAt" TIMESTAMP(3),
    "authorizationRevision" INTEGER NOT NULL DEFAULT 1,
    "closeRequestId" TEXT,
    "closeManagedRequestedAt" TIMESTAMP(3),
    "closeManagedCompletedAt" TIMESTAMP(3),
    "closeManagedStatus" TEXT NOT NULL DEFAULT 'requested',
    "closeManagedAttemptCount" INTEGER NOT NULL DEFAULT 0,
    "closeManagedLastAttemptAt" TIMESTAMP(3),
    "closeManagedLeaseToken" TEXT,
    "closeManagedLeaseExpiresAt" TIMESTAMP(3),
    "closeManagedBlockedAt" TIMESTAMP(3),
    "closeManagedBlockerCode" TEXT,
    "closeManagedErrorMessage" TEXT,
    "closeManagedRemainingPositions" JSONB,
    "liveAuthorizedAt" TIMESTAMP(3),
    "liveAuthorizationVersion" INTEGER,
    "scopeType" TEXT,
    "scopeKey" TEXT,
    "scopeSymbols" JSONB,
    "scopeCatalogVersion" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "stoppedAt" TIMESTAMP(3),

    CONSTRAINT "Follow_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TraderSpecialty" (
    "id" TEXT NOT NULL,
    "smartMoneyId" TEXT NOT NULL,
    "themeKey" TEXT NOT NULL,
    "catalogVersion" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "score" INTEGER NOT NULL,
    "confidence" INTEGER NOT NULL,
    "realizedPnl90d" DECIMAL(20,4) NOT NULL,
    "grossProfit90d" DECIMAL(20,4) NOT NULL,
    "grossLoss90d" DECIMAL(20,4) NOT NULL,
    "profitFactor" DECIMAL(12,4),
    "winRate90d" DECIMAL(8,6) NOT NULL,
    "payoffRatio90d" DECIMAL(12,4),
    "maxDrawdownUsd90d" DECIMAL(20,4) NOT NULL,
    "activeDays90d" INTEGER NOT NULL,
    "closedTrades90d" INTEGER NOT NULL,
    "avgHoldingMinutes" INTEGER,
    "avgLeverage" DECIMAL(8,4),
    "longBias90d" DECIMAL(8,6),
    "themeVolumeUsd90d" DECIMAL(24,4) NOT NULL,
    "themeVolumeShare90d" DECIMAL(8,6) NOT NULL,
    "weeklyConsistency90d" DECIMAL(8,6) NOT NULL,
    "sampledFills" INTEGER NOT NULL,
    "partialSample" BOOLEAN NOT NULL DEFAULT false,
    "currentThemePositions" JSONB,
    "lastSyncedAt" TIMESTAMP(3) NOT NULL,
    "metricVersion" TEXT NOT NULL DEFAULT 'legacy',
    "scoreStatus" TEXT NOT NULL DEFAULT 'legacy',
    "netRealizedPnl90d" DECIMAL(20,4) NOT NULL DEFAULT 0,
    "fees90d" DECIMAL(20,4) NOT NULL DEFAULT 0,
    "roundTripTrades90d" INTEGER NOT NULL DEFAULT 0,
    "coverageFrom" TIMESTAMP(3),
    "coverageTo" TIMESTAMP(3),
    "positionSnapshotAt" TIMESTAMP(3),
    "sourceMetadata" JSONB,
    "performanceSeries" JSONB,
    "assetContributions" JSONB,
    "recentRoundTrips" JSONB,
    "agentDiligence" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TraderSpecialty_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CopyTrade" (
    "id" TEXT NOT NULL,
    "followId" TEXT NOT NULL,
    "triggerOid" TEXT NOT NULL,
    "triggerType" TEXT NOT NULL,
    "coin" TEXT NOT NULL,
    "side" TEXT NOT NULL,
    "leverageActionStatus" TEXT NOT NULL,
    "orderActionStatus" TEXT NOT NULL,
    "stopLossActionStatus" TEXT NOT NULL,
    "copyOid" TEXT,
    "errorMessage" TEXT,
    "expectedPrice" DECIMAL(30,10),
    "fillPrice" DECIMAL(30,10),
    "feeUsd" DECIMAL(20,4),
    "slippageUsd" DECIMAL(20,4),
    "realizedPnlUsd" DECIMAL(20,4),
    "unrealizedPnlUsd" DECIMAL(20,4),
    "netPnlUsd" DECIMAL(20,4),
    "reasonCode" TEXT,
    "requestId" TEXT,
    "submittedAt" TIMESTAMP(3),
    "filledNotionalUsd" DECIMAL(20,4),
    "filledSizeCoin" DECIMAL(30,10),
    "eventKey" TEXT,
    "executionId" TEXT,
    "triggeredAt" TIMESTAMP(3) NOT NULL,
    "executedAt" TIMESTAMP(3),

    CONSTRAINT "CopyTrade_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UserFill" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "hlFillTid" TEXT NOT NULL,
    "coin" TEXT NOT NULL,
    "side" TEXT NOT NULL,
    "size" DECIMAL(20,8) NOT NULL,
    "price" DECIMAL(20,8) NOT NULL,
    "fee" DECIMAL(20,8) NOT NULL,
    "builderFee" DECIMAL(20,8),
    "source" TEXT NOT NULL,
    "filledAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserFill_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_address_key" ON "User"("address");

-- CreateIndex
CREATE UNIQUE INDEX "User_agentAddress_key" ON "User"("agentAddress");

-- CreateIndex
CREATE UNIQUE INDEX "User_referralCode_key" ON "User"("referralCode");

-- CreateIndex
CREATE UNIQUE INDEX "User_telegramChatId_key" ON "User"("telegramChatId");

-- CreateIndex
CREATE INDEX "User_address_idx" ON "User"("address");

-- CreateIndex
CREATE INDEX "User_telegramChatId_idx" ON "User"("telegramChatId");

-- CreateIndex
CREATE INDEX "User_referredBy_idx" ON "User"("referredBy");

-- CreateIndex
CREATE UNIQUE INDEX "TradeExecution_planId_key" ON "TradeExecution"("planId");

-- CreateIndex
CREATE UNIQUE INDEX "TradeExecution_requestHash_key" ON "TradeExecution"("requestHash");

-- CreateIndex
CREATE UNIQUE INDEX "TradeExecution_cloid_key" ON "TradeExecution"("cloid");

-- CreateIndex
CREATE INDEX "TradeExecution_userId_createdAt_idx" ON "TradeExecution"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "TradeExecution_decisionId_idx" ON "TradeExecution"("decisionId");

-- CreateIndex
CREATE INDEX "TradeExecution_status_createdAt_idx" ON "TradeExecution"("status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "ApiKey_tokenHash_key" ON "ApiKey"("tokenHash");

-- CreateIndex
CREATE INDEX "ApiKey_userId_idx" ON "ApiKey"("userId");

-- CreateIndex
CREATE INDEX "Event_type_createdAt_idx" ON "Event"("type", "createdAt");

-- CreateIndex
CREATE INDEX "Event_address_idx" ON "Event"("address");

-- CreateIndex
CREATE INDEX "Event_anonymousId_idx" ON "Event"("anonymousId");

-- CreateIndex
CREATE INDEX "UserEquitySnapshot_userId_capturedAt_idx" ON "UserEquitySnapshot"("userId", "capturedAt");

-- CreateIndex
CREATE INDEX "Rebate_referrerAddress_idx" ON "Rebate"("referrerAddress");

-- CreateIndex
CREATE INDEX "Rebate_refereeAddress_idx" ON "Rebate"("refereeAddress");

-- CreateIndex
CREATE INDEX "Rebate_paidAt_idx" ON "Rebate"("paidAt");

-- CreateIndex
CREATE UNIQUE INDEX "Rebate_refereeAddress_fillTid_key" ON "Rebate"("refereeAddress", "fillTid");

-- CreateIndex
CREATE UNIQUE INDEX "SmartMoney_address_key" ON "SmartMoney"("address");

-- CreateIndex
CREATE INDEX "SmartMoney_source_isActive_idx" ON "SmartMoney"("source", "isActive");

-- CreateIndex
CREATE INDEX "SmartMoney_cohort_idx" ON "SmartMoney"("cohort");

-- CreateIndex
CREATE INDEX "SmartMoney_htRank_idx" ON "SmartMoney"("htRank");

-- CreateIndex
CREATE INDEX "SmartMoney_pnlAllTime_idx" ON "SmartMoney"("pnlAllTime");

-- CreateIndex
CREATE UNIQUE INDEX "Follow_closeRequestId_key" ON "Follow"("closeRequestId");

-- CreateIndex
CREATE INDEX "Follow_enabled_idx" ON "Follow"("enabled");

-- CreateIndex
CREATE UNIQUE INDEX "Follow_userId_smartMoneyId_key" ON "Follow"("userId", "smartMoneyId");

-- CreateIndex
CREATE INDEX "TraderSpecialty_themeKey_status_score_idx" ON "TraderSpecialty"("themeKey", "status", "score");

-- CreateIndex
CREATE INDEX "TraderSpecialty_themeKey_scoreStatus_score_idx" ON "TraderSpecialty"("themeKey", "scoreStatus", "score");

-- CreateIndex
CREATE INDEX "TraderSpecialty_lastSyncedAt_idx" ON "TraderSpecialty"("lastSyncedAt");

-- CreateIndex
CREATE UNIQUE INDEX "TraderSpecialty_smartMoneyId_themeKey_key" ON "TraderSpecialty"("smartMoneyId", "themeKey");

-- CreateIndex
CREATE UNIQUE INDEX "CopyTrade_eventKey_key" ON "CopyTrade"("eventKey");

-- CreateIndex
CREATE UNIQUE INDEX "CopyTrade_executionId_key" ON "CopyTrade"("executionId");

-- CreateIndex
CREATE INDEX "CopyTrade_followId_triggeredAt_idx" ON "CopyTrade"("followId", "triggeredAt");

-- CreateIndex
CREATE INDEX "CopyTrade_followId_orderActionStatus_idx" ON "CopyTrade"("followId", "orderActionStatus");

-- CreateIndex
CREATE INDEX "CopyTrade_triggerOid_idx" ON "CopyTrade"("triggerOid");

-- CreateIndex
CREATE INDEX "UserFill_userId_filledAt_idx" ON "UserFill"("userId", "filledAt");

-- CreateIndex
CREATE INDEX "UserFill_source_idx" ON "UserFill"("source");

-- CreateIndex
CREATE UNIQUE INDEX "UserFill_userId_hlFillTid_key" ON "UserFill"("userId", "hlFillTid");

-- AddForeignKey
ALTER TABLE "TradeExecution" ADD CONSTRAINT "TradeExecution_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApiKey" ADD CONSTRAINT "ApiKey_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Event" ADD CONSTRAINT "Event_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserEquitySnapshot" ADD CONSTRAINT "UserEquitySnapshot_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Follow" ADD CONSTRAINT "Follow_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Follow" ADD CONSTRAINT "Follow_smartMoneyId_fkey" FOREIGN KEY ("smartMoneyId") REFERENCES "SmartMoney"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TraderSpecialty" ADD CONSTRAINT "TraderSpecialty_smartMoneyId_fkey" FOREIGN KEY ("smartMoneyId") REFERENCES "SmartMoney"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CopyTrade" ADD CONSTRAINT "CopyTrade_followId_fkey" FOREIGN KEY ("followId") REFERENCES "Follow"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserFill" ADD CONSTRAINT "UserFill_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

