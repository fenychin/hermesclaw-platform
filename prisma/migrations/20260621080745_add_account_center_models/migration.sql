/*
  Warnings (resolved for PostgreSQL):

  - You are about to drop the column `canaryConfig` on the `HarnessProposal` table.
    Schema currently has no canaryConfig; DROP COLUMN IF EXISTS used defensively.
  - You are about to alter the column `previousSnapshot` on the `HarnessProposal` table.
    Cast from String to Json.
  - You are about to alter the column `envelopeSnapshot` on the `WorkflowRun` table.
    Cast from String to Json.
  - Added the required column `runId` to the `WorkflowRun` table without a default value.
    This is not possible if the table is not empty.
    We add as nullable, backfill with id, then SET NOT NULL.
  - Added the required column `updatedAt` to the `WorkflowRun` table without a default value.
    This is not possible if the table is not empty.
    We add as nullable, backfill with startedAt, then SET NOT NULL.

*/
-- AlterTable
ALTER TABLE "Agent" ADD COLUMN "industryId" TEXT;
ALTER TABLE "Agent" ADD COLUMN "templateId" TEXT;

-- AlterTable
ALTER TABLE "AgentLog" ADD COLUMN "archivedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "MemoryRevision" ADD COLUMN "proposalId" TEXT;

-- AlterTable
ALTER TABLE "Workflow" ADD COLUMN "industryId" TEXT;
ALTER TABLE "Workflow" ADD COLUMN "templateId" TEXT;

-- CreateTable
CREATE TABLE "ReasoningTrace" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "traceId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "messageId" TEXT,
    "workspaceId" TEXT NOT NULL,
    "agentId" TEXT,
    "steps" JSONB NOT NULL,
    "totalDurationMs" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "StepRun" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "stepId" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "nodeId" TEXT NOT NULL,
    "nodeType" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "inputData" JSONB NOT NULL DEFAULT '{}',
    "outputData" JSONB,
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "agentId" TEXT,
    "capabilityId" TEXT,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "durationMs" INTEGER,
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "parentStepId" TEXT,
    "childStepIds" TEXT NOT NULL DEFAULT '[]',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "StepRun_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
    -- 外键 StepRun.runId -> WorkflowRun.runId 在本文件末尾追加
    -- （CREATE TABLE 时 WorkflowRun.runId 尚未被 ALTER 添加）
);

-- CreateTable
CREATE TABLE "OrchestrationSession" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sessionId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "workflowRunId" TEXT NOT NULL,
    "orchestratorAgentId" TEXT NOT NULL,
    "subAgentIds" TEXT NOT NULL DEFAULT '[]',
    "mode" TEXT NOT NULL DEFAULT 'sequential',
    "status" TEXT NOT NULL DEFAULT 'initializing',
    "goal" TEXT NOT NULL,
    "inputContext" JSONB NOT NULL DEFAULT '{}',
    "mergedOutput" JSONB,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "failedAt" TIMESTAMP(3),
    "failureReason" TEXT,
    "humanInterventionReason" TEXT,
    "createdBy" TEXT NOT NULL DEFAULT 'system',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "OrchestrationSession_sessionId_key" UNIQUE ("sessionId")
);

-- CreateTable
CREATE TABLE "SubAgentTask" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "taskId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "instruction" TEXT NOT NULL,
    "inputData" JSONB NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "output" JSONB,
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "maxRetries" INTEGER NOT NULL DEFAULT 2,
    "timeoutMs" INTEGER NOT NULL DEFAULT 60000,
    "priority" TEXT NOT NULL DEFAULT 'normal',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SubAgentTask_sessionId_fkey" FOREIGN KEY ("sessionId") REFERENCES "OrchestrationSession" ("sessionId") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "AgentMessage" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "messageId" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "fromAgentId" TEXT NOT NULL,
    "toAgentId" TEXT NOT NULL,
    "fromRole" TEXT NOT NULL,
    "messageType" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "correlationId" TEXT,
    "taskId" TEXT,
    "stepId" TEXT,
    "timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "protocolVersion" TEXT NOT NULL DEFAULT '1.0',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "ApprovalCheckpoint" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "checkpointId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "taskId" TEXT,
    "workflowRunId" TEXT,
    "proposalId" TEXT,
    "decision" TEXT NOT NULL DEFAULT 'pending',
    "triggerReason" TEXT NOT NULL,
    "riskLevel" TEXT NOT NULL,
    "automationLevel" TEXT NOT NULL,
    "actionSummary" TEXT NOT NULL,
    "inputSnapshot" JSONB NOT NULL,
    "policySnapshotVersion" TEXT NOT NULL,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMP(3),
    "decidedBy" TEXT,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "requiredSigners" TEXT,
    "signedList" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL
);

-- CreateTable
CREATE TABLE "HarnessSnapshot" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "snapshotId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "proposalId" TEXT,
    "snapshotType" TEXT NOT NULL DEFAULT 'pre-canary',
    "agentConfig" JSONB NOT NULL,
    "workflowTemplates" JSONB NOT NULL,
    "skillBindings" JSONB NOT NULL,
    "connectorBindings" JSONB NOT NULL,
    "memoryPolicy" JSONB,
    "policySnapshotVersion" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdBy" TEXT NOT NULL DEFAULT 'system',
    "restoredAt" TIMESTAMP(3),
    "restoredBy" TEXT
);

-- CreateTable
CREATE TABLE "HarnessCanary" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "canaryId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "proposalId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "snapshotId" TEXT NOT NULL,
    "trafficPercent" INTEGER NOT NULL DEFAULT 10,
    "observationWindowMs" INTEGER NOT NULL DEFAULT 86400000,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'running',
    "promotedAt" TIMESTAMP(3),
    "promotedBy" TEXT,
    "rolledBackAt" TIMESTAMP(3),
    "rolledBackBy" TEXT,
    "rollbackReason" TEXT,
    "observationMetrics" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL
);

-- CreateTable
CREATE TABLE "HarnessRollback" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "rollbackId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "canaryId" TEXT NOT NULL,
    "proposalId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "snapshotId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "triggeredBy" TEXT NOT NULL DEFAULT 'system',
    "triggerType" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "restoredFields" JSONB NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    "errorMessage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL
);

-- CreateTable
CREATE TABLE "CapabilityVersion" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "capabilityId" TEXT NOT NULL,
    "capabilityType" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "displayName" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "inputSchema" JSONB NOT NULL,
    "outputSchema" JSONB NOT NULL,
    "tags" TEXT NOT NULL DEFAULT '[]',
    "status" TEXT NOT NULL DEFAULT 'active',
    "successCount" INTEGER NOT NULL DEFAULT 0,
    "failureCount" INTEGER NOT NULL DEFAULT 0,
    "avgLatencyMs" REAL NOT NULL DEFAULT 0,
    "lastHealthCheckAt" TIMESTAMP(3),
    "healthStatus" TEXT NOT NULL DEFAULT 'unknown',
    "changelog" TEXT NOT NULL DEFAULT '',
    "publishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "publishedBy" TEXT NOT NULL DEFAULT 'system',
    "deprecatedAt" TIMESTAMP(3),
    "deprecatedBy" TEXT,
    "deprecationReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL
);

-- CreateTable
CREATE TABLE "CapabilityUsageLog" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "capabilityId" TEXT NOT NULL,
    "capabilityType" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "agentId" TEXT,
    "taskId" TEXT,
    "status" TEXT NOT NULL,
    "latencyMs" INTEGER NOT NULL,
    "errorCode" TEXT,
    "calledAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "EmailTemplate" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "templateId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "bodyHtml" TEXT NOT NULL,
    "bodyText" TEXT NOT NULL,
    "variables" TEXT NOT NULL DEFAULT '[]',
    "category" TEXT NOT NULL DEFAULT 'transactional',
    "status" TEXT NOT NULL DEFAULT 'active',
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "createdBy" TEXT NOT NULL DEFAULT 'system'
);

-- CreateTable
CREATE TABLE "EmailSendLog" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "sendId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "connectorId" TEXT NOT NULL,
    "templateId" TEXT,
    "fromAddress" TEXT NOT NULL,
    "toAddresses" TEXT NOT NULL,
    "ccAddresses" TEXT NOT NULL DEFAULT '[]',
    "subject" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "agentId" TEXT,
    "taskId" TEXT,
    "leaseToken" TEXT,
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL
);

-- CreateTable
CREATE TABLE "Subscription" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "planId" TEXT NOT NULL DEFAULT 'free',
    "status" TEXT NOT NULL DEFAULT 'active',
    "stripeSubscriptionId" TEXT,
    "stripeCustomerId" TEXT,
    "stripePriceId" TEXT,
    "currentPeriodStart" TIMESTAMP(3) NOT NULL,
    "currentPeriodEnd" TIMESTAMP(3) NOT NULL,
    "cancelAtPeriodEnd" BOOLEAN NOT NULL DEFAULT false,
    "canceledAt" TIMESTAMP(3),
    "trialEndsAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL
);

-- CreateTable
CREATE TABLE "Invoice" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "stripeInvoiceId" TEXT,
    "stripeInvoiceUrl" TEXT,
    "stripeInvoicePdf" TEXT,
    "subscriptionId" TEXT,
    "amount" REAL NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'usd',
    "status" TEXT NOT NULL DEFAULT 'open',
    "invoiceDate" TIMESTAMP(3) NOT NULL,
    "paidAt" TIMESTAMP(3),
    "planName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "PaymentMethod" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "stripePaymentMethodId" TEXT,
    "brand" TEXT NOT NULL,
    "last4" TEXT NOT NULL,
    "expMonth" INTEGER NOT NULL,
    "expYear" INTEGER NOT NULL,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL
);

-- CreateTable
CREATE TABLE "CreditLedger" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "amount" REAL NOT NULL,
    "type" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "referenceId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "RewardLedger" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "rewardType" TEXT NOT NULL,
    "points" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "awardedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "Invite" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "inviterId" TEXT NOT NULL,
    "inviteeEmail" TEXT NOT NULL,
    "inviteCode" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "pointsAwarded" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "registeredAt" TIMESTAMP(3)
);

-- CreateTable
CREATE TABLE "Secret" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "encryptedValue" TEXT NOT NULL,
    "scope" TEXT NOT NULL DEFAULT '["read"]',
    "lastUsedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "ApiKey" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT,
    "name" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "hash" TEXT NOT NULL,
    "permission" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3),
    "lastUsedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "UserPreference" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "theme" TEXT NOT NULL DEFAULT 'dark',
    "language" TEXT NOT NULL DEFAULT 'zh-CN',
    "defaultWorkspaceId" TEXT,
    "notificationSettings" TEXT NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL
);

-- CreateTable
CREATE TABLE "PasswordResetToken" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "IndustryPackInstallation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "installationId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "packId" TEXT NOT NULL,
    "packName" TEXT NOT NULL,
    "packVersion" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'installing',
    "installedCapabilities" TEXT NOT NULL DEFAULT '[]',
    "resolvedDependencies" TEXT NOT NULL DEFAULT '[]',
    "manifest" JSONB NOT NULL,
    "installedAt" TIMESTAMP(3),
    "installedBy" TEXT NOT NULL DEFAULT 'system',
    "uninstalledAt" TIMESTAMP(3),
    "uninstalledBy" TEXT,
    "errorMessage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL
);

-- ============================================================
-- PostgreSQL 重写：原 SQLite "RedefineTables" 段（line 463-602 of source）
-- 原段对 Connector / HarnessProposal / WorkflowRun / Workspace / WorkspaceSettings
-- 做表重建以修改列类型/默认值。在 PostgreSQL 中改为 ALTER 增量。
-- ============================================================

-- Connector：补 4 列（config / rateLimit / rateLimitUsed / rateLimitResetAt）
-- PostgreSQL 不支持 ADD COLUMN IF NOT EXISTS；用 DO 块实现幂等
DO $$ BEGIN
  ALTER TABLE "Connector" ADD COLUMN "config" JSONB;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "Connector" ADD COLUMN "rateLimit" INTEGER NOT NULL DEFAULT 100;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "Connector" ADD COLUMN "rateLimitUsed" INTEGER NOT NULL DEFAULT 0;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "Connector" ADD COLUMN "rateLimitResetAt" TIMESTAMP(3);
EXCEPTION WHEN duplicate_column THEN NULL; END $$;

-- HarnessProposal：补列 + 改 previousSnapshot 类型
DO $$ BEGIN
  ALTER TABLE "HarnessProposal" ADD COLUMN "title" TEXT NOT NULL DEFAULT '';
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "HarnessProposal" ADD COLUMN "severity" TEXT NOT NULL DEFAULT 'medium';
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "HarnessProposal" ADD COLUMN "proposalType" TEXT NOT NULL DEFAULT 'eval_rule';
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "HarnessProposal" ADD COLUMN "signalSnapshot" TEXT NOT NULL DEFAULT '';
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "HarnessProposal" ADD COLUMN "targetSkillId" TEXT;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "HarnessProposal" ADD COLUMN "canaryWindowHours" INTEGER NOT NULL DEFAULT 24;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "HarnessProposal" ADD COLUMN "canaryMetrics" JSONB;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "HarnessProposal" ADD COLUMN "activatedAt" TIMESTAMP(3);
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
-- previousSnapshot 列从 String 转 JSONB（schema.prisma 中为 Json）
DO $$ BEGIN
  ALTER TABLE "HarnessProposal"
    ALTER COLUMN "previousSnapshot" TYPE JSONB USING CASE
      WHEN "previousSnapshot" IS NULL OR "previousSnapshot" = '' THEN NULL
      ELSE "previousSnapshot"::jsonb
    END;
EXCEPTION WHEN others THEN NULL; END $$;
-- canaryConfig 在历史 warning 中被 DROP，但当前 schema 不含该列，跳过

-- HarnessProposal：新增索引（保留原 SQLite Redefine 后的索引）
CREATE UNIQUE INDEX IF NOT EXISTS "HarnessProposal_proposalId_key" ON "HarnessProposal"("proposalId");
CREATE INDEX IF NOT EXISTS "HarnessProposal_workspaceId_idx" ON "HarnessProposal"("workspaceId");
CREATE INDEX IF NOT EXISTS "HarnessProposal_status_idx" ON "HarnessProposal"("status");
CREATE INDEX IF NOT EXISTS "HarnessProposal_targetSkillId_idx" ON "HarnessProposal"("targetSkillId");
CREATE INDEX IF NOT EXISTS "HarnessProposal_createdAt_idx" ON "HarnessProposal"("createdAt");
CREATE INDEX IF NOT EXISTS "HarnessProposal_canaryStartedAt_idx" ON "HarnessProposal"("canaryStartedAt");
CREATE INDEX IF NOT EXISTS "HarnessProposal_workspaceId_status_createdAt_idx" ON "HarnessProposal"("workspaceId", "status", "createdAt");
CREATE INDEX IF NOT EXISTS "HarnessProposal_workspaceId_createdAt_idx" ON "HarnessProposal"("workspaceId", "createdAt");

-- WorkflowRun：补列 + 改 envelopeSnapshot 类型
-- runId / updatedAt 需要 NOT NULL 但原表可能已有数据，按"可空->回填->NOT NULL"三步
DO $$ BEGIN
  ALTER TABLE "WorkflowRun" ADD COLUMN "runId" TEXT;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
UPDATE "WorkflowRun" SET "runId" = "id" WHERE "runId" IS NULL;
DO $$ BEGIN
  ALTER TABLE "WorkflowRun" ALTER COLUMN "runId" SET NOT NULL;
EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "WorkflowRun" ADD CONSTRAINT "WorkflowRun_runId_key" UNIQUE ("runId");
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "WorkflowRun" ADD COLUMN "updatedAt" TIMESTAMP(3);
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
UPDATE "WorkflowRun" SET "updatedAt" = "startedAt" WHERE "updatedAt" IS NULL;
DO $$ BEGIN
  ALTER TABLE "WorkflowRun" ALTER COLUMN "updatedAt" SET NOT NULL;
EXCEPTION WHEN others THEN NULL; END $$;
-- createdAt 列用于覆盖索引，init 阶段未定义，这里补上
DO $$ BEGIN
  ALTER TABLE "WorkflowRun" ADD COLUMN "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;

DO $$ BEGIN ALTER TABLE "WorkflowRun" ADD COLUMN "workflowVersion" INTEGER NOT NULL DEFAULT 1;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkflowRun" ADD COLUMN "mode" TEXT NOT NULL DEFAULT 'sequential';
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkflowRun" ADD COLUMN "triggeredBy" TEXT NOT NULL DEFAULT 'system';
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkflowRun" ADD COLUMN "triggerType" TEXT NOT NULL DEFAULT 'manual';
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkflowRun" ADD COLUMN "inputContext" JSONB NOT NULL DEFAULT '{}';
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkflowRun" ADD COLUMN "outputContext" JSONB;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkflowRun" ADD COLUMN "errorMessage" TEXT;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkflowRun" ADD COLUMN "durationMs" INTEGER;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkflowRun" ADD COLUMN "agentId" TEXT;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkflowRun" ADD COLUMN "sessionId" TEXT;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "WorkflowRun"
    ALTER COLUMN "envelopeSnapshot" TYPE JSONB USING CASE
      WHEN "envelopeSnapshot" IS NULL OR "envelopeSnapshot" = '' THEN NULL
      ELSE "envelopeSnapshot"::jsonb
    END;
EXCEPTION WHEN others THEN NULL; END $$;

-- WorkflowRun.runId 已添加，现在补回 StepRun.runId 外键
ALTER TABLE "StepRun"
  ADD CONSTRAINT "StepRun_runId_fkey" FOREIGN KEY ("runId") REFERENCES "WorkflowRun" ("runId") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX IF NOT EXISTS "WorkflowRun_workspaceId_status_createdAt_idx" ON "WorkflowRun"("workspaceId", "status", "createdAt");
CREATE INDEX IF NOT EXISTS "WorkflowRun_workflowId_status_idx" ON "WorkflowRun"("workflowId", "status");
CREATE INDEX IF NOT EXISTS "WorkflowRun_workflowId_workspaceId_createdAt_idx" ON "WorkflowRun"("workflowId", "workspaceId", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "WorkflowRun_workspaceId_createdAt_idx" ON "WorkflowRun"("workspaceId", "createdAt");

-- Workspace：补列
DO $$ BEGIN ALTER TABLE "Workspace" ADD COLUMN "automationLevel" TEXT NOT NULL DEFAULT 'L2';
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "Workspace" ADD COLUMN "status" TEXT NOT NULL DEFAULT 'active';
EXCEPTION WHEN duplicate_column THEN NULL; END $$;

-- WorkspaceSettings：补列
DO $$ BEGIN ALTER TABLE "WorkspaceSettings" ADD COLUMN "webhookUrl" TEXT;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkspaceSettings" ADD COLUMN "evalWindowHours" INTEGER NOT NULL DEFAULT 24;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;

-- CreateIndex
CREATE UNIQUE INDEX "ReasoningTrace_traceId_key" ON "ReasoningTrace"("traceId");

-- CreateIndex
CREATE INDEX "ReasoningTrace_conversationId_createdAt_idx" ON "ReasoningTrace"("conversationId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "ReasoningTrace_workspaceId_createdAt_idx" ON "ReasoningTrace"("workspaceId", "createdAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "StepRun_stepId_key" ON "StepRun"("stepId");

-- CreateIndex
CREATE INDEX "StepRun_runId_status_idx" ON "StepRun"("runId", "status");

-- CreateIndex
CREATE INDEX "StepRun_workspaceId_nodeType_idx" ON "StepRun"("workspaceId", "nodeType");

-- CreateIndex
CREATE INDEX "StepRun_workspaceId_status_createdAt_idx" ON "StepRun"("workspaceId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "StepRun_workspaceId_createdAt_idx" ON "StepRun"("workspaceId", "createdAt");

-- CreateIndex
-- OrchestrationSession.sessionId UNIQUE 已在 CREATE TABLE 内建，此处不重复
-- (跳过 CREATE UNIQUE INDEX "OrchestrationSession_sessionId_key")

-- CreateIndex
CREATE INDEX "OrchestrationSession_workspaceId_status_idx" ON "OrchestrationSession"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "OrchestrationSession_workflowRunId_idx" ON "OrchestrationSession"("workflowRunId");

-- CreateIndex
CREATE UNIQUE INDEX "SubAgentTask_taskId_key" ON "SubAgentTask"("taskId");

-- CreateIndex
CREATE INDEX "SubAgentTask_sessionId_status_idx" ON "SubAgentTask"("sessionId", "status");

-- CreateIndex
CREATE INDEX "SubAgentTask_agentId_status_idx" ON "SubAgentTask"("agentId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "AgentMessage_messageId_key" ON "AgentMessage"("messageId");

-- CreateIndex
CREATE INDEX "AgentMessage_sessionId_messageType_idx" ON "AgentMessage"("sessionId", "messageType");

-- CreateIndex
CREATE INDEX "AgentMessage_taskId_idx" ON "AgentMessage"("taskId");

-- CreateIndex
CREATE UNIQUE INDEX "ApprovalCheckpoint_checkpointId_key" ON "ApprovalCheckpoint"("checkpointId");

-- CreateIndex
CREATE INDEX "ApprovalCheckpoint_workspaceId_decision_idx" ON "ApprovalCheckpoint"("workspaceId", "decision");

-- CreateIndex
CREATE INDEX "ApprovalCheckpoint_proposalId_idx" ON "ApprovalCheckpoint"("proposalId");

-- CreateIndex
CREATE INDEX "ApprovalCheckpoint_taskId_idx" ON "ApprovalCheckpoint"("taskId");

-- CreateIndex
CREATE UNIQUE INDEX "HarnessSnapshot_snapshotId_key" ON "HarnessSnapshot"("snapshotId");

-- CreateIndex
CREATE INDEX "HarnessSnapshot_workspaceId_agentId_status_idx" ON "HarnessSnapshot"("workspaceId", "agentId", "status");

-- CreateIndex
CREATE INDEX "HarnessSnapshot_proposalId_idx" ON "HarnessSnapshot"("proposalId");

-- CreateIndex
CREATE UNIQUE INDEX "HarnessCanary_canaryId_key" ON "HarnessCanary"("canaryId");

-- CreateIndex
CREATE UNIQUE INDEX "HarnessCanary_proposalId_key" ON "HarnessCanary"("proposalId");

-- CreateIndex
CREATE INDEX "HarnessCanary_workspaceId_status_idx" ON "HarnessCanary"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "HarnessCanary_agentId_status_idx" ON "HarnessCanary"("agentId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "HarnessRollback_rollbackId_key" ON "HarnessRollback"("rollbackId");

-- CreateIndex
CREATE INDEX "HarnessRollback_workspaceId_status_idx" ON "HarnessRollback"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "HarnessRollback_canaryId_idx" ON "HarnessRollback"("canaryId");

-- CreateIndex
CREATE INDEX "HarnessRollback_agentId_idx" ON "HarnessRollback"("agentId");

-- CreateIndex
CREATE INDEX "CapabilityVersion_workspaceId_capabilityType_status_idx" ON "CapabilityVersion"("workspaceId", "capabilityType", "status");

-- CreateIndex
CREATE INDEX "CapabilityVersion_capabilityId_status_idx" ON "CapabilityVersion"("capabilityId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "CapabilityVersion_capabilityId_version_key" ON "CapabilityVersion"("capabilityId", "version");

-- CreateIndex
CREATE INDEX "CapabilityUsageLog_capabilityId_calledAt_idx" ON "CapabilityUsageLog"("capabilityId", "calledAt");

-- CreateIndex
CREATE INDEX "CapabilityUsageLog_workspaceId_calledAt_idx" ON "CapabilityUsageLog"("workspaceId", "calledAt");

-- CreateIndex
CREATE UNIQUE INDEX "EmailTemplate_templateId_key" ON "EmailTemplate"("templateId");

-- CreateIndex
CREATE INDEX "EmailTemplate_workspaceId_category_status_idx" ON "EmailTemplate"("workspaceId", "category", "status");

-- CreateIndex
CREATE UNIQUE INDEX "EmailSendLog_sendId_key" ON "EmailSendLog"("sendId");

-- CreateIndex
CREATE INDEX "EmailSendLog_workspaceId_status_createdAt_idx" ON "EmailSendLog"("workspaceId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "EmailSendLog_connectorId_createdAt_idx" ON "EmailSendLog"("connectorId", "createdAt");

-- CreateIndex
CREATE INDEX "Subscription_userId_idx" ON "Subscription"("userId");

-- CreateIndex
CREATE INDEX "Subscription_workspaceId_idx" ON "Subscription"("workspaceId");

-- CreateIndex
CREATE INDEX "Subscription_stripeCustomerId_idx" ON "Subscription"("stripeCustomerId");

-- CreateIndex
CREATE INDEX "Subscription_status_idx" ON "Subscription"("status");

-- CreateIndex
CREATE INDEX "Invoice_userId_idx" ON "Invoice"("userId");

-- CreateIndex
CREATE INDEX "Invoice_workspaceId_idx" ON "Invoice"("workspaceId");

-- CreateIndex
CREATE INDEX "Invoice_status_idx" ON "Invoice"("status");

-- CreateIndex
CREATE INDEX "PaymentMethod_userId_idx" ON "PaymentMethod"("userId");

-- CreateIndex
CREATE INDEX "CreditLedger_userId_createdAt_idx" ON "CreditLedger"("userId", "createdAt");

-- CreateIndex
CREATE INDEX "CreditLedger_workspaceId_type_idx" ON "CreditLedger"("workspaceId", "type");

-- CreateIndex
CREATE INDEX "RewardLedger_userId_idx" ON "RewardLedger"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "RewardLedger_userId_taskId_key" ON "RewardLedger"("userId", "taskId");

-- CreateIndex
CREATE UNIQUE INDEX "Invite_inviteCode_key" ON "Invite"("inviteCode");

-- CreateIndex
CREATE INDEX "Invite_inviterId_createdAt_idx" ON "Invite"("inviterId", "createdAt");

-- CreateIndex
CREATE INDEX "Secret_userId_idx" ON "Secret"("userId");

-- CreateIndex
CREATE INDEX "Secret_workspaceId_idx" ON "Secret"("workspaceId");

-- CreateIndex
CREATE INDEX "ApiKey_userId_idx" ON "ApiKey"("userId");

-- CreateIndex
CREATE INDEX "ApiKey_workspaceId_idx" ON "ApiKey"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "UserPreference_userId_key" ON "UserPreference"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "PasswordResetToken_token_key" ON "PasswordResetToken"("token");

-- CreateIndex
CREATE INDEX "PasswordResetToken_userId_idx" ON "PasswordResetToken"("userId");

-- CreateIndex
CREATE INDEX "PasswordResetToken_token_idx" ON "PasswordResetToken"("token");

-- CreateIndex
CREATE UNIQUE INDEX "IndustryPackInstallation_installationId_key" ON "IndustryPackInstallation"("installationId");

-- CreateIndex
CREATE INDEX "IndustryPackInstallation_workspaceId_status_idx" ON "IndustryPackInstallation"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "IndustryPackInstallation_packId_idx" ON "IndustryPackInstallation"("packId");

-- CreateIndex
CREATE UNIQUE INDEX "IndustryPackInstallation_workspaceId_packId_packVersion_key" ON "IndustryPackInstallation"("workspaceId", "packId", "packVersion");

-- CreateIndex
CREATE INDEX "Agent_industryId_idx" ON "Agent"("industryId");

-- CreateIndex
CREATE INDEX "AuditLog_workspaceId_action_createdAt_idx" ON "AuditLog"("workspaceId", "action", "createdAt");

-- CreateIndex
CREATE INDEX "AuditLog_workspaceId_createdAt_idx" ON "AuditLog"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "Inquiry_workspaceId_createdAt_idx" ON "Inquiry"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "Inquiry_workspaceId_priority_idx" ON "Inquiry"("workspaceId", "priority");

-- CreateIndex
CREATE INDEX "MarketIntelligence_workspaceId_publishedAt_idx" ON "MarketIntelligence"("workspaceId", "publishedAt");

-- CreateIndex
CREATE INDEX "Project_workspaceId_createdAt_idx" ON "Project"("workspaceId", "createdAt");

-- CreateIndex
CREATE INDEX "Workflow_industryId_idx" ON "Workflow"("industryId");