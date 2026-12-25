-- CreateTable
CREATE TABLE "LoopAction" (
    "id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "hypothesis" TEXT,
    "targetMetric" TEXT,
    "baselineValue" DOUBLE PRECISION,
    "expectedDelta" TEXT,
    "status" TEXT NOT NULL DEFAULT 'proposed',
    "outcomeValue" DOUBLE PRECISION,
    "outcomeNote" TEXT,
    "decidedAt" TIMESTAMP(3),
    "shippedAt" TIMESTAMP(3),
    "measuredAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LoopAction_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "LoopAction_status_createdAt_idx" ON "LoopAction"("status", "createdAt");

-- CreateIndex
CREATE INDEX "LoopAction_source_createdAt_idx" ON "LoopAction"("source", "createdAt");
