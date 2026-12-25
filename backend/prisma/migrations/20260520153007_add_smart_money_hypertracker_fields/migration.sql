/*
  Warnings:

  - You are about to drop the column `notionalVolume30d` on the `SmartMoney` table. All the data in the column will be lost.
  - You are about to drop the column `totalPnl30d` on the `SmartMoney` table. All the data in the column will be lost.

*/
-- DropIndex
DROP INDEX "SmartMoney_sharpe30d_idx";

-- AlterTable
ALTER TABLE "SmartMoney" DROP COLUMN "notionalVolume30d",
DROP COLUMN "totalPnl30d",
ADD COLUMN     "bias" DECIMAL(10,4),
ADD COLUMN     "cohort" TEXT,
ADD COLUMN     "htRank" INTEGER,
ADD COLUMN     "openValue" DECIMAL(20,4),
ADD COLUMN     "perpEquity" DECIMAL(20,4),
ADD COLUMN     "pnlAllTime" DECIMAL(20,4),
ADD COLUMN     "pnlDay" DECIMAL(20,4),
ADD COLUMN     "pnlMonth" DECIMAL(20,4),
ADD COLUMN     "pnlPercentAllTime" DECIMAL(10,4),
ADD COLUMN     "pnlWeek" DECIMAL(20,4),
ADD COLUMN     "volumeAllTime" DECIMAL(20,4),
ADD COLUMN     "volumeDay" DECIMAL(20,4),
ADD COLUMN     "volumeMonth" DECIMAL(20,4),
ADD COLUMN     "volumeWeek" DECIMAL(20,4),
ADD COLUMN     "walletAgeAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "SmartMoney_cohort_idx" ON "SmartMoney"("cohort");

-- CreateIndex
CREATE INDEX "SmartMoney_htRank_idx" ON "SmartMoney"("htRank");

-- CreateIndex
CREATE INDEX "SmartMoney_pnlAllTime_idx" ON "SmartMoney"("pnlAllTime");
