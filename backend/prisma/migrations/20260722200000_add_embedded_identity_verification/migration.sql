-- Durable proof that this user completed the server-verified Embedded Wallets
-- Google/passwordless identity flow. NULL keeps existing wallet-only users
-- ineligible until they complete a fresh identity verification.
ALTER TABLE "User"
    ADD COLUMN "embeddedIdentityVerifiedAt" TIMESTAMP(3);
