CREATE TABLE "ResearchRun" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "promptHash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'running',
    "resultId" TEXT,
    "errorCode" TEXT,
    "nextSequence" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "ResearchRun_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ResearchRun_valid_status" CHECK ("status" IN ('running', 'completed', 'failed')),
    CONSTRAINT "ResearchRun_valid_sequence" CHECK ("nextSequence" > 0),
    CONSTRAINT "ResearchRun_valid_prompt_hash" CHECK ("promptHash" ~ '^[a-f0-9]{64}$'),
    CONSTRAINT "ResearchRun_valid_terminal" CHECK (
        ("status" = 'running' AND "completedAt" IS NULL AND "errorCode" IS NULL) OR
        ("status" = 'completed' AND "completedAt" IS NOT NULL AND "resultId" IS NOT NULL AND "errorCode" IS NULL) OR
        ("status" = 'failed' AND "completedAt" IS NOT NULL AND "resultId" IS NULL AND "errorCode" IS NOT NULL)
    )
);

CREATE TABLE "ResearchRunEvent" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "phase" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ResearchRunEvent_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ResearchRunEvent_positive_sequence" CHECK ("sequence" > 0),
    CONSTRAINT "ResearchRunEvent_valid_type" CHECK ("type" IN ('accepted', 'scope', 'data_source', 'snapshot', 'model', 'validation', 'artifact', 'completed', 'failed')),
    CONSTRAINT "ResearchRunEvent_valid_phase" CHECK ("phase" IN ('scope', 'data', 'synthesis', 'validation', 'artifact')),
    CONSTRAINT "ResearchRunEvent_valid_status" CHECK ("status" IN ('started', 'completed', 'failed'))
);

CREATE UNIQUE INDEX "ResearchRun_userId_requestId_key" ON "ResearchRun"("userId", "requestId");
CREATE INDEX "ResearchRun_userId_createdAt_idx" ON "ResearchRun"("userId", "createdAt");
CREATE INDEX "ResearchRun_status_createdAt_idx" ON "ResearchRun"("status", "createdAt");
CREATE INDEX "ResearchRun_resultId_idx" ON "ResearchRun"("resultId");
CREATE UNIQUE INDEX "ResearchRunEvent_runId_sequence_key" ON "ResearchRunEvent"("runId", "sequence");
CREATE INDEX "ResearchRunEvent_runId_sequence_idx" ON "ResearchRunEvent"("runId", "sequence");

ALTER TABLE "ResearchRun"
    ADD CONSTRAINT "ResearchRun_userId_fkey"
    FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ResearchRun"
    ADD CONSTRAINT "ResearchRun_resultId_fkey"
    FOREIGN KEY ("resultId") REFERENCES "AgentDecision"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ResearchRunEvent"
    ADD CONSTRAINT "ResearchRunEvent_runId_fkey"
    FOREIGN KEY ("runId") REFERENCES "ResearchRun"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE FUNCTION "denyResearchRunEventMutation"() RETURNS trigger AS $$
BEGIN
    RAISE EXCEPTION 'ResearchRunEvent is append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "ResearchRunEvent_append_only"
BEFORE UPDATE OR DELETE ON "ResearchRunEvent"
FOR EACH ROW EXECUTE FUNCTION "denyResearchRunEventMutation"();
