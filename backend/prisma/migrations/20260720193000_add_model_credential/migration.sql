CREATE TABLE "ModelCredential" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "encryptedKey" TEXT NOT NULL,
    "keyHint" TEXT NOT NULL,
    "label" TEXT,
    "validatedAt" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ModelCredential_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ModelCredential_userId_provider_key"
ON "ModelCredential"("userId", "provider");

CREATE INDEX "ModelCredential_userId_idx" ON "ModelCredential"("userId");

ALTER TABLE "ModelCredential"
ADD CONSTRAINT "ModelCredential_userId_fkey"
FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
