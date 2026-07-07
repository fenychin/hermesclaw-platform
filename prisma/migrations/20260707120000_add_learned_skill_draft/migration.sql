-- Migration: add_learned_skill_draft
-- 日期: 2026-07-07
-- 阶段: 子任务3 — Skills 调用链修复 + 自学习沉淀最小闭环 (v3.43.00-dev)
-- 参照: AGENTS.md §3.1.1 (能力注册可装载/停用/升级/回滚), §4.2 (SkillBinding 须经审批),
--       §6.4 (审批防线 workspaceId 归属校验), §6.5 (审批检查点生命周期与 AuditLog 强关联)
--
-- 此 migration 包含三项变更:
--   1. 新建 enum LearnedSkillDraftStatus (pending_review / approved / rejected)
--   2. 新建 enum LearnedSkillDraftProposedBy (user / agent / system)
--   3. 新建 LearnedSkillDraft 表 — Skill 自学习产出草稿
--   4. Workspace 表反向关系 learnedSkillDrafts (无需 ALTER TABLE, Prisma 自动处理)
--
-- 审阅清单（人工过目后再 apply）:
--   □ 无意外的 DROP TABLE / DROP COLUMN
--   □ 无意外的 CASCADE 删除
--   □ 索引名称不冲突
--   □ 外键引用表已存在 (Workspace)
--   □ enum 值与 SkillDraft 契约对齐 (packages/event-contracts/src/skill-draft.ts v0.1.0)
--
-- 注：由于本地已通过 `prisma db push` 同步过 schema，数据库中已存在本表。
--     执行 `prisma migrate resolve --applied 20260707120000_add_learned_skill_draft` 标记为已应用即可。

-- ============================================================
-- 1. enum LearnedSkillDraftStatus
-- ============================================================
DO $$ BEGIN
    CREATE TYPE "LearnedSkillDraftStatus" AS ENUM ('pending_review', 'approved', 'rejected');
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

-- ============================================================
-- 2. enum LearnedSkillDraftProposedBy
-- ============================================================
DO $$ BEGIN
    CREATE TYPE "LearnedSkillDraftProposedBy" AS ENUM ('user', 'agent', 'system');
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

-- ============================================================
-- 3. LearnedSkillDraft 表
-- ============================================================
CREATE TABLE IF NOT EXISTS "LearnedSkillDraft" (
    "id" TEXT NOT NULL,
    "skillDraftId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "sourceWorkflowRunId" TEXT,
    "sourceSkillId" TEXT NOT NULL,
    "proposedBy" "LearnedSkillDraftProposedBy" NOT NULL DEFAULT 'agent',
    "trigger" TEXT NOT NULL,
    "draftContent" TEXT NOT NULL,
    "rationale" TEXT NOT NULL,
    "status" "LearnedSkillDraftStatus" NOT NULL DEFAULT 'pending_review',
    "approvalCheckpointId" TEXT,
    "reviewedBy" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "rejectedReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LearnedSkillDraft_pkey" PRIMARY KEY ("id")
);

-- 索引 (独立创建，不依赖 Prisma 命名)
CREATE UNIQUE INDEX IF NOT EXISTS "LearnedSkillDraft_skillDraftId_key" ON "LearnedSkillDraft"("skillDraftId");
CREATE INDEX IF NOT EXISTS "LearnedSkillDraft_workspaceId_status_idx" ON "LearnedSkillDraft"("workspaceId", "status");
CREATE INDEX IF NOT EXISTS "LearnedSkillDraft_sourceSkillId_idx" ON "LearnedSkillDraft"("sourceSkillId");
CREATE INDEX IF NOT EXISTS "LearnedSkillDraft_sourceWorkflowRunId_idx" ON "LearnedSkillDraft"("sourceWorkflowRunId");
CREATE INDEX IF NOT EXISTS "LearnedSkillDraft_approvalCheckpointId_idx" ON "LearnedSkillDraft"("approvalCheckpointId");

-- ============================================================
-- 4. 外键约束（Workspace 表已存在，安全添加）
-- ============================================================
DO $$ BEGIN
    ALTER TABLE "LearnedSkillDraft" ADD CONSTRAINT "LearnedSkillDraft_workspaceId_fkey"
        FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;
