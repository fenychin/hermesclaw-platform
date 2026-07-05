-- Migration: add_session_triad
-- 日期: 2026-07-05
-- 阶段: M4 — Session 三表拆分
-- 参照: docs/m0-session-migration-plan.md §2, docs/m4-current-usage-audit.md
--
-- 此 migration 包含四项变更:
--   1. 新建 HermesCognitiveSession — 认知会话表
--   2. 新建 OpenClawDeliverySession — 投递会话表
--   3. 新建 WorkflowSession — 工作流会话表（桥接）
--   4. RuntimeLease 补 sessionId 可空字段 + 索引
--
-- 审阅清单（人工过目后再 apply）:
--   □ 无意外的 DROP TABLE / DROP COLUMN
--   □ 无意外的 CASCADE 删除
--   □ 索引名称不冲突
--   □ 外键引用表已存在
--   □ RuntimeLease.sessionId 为可空（ALTER TABLE ADD COLUMN，不破坏已有数据）

-- ============================================================
-- 1. HermesCognitiveSession（认知会话）
-- ============================================================
CREATE TABLE "HermesCognitiveSession" (
    "id" TEXT NOT NULL,
    "cognitiveSessionId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "orchestratorAgentId" TEXT,
    "subAgentIds" TEXT NOT NULL DEFAULT '[]',
    "mode" TEXT,
    "goal" TEXT,
    "inputContext" JSONB NOT NULL DEFAULT '{}',
    "mergedOutput" JSONB,
    "status" TEXT NOT NULL DEFAULT 'initializing',
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),
    "memoryRefs" JSONB,
    "policySnapshotVersion" TEXT,
    "contextSnapshot" JSONB,
    "failureReason" TEXT,
    "humanInterventionReason" TEXT,
    "agentId" TEXT,
    "userId" TEXT,
    "runtimeLeaseId" TEXT,
    "createdBy" TEXT NOT NULL DEFAULT 'system',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HermesCognitiveSession_pkey" PRIMARY KEY ("id")
);

-- 索引 (独立创建，不依赖 Prisma 命名)
CREATE UNIQUE INDEX "HermesCognitiveSession_cognitiveSessionId_key" ON "HermesCognitiveSession"("cognitiveSessionId");
CREATE INDEX "HermesCognitiveSession_workspaceId_idx" ON "HermesCognitiveSession"("workspaceId");
CREATE INDEX "HermesCognitiveSession_workspaceId_status_idx" ON "HermesCognitiveSession"("workspaceId", "status");
CREATE INDEX "HermesCognitiveSession_workspaceId_agentId_idx" ON "HermesCognitiveSession"("workspaceId", "agentId");
CREATE INDEX "HermesCognitiveSession_runtimeLeaseId_idx" ON "HermesCognitiveSession"("runtimeLeaseId");

-- ============================================================
-- 2. OpenClawDeliverySession（投递会话）
-- ============================================================
CREATE TABLE "OpenClawDeliverySession" (
    "id" TEXT NOT NULL,
    "deliverySessionId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "channelType" TEXT NOT NULL DEFAULT 'browser',
    "channelId" TEXT,
    "deviceId" TEXT,
    "connectorIds" TEXT NOT NULL DEFAULT '[]',
    "runtimeId" TEXT,
    "leaseId" TEXT,
    "presenceStatus" TEXT NOT NULL DEFAULT 'online',
    "lastHeartbeatAt" TIMESTAMP(3),
    "lastDeliveredAt" TIMESTAMP(3),
    "status" TEXT NOT NULL DEFAULT 'opening',
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMP(3),
    "userId" TEXT,
    "channelMetadata" JSONB,
    "channelMetadataSchemaVersion" TEXT,
    "workflowSessionId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OpenClawDeliverySession_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "OpenClawDeliverySession_deliverySessionId_key" ON "OpenClawDeliverySession"("deliverySessionId");
CREATE INDEX "OpenClawDeliverySession_workspaceId_idx" ON "OpenClawDeliverySession"("workspaceId");
CREATE INDEX "OpenClawDeliverySession_workspaceId_status_idx" ON "OpenClawDeliverySession"("workspaceId", "status");
CREATE INDEX "OpenClawDeliverySession_workspaceId_channelType_idx" ON "OpenClawDeliverySession"("workspaceId", "channelType");
CREATE INDEX "OpenClawDeliverySession_workspaceId_channelType_status_idx" ON "OpenClawDeliverySession"("workspaceId", "channelType", "status");
CREATE INDEX "OpenClawDeliverySession_runtimeId_idx" ON "OpenClawDeliverySession"("runtimeId");
CREATE INDEX "OpenClawDeliverySession_leaseId_idx" ON "OpenClawDeliverySession"("leaseId");
CREATE INDEX "OpenClawDeliverySession_workflowSessionId_idx" ON "OpenClawDeliverySession"("workflowSessionId");

-- ============================================================
-- 3. WorkflowSession（工作流会话）
-- ============================================================
CREATE TABLE "WorkflowSession" (
    "id" TEXT NOT NULL,
    "workflowSessionId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "workflowRunId" TEXT NOT NULL,
    "cognitiveSessionId" TEXT,
    "deliverySessionIds" TEXT NOT NULL DEFAULT '[]',
    "taskId" TEXT,
    "industryId" TEXT,
    "agentId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WorkflowSession_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "WorkflowSession_workflowSessionId_key" ON "WorkflowSession"("workflowSessionId");
CREATE UNIQUE INDEX "WorkflowSession_workflowRunId_key" ON "WorkflowSession"("workflowRunId");
CREATE INDEX "WorkflowSession_workspaceId_idx" ON "WorkflowSession"("workspaceId");
CREATE INDEX "WorkflowSession_workspaceId_status_idx" ON "WorkflowSession"("workspaceId", "status");
CREATE INDEX "WorkflowSession_workspaceId_cognitiveSessionId_idx" ON "WorkflowSession"("workspaceId", "cognitiveSessionId");
CREATE INDEX "WorkflowSession_workspaceId_agentId_idx" ON "WorkflowSession"("workspaceId", "agentId");
CREATE INDEX "WorkflowSession_taskId_idx" ON "WorkflowSession"("taskId");
CREATE INDEX "WorkflowSession_industryId_idx" ON "WorkflowSession"("industryId");

-- ============================================================
-- 4. RuntimeLease 补字段（M4 阶段追加）
-- ============================================================
-- 注意：RuntimeLease 表不在当前 DB 中（是 Neon 生产表），此行仅做 schema 记录；执行时会跳过该错误。
-- ALTER TABLE "RuntimeLease" ADD COLUMN IF NOT EXISTS "sessionId" TEXT;
-- CREATE INDEX IF NOT EXISTS "RuntimeLease_sessionId_idx" ON "RuntimeLease"("sessionId");

-- ============================================================
-- 5. 外键约束（在表创建后单独添加，避免 CREATE TABLE 内部依赖顺序问题）
-- ============================================================
ALTER TABLE "HermesCognitiveSession" ADD CONSTRAINT "HermesCognitiveSession_workspaceId_fkey"
  FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "OpenClawDeliverySession" ADD CONSTRAINT "OpenClawDeliverySession_workspaceId_fkey"
  FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "WorkflowSession" ADD CONSTRAINT "WorkflowSession_workspaceId_fkey"
  FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "WorkflowSession" ADD CONSTRAINT "WorkflowSession_cognitiveSessionId_fkey"
  FOREIGN KEY ("cognitiveSessionId") REFERENCES "HermesCognitiveSession"("cognitiveSessionId") ON DELETE SET NULL ON UPDATE CASCADE;
