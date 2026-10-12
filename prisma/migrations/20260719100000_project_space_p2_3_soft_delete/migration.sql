-- P2.3 ProjectSkillBinding / ProjectPriorityLink 软删除改造
-- 依据 AGENTS.md §3.5「审计轨迹禁止物理删除，过期数据只允许归档（软标记）」
--
-- 变更内容：
--   1. ProjectSkillBinding 新增 deletedAt DateTime? 字段 + 索引
--   2. ProjectSkillBinding 移除原 @@unique([projectId, skillId]) 约束
--      改用 partial unique index：仅 deletedAt IS NULL 的记录参与唯一性约束
--      这样允许"复活"已软删除的同 skillId 绑定（重新绑定时不冲突）
--   3. ProjectPriorityLink 新增 deletedAt DateTime? 字段 + 索引
--
-- F-1 修复（2026-07-24）：前置 CREATE TABLE IF NOT EXISTS 三个 Project 子表
--   根因：ProjectInstruction / ProjectSkillBinding / ProjectPriorityLink 三个表
--   在 schema.prisma 中声明，但从未在任何 migration 中 CREATE TABLE。
--   在生产/dev 库中通过 prisma db push 创建，但 prisma migrate reset 只执行
--   migration SQL，不执行 db push，导致全新测试库上 ALTER TABLE 找不到表。
--   修复：在 ALTER 前先用 IF NOT EXISTS 创建表（与 schema.prisma 字段对齐）。

-- ─── 0. 前置创建缺失的 Project 子表（幂等） ───
CREATE TABLE IF NOT EXISTS "ProjectInstruction" (
  "id"          TEXT     NOT NULL,
  "projectId"   TEXT     NOT NULL,
  "workspaceId" TEXT     NOT NULL DEFAULT 'default',
  "content"     TEXT     NOT NULL,
  "version"     TEXT     NOT NULL DEFAULT '1.0.0',
  "updatedAt"   TIMESTAMP(3) NOT NULL,
  "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ProjectInstruction_pkey" PRIMARY KEY ("projectId")
);
CREATE INDEX IF NOT EXISTS "ProjectInstruction_workspaceId_idx" ON "ProjectInstruction"("workspaceId");
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE constraint_name = 'ProjectInstruction_projectId_fkey'
  ) THEN
    ALTER TABLE "ProjectInstruction" ADD CONSTRAINT "ProjectInstruction_projectId_fkey"
      FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "ProjectSkillBinding" (
  "id"                   TEXT     NOT NULL,
  "projectId"            TEXT     NOT NULL,
  "skillId"              TEXT     NOT NULL,
  "workspaceId"          TEXT     NOT NULL DEFAULT 'default',
  "createdAt"            TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "approvalStatus"       TEXT     NOT NULL DEFAULT 'approved',
  "approvalCheckpointId" TEXT,
  "approvedAt"           TIMESTAMP(3),
  "approvedBy"           TEXT,
  CONSTRAINT "ProjectSkillBinding_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "ProjectSkillBinding_projectId_idx" ON "ProjectSkillBinding"("projectId");
CREATE INDEX IF NOT EXISTS "ProjectSkillBinding_skillId_idx" ON "ProjectSkillBinding"("skillId");
CREATE INDEX IF NOT EXISTS "ProjectSkillBinding_workspaceId_idx" ON "ProjectSkillBinding"("workspaceId");
CREATE INDEX IF NOT EXISTS "ProjectSkillBinding_approvalStatus_idx" ON "ProjectSkillBinding"("approvalStatus");
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE constraint_name = 'ProjectSkillBinding_projectId_fkey'
  ) THEN
    ALTER TABLE "ProjectSkillBinding" ADD CONSTRAINT "ProjectSkillBinding_projectId_fkey"
      FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE;
  END IF;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE constraint_name = 'ProjectSkillBinding_skillId_fkey'
  ) THEN
    ALTER TABLE "ProjectSkillBinding" ADD CONSTRAINT "ProjectSkillBinding_skillId_fkey"
      FOREIGN KEY ("skillId") REFERENCES "Skill"("id") ON DELETE CASCADE;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "ProjectPriorityLink" (
  "id"          TEXT     NOT NULL,
  "projectId"   TEXT     NOT NULL,
  "workspaceId" TEXT     NOT NULL DEFAULT 'default',
  "title"       TEXT     NOT NULL,
  "url"         TEXT     NOT NULL,
  "connectorId" TEXT,
  "createdAt"   TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt"   TIMESTAMP(3) NOT NULL,
  CONSTRAINT "ProjectPriorityLink_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "ProjectPriorityLink_projectId_idx" ON "ProjectPriorityLink"("projectId");
CREATE INDEX IF NOT EXISTS "ProjectPriorityLink_workspaceId_idx" ON "ProjectPriorityLink"("workspaceId");
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE constraint_name = 'ProjectPriorityLink_projectId_fkey'
  ) THEN
    ALTER TABLE "ProjectPriorityLink" ADD CONSTRAINT "ProjectPriorityLink_projectId_fkey"
      FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE;
  END IF;
END $$;

-- ─── 1. ProjectSkillBinding 软删除字段 ───
ALTER TABLE "ProjectSkillBinding" ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "ProjectSkillBinding_deletedAt_idx" ON "ProjectSkillBinding"("deletedAt");

-- ─── 2. 移除原复合唯一约束 + 创建 partial unique index ───
-- PostgreSQL 不支持 IF EXISTS 子句在 DROP CONSTRAINT 中直接使用，
-- 需要先查询 constraint 名称。Prisma 默认生成 "ProjectSkillBinding_projectId_skillId_key"
ALTER TABLE "ProjectSkillBinding" DROP CONSTRAINT IF EXISTS "ProjectSkillBinding_projectId_skillId_key";

-- 创建 partial unique index：仅对未软删除的记录强制 (projectId, skillId) 唯一性
-- 这样软删除的同 skillId 绑定可以保留在表中（审计追溯），重新绑定时不冲突
CREATE UNIQUE INDEX IF NOT EXISTS "ProjectSkillBinding_projectId_skillId_active_uniq"
  ON "ProjectSkillBinding"("projectId", "skillId")
  WHERE "deletedAt" IS NULL;

-- ─── 3. ProjectPriorityLink 软删除字段 ───
ALTER TABLE "ProjectPriorityLink" ADD COLUMN IF NOT EXISTS "deletedAt" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "ProjectPriorityLink_deletedAt_idx" ON "ProjectPriorityLink"("deletedAt");
