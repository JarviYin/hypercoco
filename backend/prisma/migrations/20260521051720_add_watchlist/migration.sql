-- CreateTable
CREATE TABLE "Watchlist" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "watchedAddress" TEXT NOT NULL,
    "label" TEXT,
    "marginRatioThreshold" DECIMAL(6,4),
    "liqDistanceThreshold" DECIMAL(6,4),
    "lastAlertAt" TIMESTAMP(3),
    "lastAlertKind" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Watchlist_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Watchlist_userId_enabled_idx" ON "Watchlist"("userId", "enabled");

-- CreateIndex
CREATE INDEX "Watchlist_enabled_idx" ON "Watchlist"("enabled");

-- CreateIndex
CREATE UNIQUE INDEX "Watchlist_userId_watchedAddress_key" ON "Watchlist"("userId", "watchedAddress");

-- AddForeignKey
ALTER TABLE "Watchlist" ADD CONSTRAINT "Watchlist_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
