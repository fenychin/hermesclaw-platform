-- 部署前性能修复（2026-09-05）：WorkflowRun 心跳 elapsed 预查 / 项目 run 列表高频复合索引
-- additive only：仅建索引，不改任何列/表/数据
CREATE INDEX IF NOT EXISTS "WorkflowRun_workspaceId_agentId_status_startedAt_idx"
ON "WorkflowRun" ("workspaceId", "agentId", "status", "startedAt" DESC);
