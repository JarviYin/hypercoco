-- CreateTable
CREATE TABLE "AgentPolicy" (
    "id" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "promptAddendum" TEXT NOT NULL,
    "metricBias" TEXT,
    "rationale" TEXT NOT NULL,
    "evolvedFrom" TEXT[] NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AgentPolicy_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AgentPolicy_agentId_version_key" ON "AgentPolicy"("agentId", "version");

-- CreateIndex
CREATE INDEX "AgentPolicy_agentId_status_idx" ON "AgentPolicy"("agentId", "status");
