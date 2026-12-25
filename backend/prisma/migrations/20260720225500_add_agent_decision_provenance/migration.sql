-- CreateTable
CREATE TABLE "AgentDecision" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "card" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentDecision_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AgentPaperReceipt" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "decisionId" TEXT NOT NULL,
    "receipt" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AgentPaperReceipt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AgentDecision_userId_createdAt_idx" ON "AgentDecision"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "AgentPaperReceipt_userId_createdAt_idx" ON "AgentPaperReceipt"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "AgentPaperReceipt_decisionId_idx" ON "AgentPaperReceipt"("decisionId");

-- CreateIndex
CREATE UNIQUE INDEX "CommunityArtifact_decisionId_key" ON "CommunityArtifact"("decisionId");

-- AddForeignKey
ALTER TABLE "AgentDecision" ADD CONSTRAINT "AgentDecision_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentPaperReceipt" ADD CONSTRAINT "AgentPaperReceipt_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AgentPaperReceipt" ADD CONSTRAINT "AgentPaperReceipt_decisionId_fkey" FOREIGN KEY ("decisionId") REFERENCES "AgentDecision"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunityArtifact" ADD CONSTRAINT "CommunityArtifact_decisionId_fkey" FOREIGN KEY ("decisionId") REFERENCES "AgentDecision"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
