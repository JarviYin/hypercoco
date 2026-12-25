-- Competition — weekly trading competition (one row per Beijing-local week)
CREATE TABLE "Competition" (
    "id" TEXT NOT NULL,
    "weekKey" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "prizePoolUsd" DECIMAL(20,4) NOT NULL DEFAULT 100,
    "minVolumeUsd" DECIMAL(20,4) NOT NULL DEFAULT 5000,
    "prizeSplit" INTEGER[] DEFAULT ARRAY[60, 30, 10],
    "metric" TEXT NOT NULL DEFAULT 'pnl_pct',
    "settledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Competition_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "Competition_weekKey_key" ON "Competition"("weekKey");
CREATE INDEX "Competition_status_idx" ON "Competition"("status");

-- CompetitionEntry — one row per (week, user) who traded; ranked at settlement
CREATE TABLE "CompetitionEntry" (
    "id" TEXT NOT NULL,
    "competitionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "startEquityUsd" DECIMAL(20,4),
    "pnlUsd" DECIMAL(20,4),
    "pnlPct" DECIMAL(12,4),
    "volumeUsd" DECIMAL(20,4) NOT NULL DEFAULT 0,
    "builderFeeUsd" DECIMAL(20,8) NOT NULL DEFAULT 0,
    "eligible" BOOLEAN NOT NULL DEFAULT false,
    "rank" INTEGER,
    "prizeUsd" DECIMAL(20,4),
    "paidAt" TIMESTAMP(3),
    "paidTxHash" TEXT,
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CompetitionEntry_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "CompetitionEntry_competitionId_userId_key" ON "CompetitionEntry"("competitionId", "userId");
CREATE INDEX "CompetitionEntry_competitionId_rank_idx" ON "CompetitionEntry"("competitionId", "rank");
CREATE INDEX "CompetitionEntry_paidAt_idx" ON "CompetitionEntry"("paidAt");
ALTER TABLE "CompetitionEntry" ADD CONSTRAINT "CompetitionEntry_competitionId_fkey" FOREIGN KEY ("competitionId") REFERENCES "Competition"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CompetitionEntry" ADD CONSTRAINT "CompetitionEntry_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
