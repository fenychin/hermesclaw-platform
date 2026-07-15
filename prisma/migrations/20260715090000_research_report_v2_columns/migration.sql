-- B1 + H1 + H2 — PR-2/PR-3 schema 增量正式迁移
--
-- 背景：
--   PR-2 (commit 9db2c582) 在 prisma/schema.prisma 中新增了：
--     - model EvaluationReport
--     - SearchReport 的 8 个 V2 列（schemaVersion / workflowRunId / traceId /
--       reportRevision / promptVersion / qualityJson / presentationStatus / previousRevisionId）
--   PR-3 (commit 312cbc90) 进一步扩展，但**两个 commit 均未同步 prisma/migrations/**，
--   导致 fresh DB `prisma migrate deploy` 必失败。
--
-- 本迁移原子补齐 PR-2/PR-3 全部 schema 增量，并加 H2 需要的
-- SearchEvidenceRecord.status / failureCount 列用于 receipt completeness 计算。
--
-- 不修改任何历史 migration；不破坏 V1 数据（全部新列 nullable）。

-- ============================================================
-- 1. SearchReport — 追加 8 个 V2 metadata 列（PR-1）
-- ============================================================

ALTER TABLE "SearchReport" ADD COLUMN IF NOT EXISTS "schemaVersion"      TEXT;
ALTER TABLE "SearchReport" ADD COLUMN IF NOT EXISTS "workflowRunId"      TEXT;
ALTER TABLE "SearchReport" ADD COLUMN IF NOT EXISTS "traceId"            TEXT;
ALTER TABLE "SearchReport" ADD COLUMN IF NOT EXISTS "reportRevision"     TEXT;
ALTER TABLE "SearchReport" ADD COLUMN IF NOT EXISTS "promptVersion"      TEXT;
ALTER TABLE "SearchReport" ADD COLUMN IF NOT EXISTS "qualityJson"        JSON;
ALTER TABLE "SearchReport" ADD COLUMN IF NOT EXISTS "presentationStatus" TEXT;
ALTER TABLE "SearchReport" ADD COLUMN IF NOT EXISTS "previousRevisionId" TEXT;

-- V2 查询索引（PR-1 已在 schema 中声明 @@index，迁移中显式创建以便 SQL JOIN）
CREATE INDEX IF NOT EXISTS "SearchReport_workflowRunId_idx"
  ON "SearchReport"("workflowRunId");
CREATE INDEX IF NOT EXISTS "SearchReport_traceId_idx"
  ON "SearchReport"("traceId");
CREATE INDEX IF NOT EXISTS "SearchReport_workspaceId_presentationStatus_idx"
  ON "SearchReport"("workspaceId", "presentationStatus");

-- ============================================================
-- 2. EvaluationReport — 新增 model + evidencePackId 关联（H1 + H2）
-- ============================================================
-- 完整字段（含 taskId / workflowRunId / workspaceId / score / status / issues /
--   summaryMd / analysis / version），与 schema.prisma:1755-1774 一一对应。
-- 全部 taskId/workflowRunId/workspaceId 在 schema 中是 String（不可空），
-- 历史 V1 行不存在 → 本迁移是 fresh DB 唯一可信入口。

CREATE TABLE IF NOT EXISTS "EvaluationReport" (
    "id"            TEXT NOT NULL,
    "reportId"      TEXT NOT NULL,
    "taskId"        TEXT NOT NULL,
    "workflowRunId" TEXT NOT NULL,
    "workspaceId"   TEXT NOT NULL,
    "score"         DOUBLE PRECISION NOT NULL,
    "status"        TEXT NOT NULL,
    "issues"        JSONB NOT NULL DEFAULT '[]',
    "summaryMd"     TEXT,
    "analysis"      JSONB NOT NULL DEFAULT '{}',
    -- H2 修复：EvaluationReport 需要回查 EvidencePack（H2）
    "evidencePackId" TEXT,
    -- H3 修复：profile metadata 结构化可查询（H3）
    "profileId"       TEXT,
    "profileVersion"  TEXT,
    "packId"          TEXT,
    "packVersion"     TEXT,
    "version"        TEXT NOT NULL DEFAULT '1.0.0',
    "createdAt"      TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt"      TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EvaluationReport_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "EvaluationReport_reportId_key"
  ON "EvaluationReport"("reportId");

CREATE INDEX IF NOT EXISTS "EvaluationReport_workspaceId_taskId_idx"
  ON "EvaluationReport"("workspaceId", "taskId");
CREATE INDEX IF NOT EXISTS "EvaluationReport_workspaceId_workflowRunId_idx"
  ON "EvaluationReport"("workspaceId", "workflowRunId");
CREATE INDEX IF NOT EXISTS "EvaluationReport_workspaceId_status_idx"
  ON "EvaluationReport"("workspaceId", "status");
CREATE INDEX IF NOT EXISTS "EvaluationReport_workflowRunId_idx"
  ON "EvaluationReport"("workflowRunId");
CREATE INDEX IF NOT EXISTS "EvaluationReport_evidencePackId_idx"
  ON "EvaluationReport"("evidencePackId");
-- H3 索引：profile/pack 切片查询
CREATE INDEX IF NOT EXISTS "EvaluationReport_workspaceId_profileId_idx"
  ON "EvaluationReport"("workspaceId", "profileId");
CREATE INDEX IF NOT EXISTS "EvaluationReport_workspaceId_packId_idx"
  ON "EvaluationReport"("workspaceId", "packId");

-- ============================================================
-- 3. SearchEvidenceRecord — 加 status / failureCount（H2 receipt completeness）
-- ============================================================
-- 现有 schema 已有 evidencePackId / searchTaskId(unique) / workspaceId /
-- workflowRunId / traceId / sourceUrls / resultSnippets / generatedAt / version。
-- 增量：
--   - status: complete | partial | failed
--   - failureCount: int
--   - receiptCompleteness: complete | partial | missing

ALTER TABLE "SearchEvidenceRecord" ADD COLUMN IF NOT EXISTS "status"                TEXT NOT NULL DEFAULT 'complete';
ALTER TABLE "SearchEvidenceRecord" ADD COLUMN IF NOT EXISTS "failureCount"          INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "SearchEvidenceRecord" ADD COLUMN IF NOT EXISTS "receiptCompleteness"   TEXT NOT NULL DEFAULT 'complete';
ALTER TABLE "SearchEvidenceRecord" ADD COLUMN IF NOT EXISTS "profileId"             TEXT;
ALTER TABLE "SearchEvidenceRecord" ADD COLUMN IF NOT EXISTS "profileVersion"        TEXT;
ALTER TABLE "SearchEvidenceRecord" ADD COLUMN IF NOT EXISTS "packId"                TEXT;
ALTER TABLE "SearchEvidenceRecord" ADD COLUMN IF NOT EXISTS "packVersion"           TEXT;

CREATE INDEX IF NOT EXISTS "SearchEvidenceRecord_workspaceId_status_idx"
  ON "SearchEvidenceRecord"("workspaceId", "status");
CREATE INDEX IF NOT EXISTS "SearchEvidenceRecord_workspaceId_profileId_idx"
  ON "SearchEvidenceRecord"("workspaceId", "profileId");