ALTER TABLE "SmartMoney"
    ADD COLUMN "specialtiesSyncedAt" TIMESTAMP(3);

ALTER TABLE "Follow"
    ADD COLUMN "scopeType" TEXT,
    ADD COLUMN "scopeKey" TEXT,
    ADD COLUMN "scopeSymbols" JSONB,
    ADD COLUMN "scopeCatalogVersion" TEXT;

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
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "TraderSpecialty_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "TraderSpecialty_smartMoneyId_themeKey_key"
    ON "TraderSpecialty"("smartMoneyId", "themeKey");
CREATE INDEX "TraderSpecialty_themeKey_status_score_idx"
    ON "TraderSpecialty"("themeKey", "status", "score");
CREATE INDEX "TraderSpecialty_lastSyncedAt_idx"
    ON "TraderSpecialty"("lastSyncedAt");

ALTER TABLE "TraderSpecialty"
    ADD CONSTRAINT "TraderSpecialty_smartMoneyId_fkey"
    FOREIGN KEY ("smartMoneyId") REFERENCES "SmartMoney"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
