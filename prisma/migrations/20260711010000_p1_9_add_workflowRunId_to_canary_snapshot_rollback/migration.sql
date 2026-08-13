-- P1-9: Add workflowRunId to HarnessSnapshot, HarnessCanary, HarnessRollback
-- 四层日志链顶层关联键持久化，支持按 workflowRunId 高效回放治理记录

-- AlterTable: HarnessSnapshot
ALTER TABLE "HarnessSnapshot" ADD COLUMN "workflowRunId" TEXT;
CREATE INDEX "HarnessSnapshot_workflowRunId_idx" ON "HarnessSnapshot"("workflowRunId");

-- AlterTable: HarnessCanary
ALTER TABLE "HarnessCanary" ADD COLUMN "workflowRunId" TEXT;
CREATE INDEX "HarnessCanary_workflowRunId_idx" ON "HarnessCanary"("workflowRunId");

-- AlterTable: HarnessRollback
ALTER TABLE "HarnessRollback" ADD COLUMN "workflowRunId" TEXT;
CREATE INDEX "HarnessRollback_workflowRunId_idx" ON "HarnessRollback"("workflowRunId");
