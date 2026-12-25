-- CreateTable
CREATE TABLE "CommunityArtifact" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "decisionId" TEXT NOT NULL,
    "prompt" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "referencePrice" DECIMAL(30,10) NOT NULL,
    "stance" TEXT NOT NULL,
    "confidence" INTEGER NOT NULL,
    "horizon" TEXT NOT NULL,
    "thesis" TEXT NOT NULL,
    "evidence" JSONB NOT NULL,
    "invalidation" TEXT NOT NULL,
    "risks" JSONB NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "dataMode" TEXT NOT NULL,
    "decisionCreatedAt" TIMESTAMP(3) NOT NULL,
    "receipt" JSONB,
    "publishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CommunityArtifact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommunityFork" (
    "id" TEXT NOT NULL,
    "artifactId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommunityFork_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommunityReview" (
    "id" TEXT NOT NULL,
    "artifactId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "verdict" TEXT NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CommunityReview_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CommunityArtifact_userId_decisionId_key" ON "CommunityArtifact"("userId", "decisionId");

-- CreateIndex
CREATE INDEX "CommunityArtifact_publishedAt_idx" ON "CommunityArtifact"("publishedAt");

-- CreateIndex
CREATE INDEX "CommunityArtifact_symbol_stance_idx" ON "CommunityArtifact"("symbol", "stance");

-- CreateIndex
CREATE UNIQUE INDEX "CommunityFork_artifactId_userId_key" ON "CommunityFork"("artifactId", "userId");

-- CreateIndex
CREATE INDEX "CommunityFork_userId_createdAt_idx" ON "CommunityFork"("userId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CommunityReview_artifactId_userId_key" ON "CommunityReview"("artifactId", "userId");

-- CreateIndex
CREATE INDEX "CommunityReview_userId_createdAt_idx" ON "CommunityReview"("userId", "createdAt");

-- AddForeignKey
ALTER TABLE "CommunityArtifact" ADD CONSTRAINT "CommunityArtifact_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityFork" ADD CONSTRAINT "CommunityFork_artifactId_fkey" FOREIGN KEY ("artifactId") REFERENCES "CommunityArtifact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityFork" ADD CONSTRAINT "CommunityFork_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityReview" ADD CONSTRAINT "CommunityReview_artifactId_fkey" FOREIGN KEY ("artifactId") REFERENCES "CommunityArtifact"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityReview" ADD CONSTRAINT "CommunityReview_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
