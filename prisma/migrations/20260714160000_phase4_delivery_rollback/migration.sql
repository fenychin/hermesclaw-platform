-- Phase 4 阶段 4：交付回滚闭环
-- 1. DeliveryRecord 新增 rollbackStatus 字段（可空）
-- 2. 新增 RollbackRecord 表（通用回滚契约持久化）

-- 1. DeliveryRecord 新增 rollbackStatus
ALTER TABLE "DeliveryRecord" ADD COLUMN "rollbackStatus" TEXT;

-- 回填索引
CREATE INDEX "DeliveryRecord_rollbackStatus_idx" ON "DeliveryRecord"("rollbackStatus");

-- 2. 新增 RollbackRecord 表
CREATE TABLE "RollbackRecord" (
    "id" TEXT NOT NULL,
    "rollbackId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "workflowRunId" TEXT NOT NULL,
    "taskId" TEXT,
    "planId" TEXT,
    "deliveryRecordId" TEXT,
    "rollbackType" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'requested',
    "rollbackPlan" TEXT,
    "reason" TEXT,
    "requestedBy" TEXT NOT NULL,
    "requestedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "checkpointId" TEXT,
    "executedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),
    "errorMessage" TEXT,
    "restoredArtifacts" JSONB,
    "traceId" TEXT,
    "auditTraceId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RollbackRecord_pkey" PRIMARY KEY ("id")
);

-- 唯一约束
CREATE UNIQUE INDEX "RollbackRecord_rollbackId_key" ON "RollbackRecord"("rollbackId");

-- 索引
CREATE INDEX "RollbackRecord_workspaceId_status_idx" ON "RollbackRecord"("workspaceId", "status");
CREATE INDEX "RollbackRecord_workflowRunId_idx" ON "RollbackRecord"("workflowRunId");
CREATE INDEX "RollbackRecord_taskId_idx" ON "RollbackRecord"("taskId");
CREATE INDEX "RollbackRecord_deliveryRecordId_idx" ON "RollbackRecord"("deliveryRecordId");
CREATE INDEX "RollbackRecord_traceId_idx" ON "RollbackRecord"("traceId");
