-- Trusted specialist metrics v2. Existing v1 rows are deliberately marked
-- legacy so no historical fill-level statistics can unlock new live follows.
ALTER TABLE "TraderSpecialty"
    ADD COLUMN "metricVersion" TEXT NOT NULL DEFAULT 'legacy',
    ADD COLUMN "scoreStatus" TEXT NOT NULL DEFAULT 'legacy',
    ADD COLUMN "netRealizedPnl90d" DECIMAL(20,4) NOT NULL DEFAULT 0,
    ADD COLUMN "fees90d" DECIMAL(20,4) NOT NULL DEFAULT 0,
    ADD COLUMN "roundTripTrades90d" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "coverageFrom" TIMESTAMP(3),
    ADD COLUMN "coverageTo" TIMESTAMP(3),
    ADD COLUMN "positionSnapshotAt" TIMESTAMP(3),
    ADD COLUMN "sourceMetadata" JSONB,
    ADD COLUMN "performanceSeries" JSONB,
    ADD COLUMN "assetContributions" JSONB,
    ADD COLUMN "recentRoundTrips" JSONB,
    ADD COLUMN "agentDiligence" JSONB;

CREATE INDEX "TraderSpecialty_themeKey_scoreStatus_score_idx"
    ON "TraderSpecialty"("themeKey", "scoreStatus", "score");

-- Requeue wallets that have legacy specialty rows. The scheduled worker will
-- backfill them in bounded batches; until each row is recomputed it remains
-- fail-closed and cannot unlock a new live-copy authorization.
UPDATE "SmartMoney"
SET "specialtiesSyncedAt" = NULL
WHERE EXISTS (
    SELECT 1
    FROM "TraderSpecialty"
    WHERE "TraderSpecialty"."smartMoneyId" = "SmartMoney"."id"
);
