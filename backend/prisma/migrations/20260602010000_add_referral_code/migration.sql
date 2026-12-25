-- Add a short, shareable referral code per user (resolved back to an address on bind).
-- Forward-only, non-destructive: a nullable column + unique index. Applied by
-- `prisma migrate deploy` on the next Railway deploy.

-- AlterTable
ALTER TABLE "User" ADD COLUMN "referralCode" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "User_referralCode_key" ON "User"("referralCode");
