-- T-C2 修复（v3.00.21.01-MVP 预览版）：Run 级心跳判死
-- WorkflowRun / StepRun 增加 lastHeartbeatAt 列，
-- runtime-engine 周期续期，cron workflow-timeout 以「心跳停更 OR 绝对时长上限」判死，
-- 解决仅凭 startedAt 判死的空中击落竞态。纯增量变更，不影响既有数据。

-- AlterTable
ALTER TABLE "WorkflowRun" ADD COLUMN "lastHeartbeatAt" TIMESTAMP(3);
ALTER TABLE "StepRun" ADD COLUMN "lastHeartbeatAt" TIMESTAMP(3);

-- CreateIndex（心跳超时检测扫描）
CREATE INDEX "WorkflowRun_status_lastHeartbeatAt_idx" ON "WorkflowRun"("status", "lastHeartbeatAt");
CREATE INDEX "StepRun_status_lastHeartbeatAt_idx" ON "StepRun"("status", "lastHeartbeatAt");
