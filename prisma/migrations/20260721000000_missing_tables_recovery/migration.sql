-- ============================================================
-- Migration: missing_tables_recovery
--
-- 修复 schema.prisma 与数据库之间的 schema 漂移：
-- 11 个 model 在 schema.prisma 中已声明但没有任何 CREATE TABLE 迁移，
-- 导致 prisma client 调用时抛 "table does not exist in the current database" 错误。
-- 这是 128 个测试失败中 schema 漂移类问题的根因之一。
--
-- 受影响 model（按依赖顺序）：
--   1.  LoginAttempt                 —— 安全：登录失败账户锁定（无外键）
--   2.  FeedbackRecord               —— 用户反馈记录（无外键）
--   3.  CircuitBreakerState          —— 全局熔断器状态（无外键）
--   4.  TaskEnvelope                 —— DAG 任务信封（无外键，纯字符串引用）
--   5.  AnswerSnapshot               —— Hermes 回答快照（workspaceId FK）
--   6.  search_cache_entry           —— SearchCacheEntry @@map（workspaceId FK）
--   7.  UserSchedule                 —— 用户定时任务（workspaceId FK）
--   8.  ScheduleExecution            —— 定时任务执行历史（scheduleId FK → UserSchedule）
--   9.  ExecutionProposal            —— Hermes 执行提案（无外键，workspaceId 纯字符串）
--   10. ExecutionProposalEvent       —— 执行提案事件流（proposalId FK → ExecutionProposal.proposalId）
--   11. ExecutionProposalEvidenceLink —— 执行提案证据关联（proposalId FK → ExecutionProposal.proposalId）
--
-- 全部使用 CREATE TABLE IF NOT EXISTS / CREATE INDEX IF NOT EXISTS，
-- 确保迁移幂等，可在已有数据库上安全重跑（修复重复应用导致的 42P07 错误）。
-- ============================================================

-- ─── 1. LoginAttempt（无外键）──────────────────────────────────
CREATE TABLE IF NOT EXISTS "LoginAttempt" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "email" TEXT NOT NULL,
    "success" BOOLEAN NOT NULL,
    "ip" TEXT NOT NULL,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS "LoginAttempt_email_createdAt_idx" ON "LoginAttempt"("email", "createdAt");
CREATE INDEX IF NOT EXISTS "LoginAttempt_email_success_idx" ON "LoginAttempt"("email", "success");

-- ─── 2. FeedbackRecord（无外键）────────────────────────────────
CREATE TABLE IF NOT EXISTS "FeedbackRecord" (
    "feedbackId" TEXT NOT NULL PRIMARY KEY,
    "userId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "intent" TEXT NOT NULL DEFAULT 'other',
    "rawContent" TEXT NOT NULL,
    "clarifiedContent" TEXT NOT NULL,
    "llmAnalysis" JSONB,
    "status" TEXT NOT NULL DEFAULT 'new',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE INDEX IF NOT EXISTS "FeedbackRecord_workspaceId_idx" ON "FeedbackRecord"("workspaceId");
CREATE INDEX IF NOT EXISTS "FeedbackRecord_userId_idx" ON "FeedbackRecord"("userId");
CREATE INDEX IF NOT EXISTS "FeedbackRecord_status_idx" ON "FeedbackRecord"("status");
CREATE INDEX IF NOT EXISTS "FeedbackRecord_createdAt_idx" ON "FeedbackRecord"("createdAt");

-- ─── 3. CircuitBreakerState（无外键，全局单例）────────────────
CREATE TABLE IF NOT EXISTS "CircuitBreakerState" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "breakerKey" TEXT NOT NULL DEFAULT 'global',
    "tripped" BOOLEAN NOT NULL DEFAULT false,
    "reason" TEXT,
    "trippedAt" TIMESTAMP(3),
    "trippedBy" TEXT,
    "incidentId" TEXT,
    "resetApprovalCheckpointId" TEXT,
    "resetBy" TEXT,
    "resetAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "CircuitBreakerState_breakerKey_key" ON "CircuitBreakerState"("breakerKey");

-- ─── 4. TaskEnvelope（无外键，workspaceId/workflowRunId 纯字符串引用）──
-- schema.prisma 中 TaskEnvelope 未声明 workspace @relation，故 workspaceId 不做 FK。
-- 审计链通过 AuditLog.workflowRunId（非外键）双向追溯。
CREATE TABLE IF NOT EXISTS "TaskEnvelope" (
    "taskId" TEXT NOT NULL PRIMARY KEY,
    "workflowRunId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "industryId" TEXT,
    "agentId" TEXT,
    "actionType" TEXT NOT NULL,
    "input" JSONB NOT NULL,
    "automationLevel" TEXT NOT NULL,
    "riskLevel" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "callbackTarget" TEXT,
    "policySnapshotVersion" TEXT NOT NULL,
    "version" TEXT NOT NULL DEFAULT '1.0',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "TaskEnvelope_workspaceId_idempotencyKey_key" ON "TaskEnvelope"("workspaceId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "TaskEnvelope_workspaceId_workflowRunId_idx" ON "TaskEnvelope"("workspaceId", "workflowRunId");
CREATE INDEX IF NOT EXISTS "TaskEnvelope_workspaceId_taskId_idx" ON "TaskEnvelope"("workspaceId", "taskId");
CREATE INDEX IF NOT EXISTS "TaskEnvelope_idempotencyKey_idx" ON "TaskEnvelope"("idempotencyKey");

-- ─── 5. AnswerSnapshot（workspaceId FK → Workspace.id，默认 RESTRICT）──
CREATE TABLE IF NOT EXISTS "AnswerSnapshot" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "answerId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "requestId" TEXT NOT NULL,
    "traceId" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "answerViewModel" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completedAt" TIMESTAMP(3),
    CONSTRAINT "AnswerSnapshot_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "AnswerSnapshot_requestId_key" ON "AnswerSnapshot"("requestId");
CREATE INDEX IF NOT EXISTS "AnswerSnapshot_workspaceId_idx" ON "AnswerSnapshot"("workspaceId");
CREATE INDEX IF NOT EXISTS "AnswerSnapshot_workspaceId_conversationId_idx" ON "AnswerSnapshot"("workspaceId", "conversationId");
CREATE INDEX IF NOT EXISTS "AnswerSnapshot_workspaceId_answerId_idx" ON "AnswerSnapshot"("workspaceId", "answerId");
CREATE INDEX IF NOT EXISTS "AnswerSnapshot_traceId_idx" ON "AnswerSnapshot"("traceId");

-- ─── 6. search_cache_entry（SearchCacheEntry @@map；workspaceId FK CASCADE）──
CREATE TABLE IF NOT EXISTS "search_cache_entry" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "cacheKey" TEXT NOT NULL,
    "cacheType" TEXT NOT NULL,
    "sourceUrl" TEXT NOT NULL,
    "accessMode" TEXT NOT NULL,
    "excerpt" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "title" TEXT,
    "qualityJson" JSONB NOT NULL DEFAULT '{}'::jsonb,
    "evidenceRef" TEXT,
    "etag" TEXT,
    "lastModified" TEXT,
    "fetchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "forceRefresh" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "search_cache_entry_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "search_cache_entry_cacheKey_key" ON "search_cache_entry"("cacheKey");
CREATE INDEX IF NOT EXISTS "search_cache_entry_workspaceId_cacheType_idx" ON "search_cache_entry"("workspaceId", "cacheType");
CREATE INDEX IF NOT EXISTS "search_cache_entry_workspaceId_sourceUrl_idx" ON "search_cache_entry"("workspaceId", "sourceUrl");
CREATE INDEX IF NOT EXISTS "search_cache_entry_expiresAt_idx" ON "search_cache_entry"("expiresAt");
CREATE INDEX IF NOT EXISTS "search_cache_entry_contentHash_idx" ON "search_cache_entry"("contentHash");

-- ─── 7. UserSchedule（workspaceId FK → Workspace.id CASCADE）──
CREATE TABLE IF NOT EXISTS "UserSchedule" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "workspaceId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "cronExpression" TEXT NOT NULL,
    "targetWorkflowTemplateId" TEXT,
    "templateId" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "lastRunAt" TIMESTAMP(3),
    "nextRunAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "UserSchedule_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "UserSchedule_workspaceId_idx" ON "UserSchedule"("workspaceId");
CREATE INDEX IF NOT EXISTS "UserSchedule_workspaceId_enabled_idx" ON "UserSchedule"("workspaceId", "enabled");

-- ─── 8. ScheduleExecution（scheduleId FK → UserSchedule.id CASCADE）──
-- 注意：ScheduleExecution 必须在 UserSchedule 之后创建（FK 依赖）
CREATE TABLE IF NOT EXISTS "ScheduleExecution" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "scheduleId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "triggeredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'pending',
    "triggerType" TEXT NOT NULL DEFAULT 'cron',
    "workflowRunId" TEXT,
    "errorMessage" TEXT,
    "output" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ScheduleExecution_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES "UserSchedule" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "ScheduleExecution_workspaceId_triggeredAt_idx" ON "ScheduleExecution"("workspaceId", "triggeredAt");
CREATE INDEX IF NOT EXISTS "ScheduleExecution_scheduleId_triggeredAt_idx" ON "ScheduleExecution"("scheduleId", "triggeredAt");
CREATE INDEX IF NOT EXISTS "ScheduleExecution_status_triggeredAt_idx" ON "ScheduleExecution"("status", "triggeredAt");

-- ─── 9. ExecutionProposal（无外键，workspaceId/answerId/conversationId 纯字符串引用）──
CREATE TABLE IF NOT EXISTS "ExecutionProposal" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "proposalId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "answerId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "requestedBy" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "userIntentSummary" TEXT NOT NULL,
    "rationale" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "automationLevel" TEXT NOT NULL,
    "riskLevel" TEXT NOT NULL,
    "requiresHumanApproval" BOOLEAN NOT NULL DEFAULT false,
    "approvalStatus" TEXT NOT NULL DEFAULT 'not_required',
    "approvalCheckpointId" TEXT,
    "steps" JSONB NOT NULL,
    "taskId" TEXT,
    "workflowRunId" TEXT,
    "workflowId" TEXT,
    "executionSummaryId" TEXT,
    "auditTraceId" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "policySnapshotVersion" TEXT NOT NULL,
    "blockedReason" TEXT,
    "failureReason" TEXT,
    "rollbackReason" TEXT,
    "dispatchedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "version" TEXT NOT NULL DEFAULT '1.0.0',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "ExecutionProposal_proposalId_key" ON "ExecutionProposal"("proposalId");
CREATE UNIQUE INDEX IF NOT EXISTS "ExecutionProposal_workspaceId_idempotencyKey_key" ON "ExecutionProposal"("workspaceId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "ExecutionProposal_workspaceId_answerId_idx" ON "ExecutionProposal"("workspaceId", "answerId");
CREATE INDEX IF NOT EXISTS "ExecutionProposal_workspaceId_conversationId_idx" ON "ExecutionProposal"("workspaceId", "conversationId");
CREATE INDEX IF NOT EXISTS "ExecutionProposal_workspaceId_status_idx" ON "ExecutionProposal"("workspaceId", "status");
CREATE INDEX IF NOT EXISTS "ExecutionProposal_auditTraceId_idx" ON "ExecutionProposal"("auditTraceId");
CREATE INDEX IF NOT EXISTS "ExecutionProposal_taskId_idx" ON "ExecutionProposal"("taskId");
CREATE INDEX IF NOT EXISTS "ExecutionProposal_workflowRunId_idx" ON "ExecutionProposal"("workflowRunId");

-- ─── 10. ExecutionProposalEvent（proposalId FK → ExecutionProposal.proposalId）──
-- 注意：必须在 ExecutionProposal 之后创建
CREATE TABLE IF NOT EXISTS "ExecutionProposalEvent" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "proposalId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "eventPayload" JSONB NOT NULL,
    "traceId" TEXT,
    "actor" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ExecutionProposalEvent_proposalId_fkey" FOREIGN KEY ("proposalId") REFERENCES "ExecutionProposal" ("proposalId") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "ExecutionProposalEvent_workspaceId_proposalId_createdAt_idx" ON "ExecutionProposalEvent"("workspaceId", "proposalId", "createdAt");
CREATE INDEX IF NOT EXISTS "ExecutionProposalEvent_traceId_idx" ON "ExecutionProposalEvent"("traceId");

-- ─── 11. ExecutionProposalEvidenceLink（proposalId FK → ExecutionProposal.proposalId）──
-- 注意：必须在 ExecutionProposal 之后创建
CREATE TABLE IF NOT EXISTS "ExecutionProposalEvidenceLink" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "proposalId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "evidenceId" TEXT NOT NULL,
    "evidenceKind" TEXT NOT NULL,
    "stepId" TEXT,
    "receiptId" TEXT,
    "eventId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ExecutionProposalEvidenceLink_proposalId_fkey" FOREIGN KEY ("proposalId") REFERENCES "ExecutionProposal" ("proposalId") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "ExecutionProposalEvidenceLink_proposalId_evidenceId_key" ON "ExecutionProposalEvidenceLink"("proposalId", "evidenceId");
CREATE INDEX IF NOT EXISTS "ExecutionProposalEvidenceLink_workspaceId_proposalId_idx" ON "ExecutionProposalEvidenceLink"("workspaceId", "proposalId");
CREATE INDEX IF NOT EXISTS "ExecutionProposalEvidenceLink_evidenceId_idx" ON "ExecutionProposalEvidenceLink"("evidenceId");
