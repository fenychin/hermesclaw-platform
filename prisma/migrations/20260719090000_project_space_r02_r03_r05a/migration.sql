-- ============================================================
-- Migration: project_space_r02_r03_r05a
-- 合并三项 schema 变更（数据安全，使用 RENAME 保留数据）：
--   R-02: WorkflowRun 加 projectId 显式外键（消除 inputContext JSON 路径弱关联）
--   R-03: Project 加 deletedAt 软删除字段（统一软删除策略，遵循 AGENTS.md §3.5）
--   R-05a: ProjectContextPolicy → ProjectInstruction（消除 Policy 后缀混淆）
--         ProjectConnectorPolicy → ProjectPriorityLink（消除与系统级 Connector 混淆）
-- ============================================================

-- ─── R-05a: 表重命名（保留数据）──────────────────────────────
-- 注意：Prisma migrate diff 默认生成 DROP + CREATE，会丢失数据。
--       这里改用 RENAME TABLE 保留所有现有数据。

ALTER TABLE "ProjectContextPolicy" RENAME TO "ProjectInstruction";
ALTER TABLE "ProjectConnectorPolicy" RENAME TO "ProjectPriorityLink";

-- 重命名约束（PostgreSQL 自动跟随表名，但索引名需手动重命名以保持一致性）
ALTER INDEX IF EXISTS "ProjectContextPolicy_pkey" RENAME TO "ProjectInstruction_pkey";
ALTER INDEX IF EXISTS "ProjectContextPolicy_projectId_key" RENAME TO "ProjectInstruction_projectId_key";
ALTER INDEX IF EXISTS "ProjectContextPolicy_workspaceId_idx" RENAME TO "ProjectInstruction_workspaceId_idx";

ALTER INDEX IF EXISTS "ProjectConnectorPolicy_pkey" RENAME TO "ProjectPriorityLink_pkey";
ALTER INDEX IF EXISTS "ProjectConnectorPolicy_projectId_idx" RENAME TO "ProjectPriorityLink_projectId_idx";
ALTER INDEX IF EXISTS "ProjectConnectorPolicy_workspaceId_idx" RENAME TO "ProjectPriorityLink_workspaceId_idx";

-- 重命名外键约束（PostgreSQL 不会自动跟随表名）
ALTER TABLE "ProjectInstruction" RENAME CONSTRAINT "ProjectContextPolicy_projectId_fkey" TO "ProjectInstruction_projectId_fkey";
ALTER TABLE "ProjectPriorityLink" RENAME CONSTRAINT "ProjectConnectorPolicy_projectId_fkey" TO "ProjectPriorityLink_projectId_fkey";

-- ─── R-03: Project 加 deletedAt 软删除字段 ────────────────────
ALTER TABLE "Project" ADD COLUMN "deletedAt" TIMESTAMP(3);

-- ─── R-02: WorkflowRun 加 projectId 显式外键 ─────────────────
ALTER TABLE "WorkflowRun" ADD COLUMN "projectId" TEXT;

-- ─── 索引创建 ───────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS "Project_workspaceId_deletedAt_idx" ON "Project"("workspaceId", "deletedAt");
CREATE INDEX IF NOT EXISTS "WorkflowRun_projectId_idx" ON "WorkflowRun"("projectId");

-- ─── R-02: WorkflowRun.projectId 外键 ───────────────────────
ALTER TABLE "WorkflowRun" ADD CONSTRAINT "WorkflowRun_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES "Project"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
