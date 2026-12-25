-- Competition: two independent prize categories (weekly return % + weekly PnL $),
-- sequential period number, builder-fee-based eligibility, per-category payout.
--
-- SAFETY: the live row weekKey='2026-06-01' is still 'active' (settles Mon 2026-06-08);
-- its entries are unsettled (rank/prize NULL) so the renames copy NULLs. Deploy the
-- matching backend code in the SAME release (migrate runs first in startCommand).

-- ── CompetitionEntry: rename the single-category columns to the Pct category ──
ALTER TABLE "CompetitionEntry" RENAME COLUMN "rank" TO "rankPct";
ALTER TABLE "CompetitionEntry" RENAME COLUMN "prizeUsd" TO "prizePct";
ALTER TABLE "CompetitionEntry" RENAME COLUMN "paidAt" TO "paidAtPct";
ALTER TABLE "CompetitionEntry" RENAME COLUMN "paidTxHash" TO "paidTxHashPct";

-- ── add the PnL category + the qualifying (builder-fee) volume ──
ALTER TABLE "CompetitionEntry" ADD COLUMN "feeVolumeUsd" DECIMAL(20,4) NOT NULL DEFAULT 0;
ALTER TABLE "CompetitionEntry" ADD COLUMN "rankPnl" INTEGER;
ALTER TABLE "CompetitionEntry" ADD COLUMN "prizePnl" DECIMAL(20,4);
ALTER TABLE "CompetitionEntry" ADD COLUMN "paidAtPnl" TIMESTAMP(3);
ALTER TABLE "CompetitionEntry" ADD COLUMN "paidTxHashPnl" TEXT;

-- ── indexes: drop the old single-rank index, add one per category ──
DROP INDEX IF EXISTS "CompetitionEntry_competitionId_rank_idx";
DROP INDEX IF EXISTS "CompetitionEntry_paidAt_idx";
CREATE INDEX "CompetitionEntry_competitionId_rankPct_idx" ON "CompetitionEntry"("competitionId", "rankPct");
CREATE INDEX "CompetitionEntry_competitionId_rankPnl_idx" ON "CompetitionEntry"("competitionId", "rankPnl");

-- ── Competition: period number + corrected PER-CATEGORY split ──
ALTER TABLE "Competition" ADD COLUMN "periodNo" INTEGER;
ALTER TABLE "Competition" ALTER COLUMN "prizeSplit" SET DEFAULT ARRAY[30, 15, 5];

-- Backfill sequential period numbers by start time (only one row today, but generic).
UPDATE "Competition" c
SET "periodNo" = sub.rn
FROM (SELECT "id", ROW_NUMBER() OVER (ORDER BY "startsAt") AS rn FROM "Competition") sub
WHERE c."id" = sub."id";

-- MONEY FIX: the live/unsettled rows were frozen with [60,30,10] (which would pay
-- $200 across two categories). Correct any NOT-yet-settled row to [30,15,5] = $50/cat.
-- Settled rows keep their historical split untouched.
UPDATE "Competition" SET "prizeSplit" = ARRAY[30, 15, 5] WHERE "status" <> 'settled';
