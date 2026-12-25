ALTER TABLE "CreditPurchase"
ADD COLUMN "manualReviewReason" TEXT;

ALTER TABLE "CreditPaymentEvent"
ADD COLUMN "network" TEXT,
ADD COLUMN "txHash" TEXT;

-- Checkout creation uses a pre-provider state so a process failure can be
-- recovered without accidentally issuing a second invoice.
ALTER TABLE "CreditPurchase"
DROP CONSTRAINT IF EXISTS "CreditPurchase_valid_status";

ALTER TABLE "CreditPurchase"
ADD CONSTRAINT "CreditPurchase_valid_status"
CHECK ("status" IN ('creating', 'pending', 'paid', 'expired', 'failed', 'refunded'));
