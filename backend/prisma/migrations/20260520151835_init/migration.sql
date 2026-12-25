-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "agentAddress" TEXT,
    "agentKmsKeyId" TEXT,
    "agentApprovedAt" TIMESTAMP(3),
    "builderApproved" BOOLEAN NOT NULL DEFAULT false,
    "builderMaxFeeBps" INTEGER,
    "builderApprovedAt" TIMESTAMP(3),
    "riskPreference" TEXT,
    "maxLeverage" INTEGER,
    "dailyLossLimitUsdc" DECIMAL(20,4),
    "favoriteCoins" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "copyTradingPreference" JSONB,
    "telegramChatId" TEXT,
    "timezone" TEXT NOT NULL DEFAULT 'Asia/Shanghai',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SmartMoney" (
    "id" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "totalPnl30d" DECIMAL(20,4),
    "winRate30d" DECIMAL(6,4),
    "sharpe30d" DECIMAL(10,4),
    "maxDrawdown30d" DECIMAL(6,4),
    "notionalVolume30d" DECIMAL(20,4),
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "lastSyncedAt" TIMESTAMP(3),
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
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "stoppedAt" TIMESTAMP(3),

    CONSTRAINT "Follow_pkey" PRIMARY KEY ("id")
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
    "triggeredAt" TIMESTAMP(3) NOT NULL,
    "executedAt" TIMESTAMP(3),

    CONSTRAINT "CopyTrade_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiProSubscription" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "plan" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "monthlyCredits" INTEGER NOT NULL DEFAULT 0,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "canceledAt" TIMESTAMP(3),

    CONSTRAINT "AiProSubscription_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AiProConversation" (
    "id" TEXT NOT NULL,
    "subscriptionId" TEXT NOT NULL,
    "messages" JSONB NOT NULL,
    "modelsUsed" JSONB NOT NULL,
    "creditsCost" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiProConversation_pkey" PRIMARY KEY ("id")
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
CREATE UNIQUE INDEX "User_telegramChatId_key" ON "User"("telegramChatId");

-- CreateIndex
CREATE INDEX "User_address_idx" ON "User"("address");

-- CreateIndex
CREATE INDEX "User_telegramChatId_idx" ON "User"("telegramChatId");

-- CreateIndex
CREATE UNIQUE INDEX "SmartMoney_address_key" ON "SmartMoney"("address");

-- CreateIndex
CREATE INDEX "SmartMoney_source_isActive_idx" ON "SmartMoney"("source", "isActive");

-- CreateIndex
CREATE INDEX "SmartMoney_sharpe30d_idx" ON "SmartMoney"("sharpe30d");

-- CreateIndex
CREATE INDEX "Follow_enabled_idx" ON "Follow"("enabled");

-- CreateIndex
CREATE UNIQUE INDEX "Follow_userId_smartMoneyId_key" ON "Follow"("userId", "smartMoneyId");

-- CreateIndex
CREATE INDEX "CopyTrade_followId_triggeredAt_idx" ON "CopyTrade"("followId", "triggeredAt");

-- CreateIndex
CREATE INDEX "CopyTrade_triggerOid_idx" ON "CopyTrade"("triggerOid");

-- CreateIndex
CREATE UNIQUE INDEX "AiProSubscription_userId_key" ON "AiProSubscription"("userId");

-- CreateIndex
CREATE INDEX "AiProSubscription_status_idx" ON "AiProSubscription"("status");

-- CreateIndex
CREATE INDEX "AiProConversation_subscriptionId_createdAt_idx" ON "AiProConversation"("subscriptionId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "UserFill_hlFillTid_key" ON "UserFill"("hlFillTid");

-- CreateIndex
CREATE INDEX "UserFill_userId_filledAt_idx" ON "UserFill"("userId", "filledAt");

-- CreateIndex
CREATE INDEX "UserFill_source_idx" ON "UserFill"("source");

-- AddForeignKey
ALTER TABLE "Follow" ADD CONSTRAINT "Follow_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Follow" ADD CONSTRAINT "Follow_smartMoneyId_fkey" FOREIGN KEY ("smartMoneyId") REFERENCES "SmartMoney"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CopyTrade" ADD CONSTRAINT "CopyTrade_followId_fkey" FOREIGN KEY ("followId") REFERENCES "Follow"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiProSubscription" ADD CONSTRAINT "AiProSubscription_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AiProConversation" ADD CONSTRAINT "AiProConversation_subscriptionId_fkey" FOREIGN KEY ("subscriptionId") REFERENCES "AiProSubscription"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UserFill" ADD CONSTRAINT "UserFill_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
