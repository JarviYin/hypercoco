-- Explicit opt-in gate. NULL keeps every existing user paper-only.
ALTER TABLE "User" ADD COLUMN "liveTradingEnabledAt" TIMESTAMP(3);

CREATE TABLE "CreditAccount" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "availableMicro" BIGINT NOT NULL DEFAULT 0,
    "reservedMicro" BIGINT NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CreditAccount_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CreditAccount_nonnegative_balances" CHECK (
        "availableMicro" >= 0 AND "reservedMicro" >= 0
    )
);

CREATE TABLE "CreditLedgerEntry" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "availableDeltaMicro" BIGINT NOT NULL,
    "reservedDeltaMicro" BIGINT NOT NULL,
    "referenceType" TEXT NOT NULL,
    "referenceId" TEXT NOT NULL,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CreditLedgerEntry_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CreditLedgerEntry_nonzero_delta" CHECK (
        "availableDeltaMicro" <> 0 OR "reservedDeltaMicro" <> 0
    )
);

CREATE TABLE "CreditReservation" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "decisionId" TEXT,
    "agentRunId" TEXT NOT NULL,
    "amountMicro" BIGINT NOT NULL,
    "chargedMicro" BIGINT NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'reserved',
    "reserveIdempotencyKey" TEXT NOT NULL,
    "terminalIdempotencyKey" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "settledAt" TIMESTAMP(3),
    "releasedAt" TIMESTAMP(3),

    CONSTRAINT "CreditReservation_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CreditReservation_valid_amounts" CHECK (
        "amountMicro" > 0 AND
        "chargedMicro" >= 0 AND
        "chargedMicro" <= "amountMicro"
    ),
    CONSTRAINT "CreditReservation_valid_status" CHECK (
        "status" IN ('reserved', 'settled', 'released')
    )
);

CREATE TABLE "AgentUsage" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "reservationId" TEXT NOT NULL,
    "decisionId" TEXT,
    "agentRunId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "inputTokens" INTEGER NOT NULL DEFAULT 0,
    "outputTokens" INTEGER NOT NULL DEFAULT 0,
    "costMicro" BIGINT NOT NULL DEFAULT 0,
    "priceMicro" BIGINT NOT NULL,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentUsage_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "AgentUsage_nonnegative_usage" CHECK (
        "inputTokens" >= 0 AND
        "outputTokens" >= 0 AND
        "costMicro" >= 0 AND
        "priceMicro" >= 0
    )
);

CREATE TABLE "TradeExecution" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "decisionId" TEXT,
    "planId" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "cloid" TEXT,
    "status" TEXT NOT NULL DEFAULT 'prepared',
    "simulated" BOOLEAN NOT NULL DEFAULT true,
    "request" JSONB NOT NULL,
    "response" JSONB,
    "submittedAt" TIMESTAMP(3),
    "acceptedAt" TIMESTAMP(3),
    "filledAt" TIMESTAMP(3),
    "failedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TradeExecution_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "CreditAccount_userId_key" ON "CreditAccount"("userId");
CREATE UNIQUE INDEX "CreditLedgerEntry_idempotencyKey_key" ON "CreditLedgerEntry"("idempotencyKey");
CREATE INDEX "CreditLedgerEntry_accountId_createdAt_idx" ON "CreditLedgerEntry"("accountId", "createdAt");
CREATE INDEX "CreditLedgerEntry_referenceType_referenceId_idx" ON "CreditLedgerEntry"("referenceType", "referenceId");
CREATE UNIQUE INDEX "CreditReservation_agentRunId_key" ON "CreditReservation"("agentRunId");
CREATE UNIQUE INDEX "CreditReservation_reserveIdempotencyKey_key" ON "CreditReservation"("reserveIdempotencyKey");
CREATE UNIQUE INDEX "CreditReservation_terminalIdempotencyKey_key" ON "CreditReservation"("terminalIdempotencyKey");
CREATE INDEX "CreditReservation_accountId_status_createdAt_idx" ON "CreditReservation"("accountId", "status", "createdAt");
CREATE INDEX "CreditReservation_decisionId_idx" ON "CreditReservation"("decisionId");
CREATE UNIQUE INDEX "AgentUsage_reservationId_key" ON "AgentUsage"("reservationId");
CREATE UNIQUE INDEX "AgentUsage_agentRunId_key" ON "AgentUsage"("agentRunId");
CREATE INDEX "AgentUsage_accountId_createdAt_idx" ON "AgentUsage"("accountId", "createdAt");
CREATE INDEX "AgentUsage_decisionId_idx" ON "AgentUsage"("decisionId");
CREATE INDEX "AgentUsage_provider_model_idx" ON "AgentUsage"("provider", "model");
CREATE UNIQUE INDEX "TradeExecution_planId_key" ON "TradeExecution"("planId");
CREATE UNIQUE INDEX "TradeExecution_requestHash_key" ON "TradeExecution"("requestHash");
CREATE UNIQUE INDEX "TradeExecution_cloid_key" ON "TradeExecution"("cloid");
CREATE INDEX "TradeExecution_userId_createdAt_idx" ON "TradeExecution"("userId", "createdAt");
CREATE INDEX "TradeExecution_decisionId_idx" ON "TradeExecution"("decisionId");
CREATE INDEX "TradeExecution_status_createdAt_idx" ON "TradeExecution"("status", "createdAt");

ALTER TABLE "CreditAccount"
    ADD CONSTRAINT "CreditAccount_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "CreditLedgerEntry"
    ADD CONSTRAINT "CreditLedgerEntry_accountId_fkey"
    FOREIGN KEY ("accountId") REFERENCES "CreditAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "CreditReservation"
    ADD CONSTRAINT "CreditReservation_accountId_fkey"
    FOREIGN KEY ("accountId") REFERENCES "CreditAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "CreditReservation"
    ADD CONSTRAINT "CreditReservation_decisionId_fkey"
    FOREIGN KEY ("decisionId") REFERENCES "AgentDecision"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "AgentUsage"
    ADD CONSTRAINT "AgentUsage_accountId_fkey"
    FOREIGN KEY ("accountId") REFERENCES "CreditAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "AgentUsage"
    ADD CONSTRAINT "AgentUsage_reservationId_fkey"
    FOREIGN KEY ("reservationId") REFERENCES "CreditReservation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "AgentUsage"
    ADD CONSTRAINT "AgentUsage_decisionId_fkey"
    FOREIGN KEY ("decisionId") REFERENCES "AgentDecision"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "TradeExecution"
    ADD CONSTRAINT "TradeExecution_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "TradeExecution"
    ADD CONSTRAINT "TradeExecution_decisionId_fkey"
    FOREIGN KEY ("decisionId") REFERENCES "AgentDecision"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Ledger rows are accounting evidence: application bugs or privileged ORM
-- calls must not be able to rewrite or delete history after insertion.
CREATE FUNCTION "denyCreditLedgerMutation"() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'CreditLedgerEntry is append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "CreditLedgerEntry_append_only"
BEFORE UPDATE OR DELETE ON "CreditLedgerEntry"
FOR EACH ROW EXECUTE FUNCTION "denyCreditLedgerMutation"();
