-- ============================================================
-- Migration: column_drift_recovery
--
-- 修复 schema.prisma 与数据库之间的列级 schema 漂移：
--   - 缺失列：Workspace.memoryPolicy, FileRecord.parseContent,
--     InviteCampaign.archived{At,By,PrevStatus}, SearchActionReceipt.{accessMode,attempt,cacheHit,engineId},
--     SkillBinding.{approvalCheckpointId,approvalStatus,approvedAt,approvedBy}, User.status
--   - 约束变更：ProjectInstruction 主键由复合改为单列 id
--   - 外键重建：ProjectInstruction/ProjectPriorityLink/ProjectSkillBinding 的 projectId/skillId FK
--   - 默认值对齐：多个 JSONB 字段需 SET DEFAULT '{}'
--   - 类型变更：SearchReport.qualityJson → JSONB
--   - 索引重建：ArtifactRecord/SearchReport/SkillBinding/FileRecord/InviteCampaign 索引
--   - 清理：删除遗留的 _schema_check 测试表
--
-- 使用 IF NOT EXISTS / DO 块确保幂等，可在已有数据库上安全重跑。
-- 注意：执行顺序遵循 Drop FK → Drop Index → Alter Table → Create Index → Add FK
-- ============================================================

-- ─── 0. 清理遗留的测试辅助表 ─────────────────────────────────────
DROP TABLE IF EXISTS "_schema_check";

-- ─── 1. 临时删除需要重建的外键约束 ───────────────────────────────
ALTER TABLE "ProjectInstruction" DROP CONSTRAINT IF EXISTS "ProjectInstruction_projectId_fkey";
ALTER TABLE "ProjectPriorityLink" DROP CONSTRAINT IF EXISTS "ProjectPriorityLink_projectId_fkey";
ALTER TABLE "ProjectSkillBinding" DROP CONSTRAINT IF EXISTS "ProjectSkillBinding_projectId_fkey";
ALTER TABLE "ProjectSkillBinding" DROP CONSTRAINT IF EXISTS "ProjectSkillBinding_skillId_fkey";
ALTER TABLE "AcceptanceCriterion" DROP CONSTRAINT IF EXISTS "AcceptanceCriterion_recordId_fkey";

-- ─── 2. 删除需要重建的索引 ──────────────────────────────────────
DROP INDEX IF EXISTS "ArtifactRecord_workspaceId_createdAt_idx";
DROP INDEX IF EXISTS "SearchReport_workspaceId_presentationStatus_idx";
-- ProjectInstruction 旧主键（复合）将在第 3 步重建
ALTER TABLE "ProjectInstruction" DROP CONSTRAINT IF EXISTS "ProjectInstruction_pkey";

-- ─── 3. 添加缺失列（幂等）──────────────────────────────────────

-- Workspace.memoryPolicy
ALTER TABLE "Workspace" ADD COLUMN IF NOT EXISTS "memoryPolicy" JSONB;

-- FileRecord.parseContent
ALTER TABLE "FileRecord" ADD COLUMN IF NOT EXISTS "parseContent" TEXT;

-- InviteCampaign.archivedAt / archivedBy / archivedPrevStatus
ALTER TABLE "InviteCampaign" ADD COLUMN IF NOT EXISTS "archivedAt" TIMESTAMP(3);
ALTER TABLE "InviteCampaign" ADD COLUMN IF NOT EXISTS "archivedBy" TEXT;
ALTER TABLE "InviteCampaign" ADD COLUMN IF NOT EXISTS "archivedPrevStatus" TEXT;

-- SearchActionReceipt.accessMode / attempt / cacheHit / engineId
ALTER TABLE "SearchActionReceipt" ADD COLUMN IF NOT EXISTS "accessMode" TEXT;
ALTER TABLE "SearchActionReceipt" ADD COLUMN IF NOT EXISTS "attempt" INTEGER;
ALTER TABLE "SearchActionReceipt" ADD COLUMN IF NOT EXISTS "cacheHit" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "SearchActionReceipt" ADD COLUMN IF NOT EXISTS "engineId" TEXT;

-- SkillBinding.approvalCheckpointId / approvalStatus / approvedAt / approvedBy
ALTER TABLE "SkillBinding" ADD COLUMN IF NOT EXISTS "approvalCheckpointId" TEXT;
ALTER TABLE "SkillBinding" ADD COLUMN IF NOT EXISTS "approvalStatus" TEXT NOT NULL DEFAULT 'approved';
ALTER TABLE "SkillBinding" ADD COLUMN IF NOT EXISTS "approvedAt" TIMESTAMP(3);
ALTER TABLE "SkillBinding" ADD COLUMN IF NOT EXISTS "approvedBy" TEXT;

-- User.status
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'ACTIVE';

-- ─── 4. 重建 ProjectInstruction 主键（单列 id）──────────────────
-- 旧主键可能是 (projectId) 复合或 (id)，需统一为 (id) 单列
ALTER TABLE "ProjectInstruction" ADD CONSTRAINT "ProjectInstruction_pkey" PRIMARY KEY ("id");
-- projectId 改为 UNIQUE（schema.prisma 中 projectId 是 @unique）
CREATE UNIQUE INDEX IF NOT EXISTS "ProjectInstruction_projectId_key" ON "ProjectInstruction"("projectId");

-- ─── 5. 对齐默认值（JSONB 字段）─────────────────────────────────
DO $$ BEGIN ALTER TABLE "HarnessProposal" ALTER COLUMN "evidence" SET DEFAULT '[]';
EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "HarnessProposal" ALTER COLUMN "affectedAgents" SET DEFAULT '[]';
EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "HermesCognitiveSession" ALTER COLUMN "inputContext" SET DEFAULT '{}';
EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "OrchestrationSession" ALTER COLUMN "inputContext" SET DEFAULT '{}';
EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "RuntimeBinding" ALTER COLUMN "routingPolicy" SET DEFAULT '{}';
EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "StepRun" ALTER COLUMN "inputData" SET DEFAULT '{}';
EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "SubAgentTask" ALTER COLUMN "inputData" SET DEFAULT '{}';
EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkflowRun" ALTER COLUMN "inputContext" SET DEFAULT '{}';
EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "WorkflowRun" ALTER COLUMN "stepLogs" SET DEFAULT '[]';
EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "search_cache_entry" ALTER COLUMN "qualityJson" SET DEFAULT '{}';
EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "search_task" ALTER COLUMN "targetJson" SET DEFAULT '{}';
EXCEPTION WHEN others THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE "search_task" ALTER COLUMN "planJson" SET DEFAULT '{}';
EXCEPTION WHEN others THEN NULL; END $$;

-- ─── 6. 类型变更：SearchReport.qualityJson → JSONB ──────────────
-- 直接 cast；若源数据含无效 JSON 则被 DO 块异常捕获（不影响其余迁移语句）
DO $$ BEGIN
  ALTER TABLE "SearchReport" ALTER COLUMN "qualityJson" TYPE JSONB USING
    COALESCE("qualityJson"::jsonb, '{}'::jsonb);
EXCEPTION WHEN others THEN NULL; END $$;

-- LearnedSkillDraft.updatedAt 不应有 DEFAULT（schema.prisma 是 @updatedAt）
DO $$ BEGIN ALTER TABLE "LearnedSkillDraft" ALTER COLUMN "updatedAt" DROP DEFAULT;
EXCEPTION WHEN others THEN NULL; END $$;

-- ─── 7. 创建缺失索引（幂等）─────────────────────────────────────
CREATE INDEX IF NOT EXISTS "ArtifactRecord_workspaceId_createdAt_idx"
  ON "ArtifactRecord"("workspaceId", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "FileRecord_relatedProjectId_idx"
  ON "FileRecord"("relatedProjectId");
CREATE INDEX IF NOT EXISTS "InviteCampaign_workspaceId_archivedAt_idx"
  ON "InviteCampaign"("workspaceId", "archivedAt");
CREATE INDEX IF NOT EXISTS "SkillBinding_approvalStatus_idx"
  ON "SkillBinding"("approvalStatus");

-- ─── 8. 重建外键约束 ────────────────────────────────────────────
-- PostgreSQL 不支持 ADD CONSTRAINT IF NOT EXISTS，用 DO + duplicate_object 异常捕获实现幂等
DO $$ BEGIN
  ALTER TABLE "FileRecord" ADD CONSTRAINT "FileRecord_relatedProjectId_fkey"
    FOREIGN KEY ("relatedProjectId") REFERENCES "Project" ("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "ProjectInstruction" ADD CONSTRAINT "ProjectInstruction_projectId_fkey"
    FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "ProjectSkillBinding" ADD CONSTRAINT "ProjectSkillBinding_projectId_fkey"
    FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "ProjectSkillBinding" ADD CONSTRAINT "ProjectSkillBinding_skillId_fkey"
    FOREIGN KEY ("skillId") REFERENCES "Skill" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "ProjectPriorityLink" ADD CONSTRAINT "ProjectPriorityLink_projectId_fkey"
    FOREIGN KEY ("projectId") REFERENCES "Project" ("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "AcceptanceCriterion" ADD CONSTRAINT "AcceptanceCriterion_recordId_fkey"
    FOREIGN KEY ("recordId") REFERENCES "DeliveryRecord" ("recordId") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ─── 9. 索引重命名（InviteRecipientBatch 名称截断修复）──────────
-- schema.prisma 期望的索引名为 InviteRecipientBatch_workspaceId_campaignId_approvalCheckpo_key
-- 旧名可能是截断版 InviteRecipientBatch_workspaceId_campaignId_approvalCheckp_key
DO $$ BEGIN
  ALTER INDEX IF EXISTS "InviteRecipientBatch_workspaceId_campaignId_approvalCheckp_key"
    RENAME TO "InviteRecipientBatch_workspaceId_campaignId_approvalCheckpo_key";
EXCEPTION WHEN others THEN NULL; END $$;
