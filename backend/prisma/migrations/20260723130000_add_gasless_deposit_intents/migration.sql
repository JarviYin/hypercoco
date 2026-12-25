CREATE TABLE "GaslessDepositIntent" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "activeUserId" TEXT,
    "freeClaimUserId" TEXT,
    "reservationId" TEXT,
    "owner" TEXT NOT NULL,
    "chainId" INTEGER NOT NULL,
    "tokenAddress" TEXT NOT NULL,
    "bridgeAddress" TEXT NOT NULL,
    "amountAtomic" BIGINT NOT NULL,
    "permitNonce" TEXT NOT NULL,
    "permitDeadline" BIGINT NOT NULL,
    "typedDataHash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'awaiting_signature',
    "firstFree" BOOLEAN NOT NULL,
    "reservedCredits" INTEGER NOT NULL DEFAULT 0,
    "chargeCredits" INTEGER NOT NULL DEFAULT 0,
    "signatureHash" TEXT,
    "submitIdempotencyKey" TEXT,
    "calldataHash" TEXT,
    "relayerAddress" TEXT,
    "relayerNonce" BIGINT,
    "txHash" TEXT,
    "failureCode" TEXT,
    "safeToRetry" BOOLEAN NOT NULL DEFAULT false,
    "retryReconciledAt" TIMESTAMP(3),
    "retryProofCode" TEXT,
    "observedFromMs" BIGINT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "submittedAt" TIMESTAMP(3),
    "arbitrumConfirmedAt" TIMESTAMP(3),
    "hyperliquidCreditedAt" TIMESTAMP(3),
    "hyperliquidLedgerHash" TEXT,
    "hyperliquidLedgerTime" BIGINT,
    "receiptBlock" BIGINT,
    "gasUsed" BIGINT,
    "effectiveGasPrice" BIGINT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GaslessDepositIntent_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "GaslessDepositIntent_amount" CHECK (
        "amountAtomic" >= 5000000 AND "amountAtomic" <= 1000000000000
    ),
    CONSTRAINT "GaslessDepositIntent_credits" CHECK (
        (
            "firstFree" AND
            "freeClaimUserId" IS NOT NULL AND
            "freeClaimUserId" = "userId" AND
            "reservationId" IS NULL AND
            "reservedCredits" = 0 AND
            "chargeCredits" = 0
        ) OR (
            NOT "firstFree" AND
            "freeClaimUserId" IS NULL AND
            "reservationId" IS NOT NULL AND
            "reservedCredits" > 0 AND
            "chargeCredits" > 0 AND
            "chargeCredits" <= "reservedCredits"
        )
    ),
    CONSTRAINT "GaslessDepositIntent_status" CHECK (
        "status" IN (
            'awaiting_signature',
            'submitting',
            'broadcast',
            'arbitrum_confirmed',
            'hyperliquid_pending',
            'completed',
            'failed',
            'expired'
        )
    ),
    CONSTRAINT "GaslessDepositIntent_active_lease" CHECK (
        (
            "status" IN (
                'awaiting_signature',
                'submitting',
                'broadcast',
                'arbitrum_confirmed',
                'hyperliquid_pending'
            ) AND
            "activeUserId" IS NOT NULL AND
            "activeUserId" = "userId"
        ) OR (
            "status" IN ('completed', 'failed', 'expired') AND
            "activeUserId" IS NULL
        )
    ),
    CONSTRAINT "GaslessDepositIntent_safe_retry" CHECK (
        (
            "status" IN ('failed', 'expired') AND
            "safeToRetry" AND
            "txHash" IS NULL AND
            "retryReconciledAt" IS NOT NULL AND
            "retryProofCode" IN (
                'never_broadcast',
                'permit_rejected',
                'permit_expired'
            )
        ) OR (
            "status" NOT IN ('failed', 'expired') AND
            NOT "safeToRetry" AND
            "retryReconciledAt" IS NULL AND
            "retryProofCode" IS NULL
        )
    ),
    CONSTRAINT "GaslessDepositIntent_forward_evidence" CHECK (
        (
            "status" NOT IN (
                'broadcast',
                'arbitrum_confirmed',
                'hyperliquid_pending',
                'completed'
            ) OR
            "txHash" IS NOT NULL
        ) AND (
            "status" NOT IN ('arbitrum_confirmed', 'hyperliquid_pending', 'completed') OR (
                "receiptBlock" IS NOT NULL AND
                "receiptBlock" >= 0 AND
                "gasUsed" IS NOT NULL AND
                "gasUsed" > 0 AND
                "effectiveGasPrice" IS NOT NULL AND
                "effectiveGasPrice" > 0
            )
        ) AND (
            "status" <> 'completed' OR (
                "hyperliquidCreditedAt" IS NOT NULL AND
                "hyperliquidLedgerHash" IS NOT NULL AND
                "hyperliquidLedgerTime" IS NOT NULL AND
                "hyperliquidLedgerTime" >= "observedFromMs"
            )
        )
    )
);

CREATE TABLE "SponsorCreditCharge" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "reservationId" TEXT NOT NULL,
    "intentId" TEXT NOT NULL,
    "amountMicro" BIGINT NOT NULL,
    "chainId" INTEGER NOT NULL,
    "txHash" TEXT NOT NULL,
    "gasUsed" BIGINT NOT NULL,
    "effectiveGasPrice" BIGINT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SponsorCreditCharge_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "SponsorCreditCharge_amounts" CHECK (
        "amountMicro" > 0 AND "gasUsed" > 0 AND "effectiveGasPrice" > 0
    )
);

CREATE UNIQUE INDEX "GaslessDepositIntent_activeUserId_key" ON "GaslessDepositIntent"("activeUserId");
CREATE UNIQUE INDEX "GaslessDepositIntent_freeClaimUserId_key" ON "GaslessDepositIntent"("freeClaimUserId");
CREATE UNIQUE INDEX "GaslessDepositIntent_reservationId_key" ON "GaslessDepositIntent"("reservationId");
CREATE UNIQUE INDEX "GaslessDepositIntent_typedDataHash_key" ON "GaslessDepositIntent"("typedDataHash");
CREATE UNIQUE INDEX "GaslessDepositIntent_signatureHash_key" ON "GaslessDepositIntent"("signatureHash");
CREATE UNIQUE INDEX "GaslessDepositIntent_submitIdempotencyKey_key" ON "GaslessDepositIntent"("submitIdempotencyKey");
CREATE UNIQUE INDEX "GaslessDepositIntent_txHash_key" ON "GaslessDepositIntent"("txHash");
CREATE UNIQUE INDEX "GaslessDepositIntent_hyperliquidLedgerHash_key" ON "GaslessDepositIntent"("hyperliquidLedgerHash");
CREATE UNIQUE INDEX "GaslessDepositIntent_userId_requestId_key" ON "GaslessDepositIntent"("userId", "requestId");
CREATE UNIQUE INDEX "GaslessDepositIntent_chainId_owner_permitNonce_key" ON "GaslessDepositIntent"("chainId", "owner", "permitNonce");
CREATE UNIQUE INDEX "GaslessDepositIntent_chainId_relayerAddress_relayerNonce_key" ON "GaslessDepositIntent"("chainId", "relayerAddress", "relayerNonce");
CREATE INDEX "GaslessDepositIntent_userId_createdAt_idx" ON "GaslessDepositIntent"("userId", "createdAt");
CREATE INDEX "GaslessDepositIntent_status_expiresAt_idx" ON "GaslessDepositIntent"("status", "expiresAt");
CREATE INDEX "GaslessDepositIntent_status_submittedAt_idx" ON "GaslessDepositIntent"("status", "submittedAt");

CREATE UNIQUE INDEX "SponsorCreditCharge_reservationId_key" ON "SponsorCreditCharge"("reservationId");
CREATE UNIQUE INDEX "SponsorCreditCharge_intentId_key" ON "SponsorCreditCharge"("intentId");
CREATE INDEX "SponsorCreditCharge_accountId_createdAt_idx" ON "SponsorCreditCharge"("accountId", "createdAt");
CREATE INDEX "SponsorCreditCharge_txHash_idx" ON "SponsorCreditCharge"("txHash");

ALTER TABLE "GaslessDepositIntent"
    ADD CONSTRAINT "GaslessDepositIntent_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "GaslessDepositIntent"
    ADD CONSTRAINT "GaslessDepositIntent_reservationId_fkey"
    FOREIGN KEY ("reservationId") REFERENCES "CreditReservation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "SponsorCreditCharge"
    ADD CONSTRAINT "SponsorCreditCharge_accountId_fkey"
    FOREIGN KEY ("accountId") REFERENCES "CreditAccount"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "SponsorCreditCharge"
    ADD CONSTRAINT "SponsorCreditCharge_reservationId_fkey"
    FOREIGN KEY ("reservationId") REFERENCES "CreditReservation"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "SponsorCreditCharge"
    ADD CONSTRAINT "SponsorCreditCharge_intentId_fkey"
    FOREIGN KEY ("intentId") REFERENCES "GaslessDepositIntent"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- GaslessDepositIntent is a state machine, not a freely mutable record. Keep
-- identity, signed permit and fee terms immutable; allow only explicit forward
-- transitions; and freeze terminal rows. This preserves audit evidence without
-- pretending the entire state machine can be insert-only.
CREATE OR REPLACE FUNCTION "guardGaslessDepositIntentMutation"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION 'GaslessDepositIntent rows are audit records and cannot be deleted'
            USING ERRCODE = '55000';
    END IF;

    IF
        NEW."id" IS DISTINCT FROM OLD."id" OR
        NEW."userId" IS DISTINCT FROM OLD."userId" OR
        NEW."requestId" IS DISTINCT FROM OLD."requestId" OR
        NEW."freeClaimUserId" IS DISTINCT FROM OLD."freeClaimUserId" OR
        NEW."reservationId" IS DISTINCT FROM OLD."reservationId" OR
        NEW."owner" IS DISTINCT FROM OLD."owner" OR
        NEW."chainId" IS DISTINCT FROM OLD."chainId" OR
        NEW."tokenAddress" IS DISTINCT FROM OLD."tokenAddress" OR
        NEW."bridgeAddress" IS DISTINCT FROM OLD."bridgeAddress" OR
        NEW."amountAtomic" IS DISTINCT FROM OLD."amountAtomic" OR
        NEW."permitNonce" IS DISTINCT FROM OLD."permitNonce" OR
        NEW."permitDeadline" IS DISTINCT FROM OLD."permitDeadline" OR
        NEW."typedDataHash" IS DISTINCT FROM OLD."typedDataHash" OR
        NEW."firstFree" IS DISTINCT FROM OLD."firstFree" OR
        NEW."reservedCredits" IS DISTINCT FROM OLD."reservedCredits" OR
        NEW."chargeCredits" IS DISTINCT FROM OLD."chargeCredits" OR
        NEW."observedFromMs" IS DISTINCT FROM OLD."observedFromMs" OR
        NEW."createdAt" IS DISTINCT FROM OLD."createdAt"
    THEN
        RAISE EXCEPTION 'GaslessDepositIntent immutable terms cannot be changed'
            USING ERRCODE = '55000';
    END IF;

    IF OLD."status" IN ('completed', 'failed', 'expired') THEN
        RAISE EXCEPTION 'terminal GaslessDepositIntent rows are immutable'
            USING ERRCODE = '55000';
    END IF;

    IF NEW."status" IS DISTINCT FROM OLD."status" AND NOT (
        (OLD."status" = 'awaiting_signature' AND NEW."status" IN ('submitting', 'failed', 'expired')) OR
        (OLD."status" = 'submitting' AND NEW."status" IN ('broadcast', 'failed', 'expired')) OR
        (OLD."status" = 'broadcast' AND NEW."status" = 'arbitrum_confirmed') OR
        (OLD."status" = 'arbitrum_confirmed' AND NEW."status" = 'hyperliquid_pending') OR
        (OLD."status" = 'hyperliquid_pending' AND NEW."status" = 'completed')
    ) THEN
        RAISE EXCEPTION 'invalid GaslessDepositIntent status transition: % -> %',
            OLD."status", NEW."status"
            USING ERRCODE = '55000';
    END IF;

    -- Once externally observable evidence is recorded it may not be rewritten.
    IF
        (OLD."signatureHash" IS NOT NULL AND NEW."signatureHash" IS DISTINCT FROM OLD."signatureHash") OR
        (OLD."submitIdempotencyKey" IS NOT NULL AND NEW."submitIdempotencyKey" IS DISTINCT FROM OLD."submitIdempotencyKey") OR
        (OLD."calldataHash" IS NOT NULL AND NEW."calldataHash" IS DISTINCT FROM OLD."calldataHash") OR
        (OLD."relayerAddress" IS NOT NULL AND NEW."relayerAddress" IS DISTINCT FROM OLD."relayerAddress") OR
        (OLD."relayerNonce" IS NOT NULL AND NEW."relayerNonce" IS DISTINCT FROM OLD."relayerNonce") OR
        (OLD."txHash" IS NOT NULL AND NEW."txHash" IS DISTINCT FROM OLD."txHash") OR
        (OLD."receiptBlock" IS NOT NULL AND NEW."receiptBlock" IS DISTINCT FROM OLD."receiptBlock") OR
        (OLD."gasUsed" IS NOT NULL AND NEW."gasUsed" IS DISTINCT FROM OLD."gasUsed") OR
        (OLD."effectiveGasPrice" IS NOT NULL AND NEW."effectiveGasPrice" IS DISTINCT FROM OLD."effectiveGasPrice") OR
        (OLD."failureCode" IS NOT NULL AND NEW."failureCode" IS DISTINCT FROM OLD."failureCode") OR
        (OLD."safeToRetry" AND NEW."safeToRetry" IS DISTINCT FROM OLD."safeToRetry") OR
        (OLD."retryReconciledAt" IS NOT NULL AND NEW."retryReconciledAt" IS DISTINCT FROM OLD."retryReconciledAt") OR
        (OLD."retryProofCode" IS NOT NULL AND NEW."retryProofCode" IS DISTINCT FROM OLD."retryProofCode") OR
        (OLD."hyperliquidLedgerHash" IS NOT NULL AND NEW."hyperliquidLedgerHash" IS DISTINCT FROM OLD."hyperliquidLedgerHash") OR
        (OLD."hyperliquidLedgerTime" IS NOT NULL AND NEW."hyperliquidLedgerTime" IS DISTINCT FROM OLD."hyperliquidLedgerTime")
    THEN
        RAISE EXCEPTION 'GaslessDepositIntent evidence cannot be changed once recorded'
            USING ERRCODE = '55000';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER "GaslessDepositIntent_guard_update"
BEFORE UPDATE ON "GaslessDepositIntent"
FOR EACH ROW EXECUTE FUNCTION "guardGaslessDepositIntentMutation"();

CREATE TRIGGER "GaslessDepositIntent_guard_delete"
BEFORE DELETE ON "GaslessDepositIntent"
FOR EACH ROW EXECUTE FUNCTION "guardGaslessDepositIntentMutation"();

-- A sponsorship charge is immutable and may only be appended when it exactly
-- matches a verified intent, its reservation and the owning CreditAccount.
CREATE OR REPLACE FUNCTION "guardSponsorCreditChargeInsert"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    intent_user_id TEXT;
    intent_reservation_id TEXT;
    intent_chain_id INTEGER;
    intent_tx_hash TEXT;
    intent_charge_credits INTEGER;
    intent_status TEXT;
    intent_receipt_block BIGINT;
    intent_gas_used BIGINT;
    intent_effective_gas_price BIGINT;
    reservation_account_id TEXT;
    reservation_status TEXT;
    reservation_charged_micro BIGINT;
    account_user_id TEXT;
BEGIN
    SELECT
        i."userId",
        i."reservationId",
        i."chainId",
        i."txHash",
        i."chargeCredits",
        i."status",
        i."receiptBlock",
        i."gasUsed",
        i."effectiveGasPrice",
        r."accountId",
        r."status",
        r."chargedMicro",
        a."userId"
    INTO
        intent_user_id,
        intent_reservation_id,
        intent_chain_id,
        intent_tx_hash,
        intent_charge_credits,
        intent_status,
        intent_receipt_block,
        intent_gas_used,
        intent_effective_gas_price,
        reservation_account_id,
        reservation_status,
        reservation_charged_micro,
        account_user_id
    FROM "GaslessDepositIntent" i
    JOIN "CreditReservation" r ON r."id" = NEW."reservationId"
    JOIN "CreditAccount" a ON a."id" = NEW."accountId"
    WHERE i."id" = NEW."intentId";

    IF NOT FOUND THEN
        RAISE EXCEPTION 'SponsorCreditCharge references missing audit rows'
            USING ERRCODE = '23503';
    END IF;

    IF
        intent_reservation_id IS DISTINCT FROM NEW."reservationId" OR
        reservation_account_id IS DISTINCT FROM NEW."accountId" OR
        account_user_id IS DISTINCT FROM intent_user_id OR
        intent_chain_id IS DISTINCT FROM NEW."chainId" OR
        intent_tx_hash IS NULL OR
        lower(intent_tx_hash) IS DISTINCT FROM lower(NEW."txHash") OR
        intent_status NOT IN ('arbitrum_confirmed', 'hyperliquid_pending', 'completed') OR
        intent_receipt_block IS NULL OR
        intent_gas_used IS DISTINCT FROM NEW."gasUsed" OR
        intent_effective_gas_price IS DISTINCT FROM NEW."effectiveGasPrice" OR
        reservation_status IS DISTINCT FROM 'settled' OR
        reservation_charged_micro IS DISTINCT FROM NEW."amountMicro" OR
        intent_charge_credits <= 0 OR
        NEW."amountMicro" IS DISTINCT FROM intent_charge_credits::BIGINT * 1000000
    THEN
        RAISE EXCEPTION 'SponsorCreditCharge does not match its verified intent and reservation'
            USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
END;
$$;

CREATE TRIGGER "SponsorCreditCharge_guard_insert"
BEFORE INSERT ON "SponsorCreditCharge"
FOR EACH ROW EXECUTE FUNCTION "guardSponsorCreditChargeInsert"();

CREATE OR REPLACE FUNCTION "rejectSponsorCreditChargeMutation"()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'SponsorCreditCharge rows are append-only'
        USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER "SponsorCreditCharge_guard_update_delete"
BEFORE UPDATE OR DELETE ON "SponsorCreditCharge"
FOR EACH ROW EXECUTE FUNCTION "rejectSponsorCreditChargeMutation"();
