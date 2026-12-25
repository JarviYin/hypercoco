CREATE TABLE "CreditPurchase" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "accountId" TEXT,
    "provider" TEXT NOT NULL,
    "providerOrderId" TEXT,
    "packageId" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "amountAtomic" BIGINT NOT NULL,
    "creditMicro" BIGINT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "idempotencyKey" TEXT NOT NULL,
    "checkoutUrl" TEXT,
    "metadata" JSONB,
    "expiresAt" TIMESTAMP(3),
    "paidAt" TIMESTAMP(3),
    "refundedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CreditPurchase_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CreditPurchase_positive_amounts" CHECK ("amountAtomic" > 0 AND "creditMicro" > 0),
    CONSTRAINT "CreditPurchase_valid_status" CHECK ("status" IN ('creating', 'pending', 'paid', 'expired', 'failed', 'refunded'))
);

CREATE TABLE "CreditPaymentEvent" (
    "id" TEXT NOT NULL,
    "purchaseId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerEventId" TEXT NOT NULL,
    "providerOrderId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "currency" TEXT NOT NULL,
    "amountAtomic" BIGINT NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CreditPaymentEvent_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CreditPaymentEvent_nonnegative_amount" CHECK ("amountAtomic" >= 0)
);

CREATE UNIQUE INDEX "CreditPurchase_idempotencyKey_key" ON "CreditPurchase"("idempotencyKey");
CREATE UNIQUE INDEX "CreditPurchase_provider_providerOrderId_key" ON "CreditPurchase"("provider", "providerOrderId");
CREATE INDEX "CreditPurchase_userId_createdAt_idx" ON "CreditPurchase"("userId", "createdAt");
CREATE INDEX "CreditPurchase_status_createdAt_idx" ON "CreditPurchase"("status", "createdAt");
CREATE UNIQUE INDEX "CreditPaymentEvent_provider_providerEventId_key" ON "CreditPaymentEvent"("provider", "providerEventId");
CREATE INDEX "CreditPaymentEvent_purchaseId_createdAt_idx" ON "CreditPaymentEvent"("purchaseId", "createdAt");

ALTER TABLE "CreditPurchase"
    ADD CONSTRAINT "CreditPurchase_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CreditPurchase"
    ADD CONSTRAINT "CreditPurchase_accountId_fkey"
    FOREIGN KEY ("accountId") REFERENCES "CreditAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "CreditPaymentEvent"
    ADD CONSTRAINT "CreditPaymentEvent_purchaseId_fkey"
    FOREIGN KEY ("purchaseId") REFERENCES "CreditPurchase"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
