-- 2026-11-11 配置医生 PR-2：反馈来源标记
-- Additive-only：只加一列（带默认值）+ 一个组合索引，不改动既有数据语义。
-- 存量记录默认 source='user'，与「用户手动提交」语义一致，无需回填。

ALTER TABLE "FeedbackRecord"
  ADD COLUMN IF NOT EXISTS "source" TEXT NOT NULL DEFAULT 'user';

CREATE INDEX IF NOT EXISTS "FeedbackRecord_workspaceId_source_createdAt_idx"
  ON "FeedbackRecord"("workspaceId", "source", "createdAt");
