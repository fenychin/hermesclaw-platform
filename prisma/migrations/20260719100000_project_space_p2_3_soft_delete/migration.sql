-- P2.3 ProjectSkillBinding / ProjectPriorityLink 软删除改造
-- 依据 AGENTS.md §3.5「审计轨迹禁止物理删除，过期数据只允许归档（软标记）」
--
-- 变更内容：
--   1. ProjectSkillBinding 新增 deletedAt DateTime? 字段 + 索引
--   2. ProjectSkillBinding 移除原 @@unique([projectId, skillId]) 约束
--      改用 partial unique index：仅 deletedAt IS NULL 的记录参与唯一性约束
--      这样允许"复活"已软删除的同 skillId 绑定（重新绑定时不冲突）
--   3. ProjectPriorityLink 新增 deletedAt DateTime? 字段 + 索引

-- ─── 1. ProjectSkillBinding 软删除字段 ───
ALTER TABLE "ProjectSkillBinding" ADD COLUMN "deletedAt" TIMESTAMP(3);
CREATE INDEX "ProjectSkillBinding_deletedAt_idx" ON "ProjectSkillBinding"("deletedAt");

-- ─── 2. 移除原复合唯一约束 + 创建 partial unique index ───
-- PostgreSQL 不支持 IF EXISTS 子句在 DROP CONSTRAINT 中直接使用，
-- 需要先查询 constraint 名称。Prisma 默认生成 "ProjectSkillBinding_projectId_skillId_key"
ALTER TABLE "ProjectSkillBinding" DROP CONSTRAINT IF EXISTS "ProjectSkillBinding_projectId_skillId_key";

-- 创建 partial unique index：仅对未软删除的记录强制 (projectId, skillId) 唯一性
-- 这样软删除的同 skillId 绑定可以保留在表中（审计追溯），重新绑定时不冲突
CREATE UNIQUE INDEX "ProjectSkillBinding_projectId_skillId_active_uniq"
  ON "ProjectSkillBinding"("projectId", "skillId")
  WHERE "deletedAt" IS NULL;

-- ─── 3. ProjectPriorityLink 软删除字段 ───
ALTER TABLE "ProjectPriorityLink" ADD COLUMN "deletedAt" TIMESTAMP(3);
CREATE INDEX "ProjectPriorityLink_deletedAt_idx" ON "ProjectPriorityLink"("deletedAt");
