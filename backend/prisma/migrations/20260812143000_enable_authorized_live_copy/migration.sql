-- Existing simulation follows intentionally remain unauthorized. A production
-- mode switch must never turn historical follows into unattended live orders.
ALTER TABLE "Follow"
    ADD COLUMN "liveAuthorizedAt" TIMESTAMP(3),
    ADD COLUMN "liveAuthorizationVersion" INTEGER;

ALTER TABLE "CopyTrade"
    ADD COLUMN "eventKey" TEXT,
    ADD COLUMN "executionId" TEXT,
    ADD COLUMN "filledSizeCoin" DECIMAL(30,10);

CREATE UNIQUE INDEX "CopyTrade_eventKey_key" ON "CopyTrade"("eventKey");
CREATE UNIQUE INDEX "CopyTrade_executionId_key" ON "CopyTrade"("executionId");
