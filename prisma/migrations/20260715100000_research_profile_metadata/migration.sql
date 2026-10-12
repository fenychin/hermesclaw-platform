-- H3 — WorkflowRun 结构化 profile metadata（H3）
--
-- 背景：
--   PR-3 (commit 312cbc90) 引入 ResearchReportProfile / Harness snapshot/canary/rollback。
--   但 WorkflowRun 没有 profileId / profileVersion / packId / packVersion 顶层列，
--   profile 元数据散落在 inputContext JSON 中，SQL 不可索引、治理看板无法按 profile 切片。
--
-- 本迁移为 WorkflowRun 加 4 个 nullable 列 + 2 索引，与 SearchReport / EvaluationReport
-- / SearchEvidenceRecord 保持一致（见 20260715090000_research_report_v2_columns）。

ALTER TABLE "WorkflowRun" ADD COLUMN IF NOT EXISTS "profileId"      TEXT;
ALTER TABLE "WorkflowRun" ADD COLUMN IF NOT EXISTS "profileVersion" TEXT;
ALTER TABLE "WorkflowRun" ADD COLUMN IF NOT EXISTS "packId"         TEXT;
ALTER TABLE "WorkflowRun" ADD COLUMN IF NOT EXISTS "packVersion"    TEXT;

CREATE INDEX IF NOT EXISTS "WorkflowRun_workspaceId_profileId_idx"
  ON "WorkflowRun"("workspaceId", "profileId");
CREATE INDEX IF NOT EXISTS "WorkflowRun_workspaceId_packId_idx"
  ON "WorkflowRun"("workspaceId", "packId");