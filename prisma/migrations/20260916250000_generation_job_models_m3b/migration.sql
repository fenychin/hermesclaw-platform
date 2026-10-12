-- GenerationJob + ActionReceipt extension (Prompt 5 / M3-B: generation
-- orchestration layer). generation_jobs is a new content-factory domain table
-- (no FK by design, referential integrity checked at the service layer, same
-- decision rationale as campaigns / creative_briefs). idempotencyKey is
-- unique per workspace: duplicate dispatch returns the existing job without
-- re-execution or double charging (atomic guard enforced by the DB, fixing
-- the find-then-create race of the workflow engine). inputSnapshot is an
-- immutable input snapshot (compiledPrompt + inputVersionSnapshot +
-- providerOptions, no update path in the service layer). RUNNING jobs past
-- deadlineAt are reaped to FAILED(JOB_TIMEOUT) by the stale cron (lightweight
-- self-built orchestrator: orphaned RUNNING rows after a restart are reaped,
-- users resume via explicit retry). action_receipts gains 4 nullable columns
-- for the content-factory receipt extension (compiledPrompt / modelParams /
-- inputVersionSnapshot / outputAssetIds); taskId carries generation_jobs.id
-- for content-factory receipts and workflowRunId stays an empty-string
-- placeholder there (same domain discrimination convention as
-- video_scripts.personaProfileId). durationMs already carries latencyMs.
-- ASCII-only comments by design (Prisma 7 SQL parser misaligns byte offsets
-- on multi-byte characters).

-- CreateTable
CREATE TABLE "generation_jobs" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "campaignId" TEXT,
    "scriptId" TEXT,
    "shotId" TEXT,
    "templateId" TEXT,
    "templateVersion" INTEGER,
    "jobType" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "inputSnapshot" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "costEstimate" DOUBLE PRECISION,
    "actualCost" DOUBLE PRECISION,
    "outputAssetIds" JSONB NOT NULL DEFAULT '[]',
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "idempotencyKey" TEXT NOT NULL,
    "deadlineAt" TIMESTAMP(3),
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "generation_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "generation_jobs_workspaceId_idempotencyKey_key" ON "generation_jobs"("workspaceId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "generation_jobs_workspaceId_status_idx" ON "generation_jobs"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "generation_jobs_scriptId_idx" ON "generation_jobs"("scriptId");

-- CreateIndex
CREATE INDEX "generation_jobs_status_deadlineAt_idx" ON "generation_jobs"("status", "deadlineAt");

-- AlterTable (M3-B content-factory receipt extension, all nullable so
-- workflow-domain receipts stay untouched). Note: ActionReceipt has no
-- @@map, so the physical table name is the case-sensitive "ActionReceipt"
-- (legacy workflow-domain naming convention).
ALTER TABLE "ActionReceipt" ADD COLUMN "compiledPrompt" TEXT;
ALTER TABLE "ActionReceipt" ADD COLUMN "modelParams" JSONB;
ALTER TABLE "ActionReceipt" ADD COLUMN "inputVersionSnapshot" JSONB;
ALTER TABLE "ActionReceipt" ADD COLUMN "outputAssetIds" JSONB;
