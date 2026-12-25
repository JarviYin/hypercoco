-- Follow lifecycle is explicit so a pause cannot accidentally revoke the
-- permission required to unwind an already engine-owned position.
ALTER TABLE "Follow"
    ADD COLUMN "state" TEXT NOT NULL DEFAULT 'active',
    ADD COLUMN "pausedAt" TIMESTAMP(3),
    ADD COLUMN "authorizationRevision" INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN "closeRequestId" TEXT,
    ADD COLUMN "closeManagedRequestedAt" TIMESTAMP(3),
    ADD COLUMN "closeManagedCompletedAt" TIMESTAMP(3);

CREATE UNIQUE INDEX "Follow_closeRequestId_key" ON "Follow"("closeRequestId");
CREATE INDEX "Follow_state_enabled_idx" ON "Follow"("state", "enabled");

-- Historical disabled/stopped follows must never become active only because
-- the new lifecycle column has a default.
UPDATE "Follow"
SET "state" = 'stopped'
WHERE "enabled" = false OR "stoppedAt" IS NOT NULL;

-- Nullable fields are intentional: the executor does not currently receive
-- authoritative fill price, fee or realized-PnL data for every order. Never
-- populate them from an estimate and present it as an exchange fill.
ALTER TABLE "CopyTrade"
    ADD COLUMN "expectedPrice" DECIMAL(30,10),
    ADD COLUMN "fillPrice" DECIMAL(30,10),
    ADD COLUMN "feeUsd" DECIMAL(20,4),
    ADD COLUMN "slippageUsd" DECIMAL(20,4),
    ADD COLUMN "realizedPnlUsd" DECIMAL(20,4),
    ADD COLUMN "unrealizedPnlUsd" DECIMAL(20,4),
    ADD COLUMN "netPnlUsd" DECIMAL(20,4),
    ADD COLUMN "reasonCode" TEXT,
    ADD COLUMN "requestId" TEXT,
    ADD COLUMN "submittedAt" TIMESTAMP(3);

CREATE INDEX "CopyTrade_followId_orderActionStatus_idx"
    ON "CopyTrade"("followId", "orderActionStatus");
