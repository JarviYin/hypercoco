-- CreateTable
CREATE TABLE "DevTicket" (
    "id" TEXT NOT NULL,
    "loopActionId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "problem" TEXT NOT NULL,
    "proposal" TEXT NOT NULL,
    "outOfScope" TEXT NOT NULL,
    "surface" TEXT NOT NULL,
    "acceptance" TEXT[] NOT NULL,
    "steps" TEXT[] NOT NULL,
    "riskFlags" TEXT[] NOT NULL,
    "estimate" TEXT NOT NULL,
    "dependsOn" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "bounceNote" TEXT,
    "ticketedAt" TIMESTAMP(3),
    "qaAt" TIMESTAMP(3),
    "doneAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DevTicket_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DevTicket_loopActionId_key" ON "DevTicket"("loopActionId");

-- CreateIndex
CREATE INDEX "DevTicket_status_createdAt_idx" ON "DevTicket"("status", "createdAt");
