-- Durable state for asynchronous user-requested managed-position closes.
-- The engine only ever populates remaining positions reconstructed from this
-- Follow's own successful copy ledger. Ambiguous ownership is blocked rather
-- than inferred from the account's aggregate net position.
ALTER TABLE "Follow"
    ADD COLUMN "closeManagedStatus" TEXT NOT NULL DEFAULT 'requested',
    ADD COLUMN "closeManagedAttemptCount" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "closeManagedLastAttemptAt" TIMESTAMP(3),
    ADD COLUMN "closeManagedLeaseToken" TEXT,
    ADD COLUMN "closeManagedLeaseExpiresAt" TIMESTAMP(3),
    ADD COLUMN "closeManagedBlockedAt" TIMESTAMP(3),
    ADD COLUMN "closeManagedBlockerCode" TEXT,
    ADD COLUMN "closeManagedErrorMessage" TEXT,
    ADD COLUMN "closeManagedRemainingPositions" JSONB;

UPDATE "Follow"
SET "closeManagedStatus" = 'completed'
WHERE "closeManagedCompletedAt" IS NOT NULL;

-- Requests created before durable leases/progress existed have no trustworthy
-- attempt history. Keep them visible, fail closed, and require explicit review
-- instead of letting a newly deployed worker silently submit a stale close.
UPDATE "Follow"
SET
    "closeManagedStatus" = 'blocked',
    "closeManagedBlockedAt" = CURRENT_TIMESTAMP,
    "closeManagedBlockerCode" = 'LEGACY_CLOSE_REQUEST_REQUIRES_REVIEW',
    "closeManagedErrorMessage" = 'This close request predates durable close progress and requires manual review.'
WHERE
    "state" = 'close_requested'
    AND "closeRequestId" IS NOT NULL
    AND "closeManagedCompletedAt" IS NULL;
