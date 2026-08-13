-- P0-009: ExecutionEvent 持久化 model
-- 将 OpenClaw 执行事件物理化为可查询的执行事实来源（AGENTS.md §3.2 Execution Truth Source）
-- 消除 (prisma as any).executionEvent 的假执行风险

CREATE TABLE "ExecutionEvent" (
    "id"                  TEXT             NOT NULL,
    "eventId"             TEXT             NOT NULL,
    "taskId"              TEXT             NOT NULL,
    "workflowRunId"       TEXT             NOT NULL,
    "runtimeId"           TEXT             NOT NULL,
    "eventType"           TEXT             NOT NULL,
    "status"              TEXT             NOT NULL,
    "timestamp"           TIMESTAMP(3)     NOT NULL,
    "payload"             JSONB            NOT NULL,
    "version"             TEXT             NOT NULL DEFAULT '1.0.0',
    "workspaceId"         TEXT             NOT NULL,
    "connectorId"         TEXT,
    "deviceId"            TEXT,
    "receiptHash"         TEXT,
    "parentWorkflowRunId" TEXT,
    "createdAt"           TIMESTAMP(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExecutionEvent_pkey" PRIMARY KEY ("id")
);

-- 唯一约束：eventId 全局唯一，防止重复事件
CREATE UNIQUE INDEX "ExecutionEvent_eventId_key" ON "ExecutionEvent"("eventId");

-- 查询索引：按 workflowRunId 查询执行轨迹（最频繁查询路径）
CREATE INDEX "ExecutionEvent_workspaceId_workflowRunId_idx" ON "ExecutionEvent"("workspaceId", "workflowRunId");
CREATE INDEX "ExecutionEvent_workflowRunId_idx" ON "ExecutionEvent"("workflowRunId");

-- 查询索引：按事件类型 + 状态筛选（如查所有 failed 事件）
CREATE INDEX "ExecutionEvent_eventType_status_idx" ON "ExecutionEvent"("eventType", "status");

-- 查询索引：按 workspace + task 关联查询
CREATE INDEX "ExecutionEvent_workspaceId_taskId_idx" ON "ExecutionEvent"("workspaceId", "taskId");

-- 查询索引：按 receiptHash 与 ActionReceipt 对账
CREATE INDEX "ExecutionEvent_receiptHash_idx" ON "ExecutionEvent"("receiptHash");
