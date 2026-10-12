-- P2 邀约管理复盘：端到端可追溯性 + binding→run 强关联 + outbox 超时
-- 三域归属：Hermes / Governance / Stage P2
--
-- 新增字段（全部 nullable，无 data loss）：
--   TaskEnvelope.traceId            — 端到端 traceId（与 AuditLog.traceId 对齐）
--   TesterWorkspaceBinding.workflowRunId — dispatch 成功后写入，建立 binding→run 强关联
--   TesterWorkspaceBinding.scenarioId    — binding 当前执行的场景 ID
--   InviteOnboardingOutbox.traceId      — 端到端 traceId
--   InviteOnboardingOutbox.deadlineAt   — 绝对超时时间戳

-- AlterTable: TaskEnvelope
ALTER TABLE "TaskEnvelope" ADD COLUMN "traceId" TEXT;

-- AlterTable: TesterWorkspaceBinding
ALTER TABLE "TesterWorkspaceBinding" ADD COLUMN "workflowRunId" TEXT;
ALTER TABLE "TesterWorkspaceBinding" ADD COLUMN "scenarioId" TEXT;

-- AlterTable: InviteOnboardingOutbox
ALTER TABLE "InviteOnboardingOutbox" ADD COLUMN "traceId" TEXT;
ALTER TABLE "InviteOnboardingOutbox" ADD COLUMN "deadlineAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "TaskEnvelope_traceId_idx" ON "TaskEnvelope"("traceId");
CREATE INDEX "TesterWorkspaceBinding_workflowRunId_idx" ON "TesterWorkspaceBinding"("workflowRunId");
CREATE INDEX "InviteOnboardingOutbox_traceId_idx" ON "InviteOnboardingOutbox"("traceId");
