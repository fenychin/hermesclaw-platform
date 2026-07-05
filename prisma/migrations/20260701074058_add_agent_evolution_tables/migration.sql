-- AlterTable
ALTER TABLE "AgentLog" ADD COLUMN "workflowRunId" TEXT;

-- AlterTable
ALTER TABLE "AuditLog" ADD COLUMN "workflowRunId" TEXT;

-- CreateTable
CREATE TABLE "FileRecord" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'archive',
    "size" INTEGER NOT NULL,
    "url" TEXT NOT NULL,
    "parseStatus" TEXT NOT NULL DEFAULT 'unparsed',
    "vectorIndexStatus" TEXT NOT NULL DEFAULT 'unindexed',
    "parseSummary" TEXT,
    "tags" TEXT NOT NULL DEFAULT '[]',
    "relatedProjectId" TEXT,
    "versions" TEXT NOT NULL DEFAULT '[]',
    "operatedBy" TEXT NOT NULL DEFAULT '',
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "FileRecord_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "MemoryAccessLog" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL DEFAULT 'default',
    "memoryId" TEXT,
    "query" TEXT NOT NULL,
    "hit" BOOLEAN NOT NULL,
    "recalledCount" INTEGER NOT NULL DEFAULT 0,
    "sourceTaskId" TEXT,
    "sourceStep" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MemoryAccessLog_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "MemoryAccessLog_memoryId_fkey" FOREIGN KEY ("memoryId") REFERENCES "Memory" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "KnowledgeGap" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL DEFAULT 'default',
    "type" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "impact" TEXT NOT NULL,
    "affectedWorkflows" TEXT,
    "suggestedSource" TEXT,
    "status" TEXT NOT NULL DEFAULT 'open',
    "filledByTaskId" TEXT,
    "priority" TEXT NOT NULL DEFAULT 'medium',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "KnowledgeGap_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "SkillBinding" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL DEFAULT 'default',
    "agentId" TEXT NOT NULL,
    "skillId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SkillBinding_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "SkillBinding_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "SkillBinding_skillId_fkey" FOREIGN KEY ("skillId") REFERENCES "Skill" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ActionReceipt" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "receiptId" TEXT NOT NULL,
    "receiptHash" TEXT,
    "taskId" TEXT NOT NULL,
    "workflowRunId" TEXT NOT NULL,
    "connectorId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "executedAt" TIMESTAMP(3) NOT NULL,
    "response" JSONB,
    "errorCode" TEXT,
    "failureReason" TEXT,
    "retryable" BOOLEAN NOT NULL DEFAULT false,
    "durationMs" INTEGER,
    "compensationStrategy" TEXT,
    "version" TEXT NOT NULL DEFAULT '1.0.0',
    "workspaceId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "ExecutionSummary" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "summaryId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "workflowRunId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "finalStatus" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3) NOT NULL,
    "eventCount" INTEGER NOT NULL,
    "receiptHashes" TEXT NOT NULL DEFAULT '[]',
    "error" TEXT,
    "version" TEXT NOT NULL DEFAULT '1.0.0',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "ConnectorLease" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "leaseId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL DEFAULT 'default',
    "connectorId" TEXT NOT NULL,
    "taskId" TEXT,
    "runtimeId" TEXT NOT NULL DEFAULT 'openclaw-runtime',
    "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "scope" TEXT NOT NULL DEFAULT '[]',
    "maxRiskLevel" TEXT NOT NULL DEFAULT 'medium',
    "status" TEXT NOT NULL DEFAULT 'active',
    "version" TEXT NOT NULL DEFAULT '1.0.0',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL
);

-- CreateTable
CREATE TABLE "AgentMemoryEntry" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "patchId" TEXT NOT NULL,
    "agentId" TEXT NOT NULL,
    "sourceTaskId" TEXT NOT NULL,
    "patchLayer" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "content" JSONB NOT NULL,
    "confidence" REAL NOT NULL,
    "ttl" INTEGER NOT NULL,
    "writtenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "auditTraceId" TEXT NOT NULL
);

-- CreateTable
CREATE TABLE "AgentTaskEvaluation" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "agentId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "workflowRunId" TEXT NOT NULL,
    "executedAt" TIMESTAMP(3) NOT NULL,
    "durationMs" INTEGER NOT NULL,
    "kpiSnapshot" JSONB NOT NULL,
    "baselineSnapshot" JSONB NOT NULL,
    "outcomeLabel" TEXT NOT NULL,
    "failureReason" TEXT,
    "memoryPatchSuggestion" JSONB NOT NULL,
    "humanFeedback" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- ============================================================
-- PostgreSQL 重写：原 SQLite "RedefineTables" 段（line 164-460）
-- 原段对 9 张表做表重建以新增列、改默认值、改可空性。
-- 在 PostgreSQL 中改为 ALTER 增量；所有 ADD COLUMN 用 DO 块实现幂等。
-- ============================================================

-- ---------- Connector：补 6 列（source/version/health/packId/requiredAutomationLevel/lastHeartbeatAt） ----------
DO $$ BEGIN ALTER TABLE "Connector" ADD COLUMN "source" TEXT NOT NULL DEFAULT 'custom';
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "Connector" ADD COLUMN "version" TEXT;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "Connector" ADD COLUMN "health" TEXT;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "Connector" ADD COLUMN "packId" TEXT;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "Connector" ADD COLUMN "requiredAutomationLevel" TEXT NOT NULL DEFAULT 'L1';
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "Connector" ADD COLUMN "lastHeartbeatAt" TIMESTAMP(3);
EXCEPTION WHEN duplicate_column THEN NULL; END $$;

-- ---------- HarnessProposal：补 9 列 + 改可空性 + 加 UNIQUE ----------
DO $$ BEGIN ALTER TABLE "HarnessProposal" ADD COLUMN "agentId" TEXT;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "HarnessProposal" ADD COLUMN "triggerData" JSONB;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "HarnessProposal" ADD COLUMN "currentHarnessVersion" TEXT;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "HarnessProposal" ADD COLUMN "proposedChanges" JSONB;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "HarnessProposal" ADD COLUMN "reasoning" TEXT;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "HarnessProposal" ADD COLUMN "riskAssessment" TEXT;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "HarnessProposal" ADD COLUMN "approvalStatus" TEXT DEFAULT 'pending';
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "HarnessProposal" ADD COLUMN "rejectionReason" TEXT;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "HarnessProposal" ADD COLUMN "newHarnessVersion" TEXT;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
-- 改 NOT NULL -> NULL 的列（triggeredBy/triggerReason/problemStatement/proposedChange/rollbackPlan）
DO $$ BEGIN ALTER TABLE "HarnessProposal" ALTER COLUMN "triggeredBy" DROP NOT NULL;
EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "HarnessProposal" ALTER COLUMN "triggerReason" DROP NOT NULL;
EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "HarnessProposal" ALTER COLUMN "problemStatement" DROP NOT NULL;
EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "HarnessProposal" ALTER COLUMN "proposedChange" DROP NOT NULL;
EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "HarnessProposal" ALTER COLUMN "rollbackPlan" DROP NOT NULL;
EXCEPTION WHEN others THEN NULL; END $$;
-- proposedChange 改 JSONB
DO $$ BEGIN
  ALTER TABLE "HarnessProposal"
    ALTER COLUMN "proposedChange" TYPE JSONB USING CASE
      WHEN "proposedChange" IS NULL OR "proposedChange" = '' THEN NULL
      ELSE "proposedChange"::jsonb
    END;
EXCEPTION WHEN others THEN NULL; END $$;
-- 索引（含新增的 agentId_approvalStatus）
CREATE UNIQUE INDEX IF NOT EXISTS "HarnessProposal_proposalId_key" ON "HarnessProposal"("proposalId");
CREATE INDEX IF NOT EXISTS "HarnessProposal_workspaceId_idx" ON "HarnessProposal"("workspaceId");
CREATE INDEX IF NOT EXISTS "HarnessProposal_status_idx" ON "HarnessProposal"("status");
CREATE INDEX IF NOT EXISTS "HarnessProposal_targetSkillId_idx" ON "HarnessProposal"("targetSkillId");
CREATE INDEX IF NOT EXISTS "HarnessProposal_createdAt_idx" ON "HarnessProposal"("createdAt");
CREATE INDEX IF NOT EXISTS "HarnessProposal_canaryStartedAt_idx" ON "HarnessProposal"("canaryStartedAt");
CREATE INDEX IF NOT EXISTS "HarnessProposal_workspaceId_status_createdAt_idx" ON "HarnessProposal"("workspaceId", "status", "createdAt");
CREATE INDEX IF NOT EXISTS "HarnessProposal_workspaceId_createdAt_idx" ON "HarnessProposal"("workspaceId", "createdAt");
CREATE INDEX IF NOT EXISTS "HarnessProposal_agentId_approvalStatus_idx" ON "HarnessProposal"("agentId", "approvalStatus");

-- ---------- Memory：补 taskId + workflowRunId + 后置 FK ----------
DO $$ BEGIN ALTER TABLE "Memory" ADD COLUMN "taskId" TEXT;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "Memory" ADD COLUMN "workflowRunId" TEXT;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
ALTER TABLE "Memory"
  ADD CONSTRAINT "Memory_workflowRunId_fkey" FOREIGN KEY ("workflowRunId") REFERENCES "WorkflowRun" ("runId") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX IF NOT EXISTS "Memory_workspaceId_idx" ON "Memory"("workspaceId");
CREATE INDEX IF NOT EXISTS "Memory_workspaceId_status_idx" ON "Memory"("workspaceId", "status");
CREATE INDEX IF NOT EXISTS "Memory_type_idx" ON "Memory"("type");
CREATE INDEX IF NOT EXISTS "Memory_frozen_idx" ON "Memory"("frozen");
CREATE INDEX IF NOT EXISTS "Memory_projectId_idx" ON "Memory"("projectId");
CREATE INDEX IF NOT EXISTS "Memory_taskId_idx" ON "Memory"("taskId");
CREATE INDEX IF NOT EXISTS "Memory_workflowRunId_idx" ON "Memory"("workflowRunId");

-- ---------- OrchestrationSession：sessionId UNIQUE 已在内联；补 indexes ----------
CREATE INDEX IF NOT EXISTS "OrchestrationSession_workspaceId_status_idx" ON "OrchestrationSession"("workspaceId", "status");
CREATE INDEX IF NOT EXISTS "OrchestrationSession_workflowRunId_idx" ON "OrchestrationSession"("workflowRunId");

-- ---------- Skill：补 3 列（skillMdContent/zipPath/isValid）+ source 默认值变更 ----------
DO $$ BEGIN
  ALTER TABLE "Skill" ALTER COLUMN "source" SET DEFAULT 'CUSTOM';
EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "Skill" ADD COLUMN "skillMdContent" TEXT;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "Skill" ADD COLUMN "zipPath" TEXT;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "Skill" ADD COLUMN "isValid" BOOLEAN NOT NULL DEFAULT true;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
CREATE INDEX IF NOT EXISTS "Skill_workspaceId_idx" ON "Skill"("workspaceId");
CREATE INDEX IF NOT EXISTS "Skill_source_idx" ON "Skill"("source");
CREATE UNIQUE INDEX IF NOT EXISTS "Skill_workspaceId_name_key" ON "Skill"("workspaceId", "name");

-- ---------- StepRun：补 indexes（含新增 status_startedAt）+ sessionId/capabilityId 已存在 ----------
CREATE UNIQUE INDEX IF NOT EXISTS "StepRun_stepId_key" ON "StepRun"("stepId");
CREATE INDEX IF NOT EXISTS "StepRun_runId_status_idx" ON "StepRun"("runId", "status");
CREATE INDEX IF NOT EXISTS "StepRun_workspaceId_nodeType_idx" ON "StepRun"("workspaceId", "nodeType");
CREATE INDEX IF NOT EXISTS "StepRun_workspaceId_status_createdAt_idx" ON "StepRun"("workspaceId", "status", "createdAt");
CREATE INDEX IF NOT EXISTS "StepRun_workspaceId_createdAt_idx" ON "StepRun"("workspaceId", "createdAt");
CREATE INDEX IF NOT EXISTS "StepRun_status_startedAt_idx" ON "StepRun"("status", "startedAt");

-- ---------- SubAgentTask：补 indexes ----------
CREATE UNIQUE INDEX IF NOT EXISTS "SubAgentTask_taskId_key" ON "SubAgentTask"("taskId");
CREATE INDEX IF NOT EXISTS "SubAgentTask_sessionId_status_idx" ON "SubAgentTask"("sessionId", "status");
CREATE INDEX IF NOT EXISTS "SubAgentTask_agentId_status_idx" ON "SubAgentTask"("agentId", "status");

-- ---------- UserPreference：补 quickActionOrder + UNIQUE ----------
DO $$ BEGIN ALTER TABLE "UserPreference" ADD COLUMN "quickActionOrder" TEXT NOT NULL DEFAULT '[]';
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
CREATE UNIQUE INDEX IF NOT EXISTS "UserPreference_userId_key" ON "UserPreference"("userId");

-- ---------- WorkflowRun：补 9 列 + 改可空性 ----------
DO $$ BEGIN ALTER TABLE "WorkflowRun" ADD COLUMN "agentId" TEXT;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkflowRun" ADD COLUMN "completedAt" TIMESTAMP(3);
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkflowRun" ADD COLUMN "durationMs" INTEGER;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkflowRun" ADD COLUMN "errorMessage" TEXT;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkflowRun" ADD COLUMN "mode" TEXT NOT NULL DEFAULT 'sequential';
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkflowRun" ADD COLUMN "outputContext" JSONB;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkflowRun" ADD COLUMN "sessionId" TEXT;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkflowRun" ADD COLUMN "triggerType" TEXT NOT NULL DEFAULT 'manual';
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkflowRun" ADD COLUMN "workflowVersion" INTEGER NOT NULL DEFAULT 1;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;
CREATE UNIQUE INDEX IF NOT EXISTS "WorkflowRun_runId_key" ON "WorkflowRun"("runId");
CREATE INDEX IF NOT EXISTS "WorkflowRun_workspaceId_status_createdAt_idx" ON "WorkflowRun"("workspaceId", "status", "createdAt");
CREATE INDEX IF NOT EXISTS "WorkflowRun_workflowId_status_idx" ON "WorkflowRun"("workflowId", "status");
CREATE INDEX IF NOT EXISTS "WorkflowRun_workflowId_workspaceId_createdAt_idx" ON "WorkflowRun"("workflowId", "workspaceId", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "WorkflowRun_workspaceId_createdAt_idx" ON "WorkflowRun"("workspaceId", "createdAt");
CREATE INDEX IF NOT EXISTS "WorkflowRun_workspaceId_startedAt_idx" ON "WorkflowRun"("workspaceId", "startedAt");

-- CreateIndex
CREATE INDEX "FileRecord_workspaceId_idx" ON "FileRecord"("workspaceId");

-- CreateIndex
CREATE INDEX "FileRecord_workspaceId_category_idx" ON "FileRecord"("workspaceId", "category");

-- CreateIndex
CREATE INDEX "FileRecord_workspaceId_parseStatus_idx" ON "FileRecord"("workspaceId", "parseStatus");

-- CreateIndex
CREATE INDEX "FileRecord_workspaceId_createdAt_idx" ON "FileRecord"("workspaceId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "FileRecord_deletedAt_idx" ON "FileRecord"("deletedAt");

-- CreateIndex
CREATE INDEX "MemoryAccessLog_workspaceId_idx" ON "MemoryAccessLog"("workspaceId");

-- CreateIndex
CREATE INDEX "MemoryAccessLog_workspaceId_hit_idx" ON "MemoryAccessLog"("workspaceId", "hit");

-- CreateIndex
CREATE INDEX "MemoryAccessLog_memoryId_idx" ON "MemoryAccessLog"("memoryId");

-- CreateIndex
CREATE INDEX "MemoryAccessLog_createdAt_idx" ON "MemoryAccessLog"("createdAt");

-- CreateIndex
CREATE INDEX "KnowledgeGap_workspaceId_idx" ON "KnowledgeGap"("workspaceId");

-- CreateIndex
CREATE INDEX "KnowledgeGap_workspaceId_status_idx" ON "KnowledgeGap"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "KnowledgeGap_type_idx" ON "KnowledgeGap"("type");

-- CreateIndex
CREATE INDEX "KnowledgeGap_priority_idx" ON "KnowledgeGap"("priority");

-- CreateIndex
CREATE INDEX "SkillBinding_workspaceId_idx" ON "SkillBinding"("workspaceId");

-- CreateIndex
CREATE INDEX "SkillBinding_agentId_idx" ON "SkillBinding"("agentId");

-- CreateIndex
CREATE INDEX "SkillBinding_skillId_idx" ON "SkillBinding"("skillId");

-- CreateIndex
CREATE UNIQUE INDEX "SkillBinding_agentId_skillId_key" ON "SkillBinding"("agentId", "skillId");

-- CreateIndex
CREATE UNIQUE INDEX "ActionReceipt_receiptId_key" ON "ActionReceipt"("receiptId");

-- CreateIndex
CREATE INDEX "ActionReceipt_workspaceId_taskId_idx" ON "ActionReceipt"("workspaceId", "taskId");

-- CreateIndex
CREATE INDEX "ActionReceipt_workspaceId_workflowRunId_idx" ON "ActionReceipt"("workspaceId", "workflowRunId");

-- CreateIndex
CREATE INDEX "ActionReceipt_workspaceId_connectorId_createdAt_idx" ON "ActionReceipt"("workspaceId", "connectorId", "createdAt");

-- CreateIndex
CREATE INDEX "ActionReceipt_idempotencyKey_idx" ON "ActionReceipt"("idempotencyKey");

-- CreateIndex
CREATE UNIQUE INDEX "ExecutionSummary_summaryId_key" ON "ExecutionSummary"("summaryId");

-- CreateIndex
CREATE INDEX "ExecutionSummary_workspaceId_taskId_idx" ON "ExecutionSummary"("workspaceId", "taskId");

-- CreateIndex
CREATE INDEX "ExecutionSummary_workspaceId_workflowRunId_idx" ON "ExecutionSummary"("workspaceId", "workflowRunId");

-- CreateIndex
CREATE UNIQUE INDEX "ConnectorLease_leaseId_key" ON "ConnectorLease"("leaseId");

-- CreateIndex
CREATE INDEX "ConnectorLease_workspaceId_connectorId_idx" ON "ConnectorLease"("workspaceId", "connectorId");

-- CreateIndex
CREATE INDEX "ConnectorLease_workspaceId_taskId_idx" ON "ConnectorLease"("workspaceId", "taskId");

-- CreateIndex
CREATE INDEX "ConnectorLease_status_idx" ON "ConnectorLease"("status");

-- CreateIndex
CREATE UNIQUE INDEX "AgentMemoryEntry_patchId_key" ON "AgentMemoryEntry"("patchId");

-- CreateIndex
CREATE INDEX "AgentMemoryEntry_agentId_patchLayer_idx" ON "AgentMemoryEntry"("agentId", "patchLayer");

-- CreateIndex
CREATE INDEX "AgentMemoryEntry_auditTraceId_idx" ON "AgentMemoryEntry"("auditTraceId");

-- CreateIndex
CREATE INDEX "AgentTaskEvaluation_agentId_executedAt_idx" ON "AgentTaskEvaluation"("agentId", "executedAt");

-- CreateIndex
CREATE INDEX "AgentTaskEvaluation_workflowRunId_idx" ON "AgentTaskEvaluation"("workflowRunId");

-- CreateIndex
CREATE INDEX "AgentLog_workspaceId_agentId_createdAt_idx" ON "AgentLog"("workspaceId", "agentId", "createdAt");

-- CreateIndex
CREATE INDEX "AgentLog_workflowRunId_idx" ON "AgentLog"("workflowRunId");

-- CreateIndex
CREATE INDEX "AuditLog_workflowRunId_idx" ON "AuditLog"("workflowRunId");

-- CreateIndex
CREATE INDEX "Conversation_workspaceId_updatedAt_idx" ON "Conversation"("workspaceId", "updatedAt");

-- CreateIndex
CREATE INDEX "Inquiry_workspaceId_replied_receivedAt_idx" ON "Inquiry"("workspaceId", "replied", "receivedAt");

-- CreateIndex
CREATE INDEX "MemoryRevision_memoryId_idx" ON "MemoryRevision"("memoryId");

-- CreateIndex
CREATE INDEX "Project_workspaceId_status_idx" ON "Project"("workspaceId", "status");
