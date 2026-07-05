-- TD-2026-06-17-002: WorkspaceMember 主键模型修复
-- 旧主键 @@id([workspaceId, userId]) 与前端期望的 member.id 不一致；
-- 业务层用 `${workspaceId}:${userId}` 字符串拼接绕过，且 createdAt 强制为 null。
-- 本迁移（PostgreSQL 版）：
--   1. 引入 id 列（cuid，PK）
--   2. 引入 createdAt 列（默认 now()）
--   3. 移除旧复合主键
--   4. 补 (workspaceId) / (userId) 索引，承接 listMembers / 查找用户加入工作空间的查询
--   5. 加 (workspaceId, userId) 唯一约束，等价旧主键语义

ALTER TABLE "WorkspaceMember" ADD COLUMN "id" TEXT NOT NULL DEFAULT gen_random_uuid()::text;
ALTER TABLE "WorkspaceMember" ADD COLUMN "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

ALTER TABLE "WorkspaceMember" DROP CONSTRAINT "WorkspaceMember_pkey";
ALTER TABLE "WorkspaceMember" ADD CONSTRAINT "WorkspaceMember_pkey" PRIMARY KEY ("id");

CREATE UNIQUE INDEX "WorkspaceMember_workspaceId_userId_key" ON "WorkspaceMember"("workspaceId", "userId");
CREATE INDEX "WorkspaceMember_workspaceId_idx" ON "WorkspaceMember"("workspaceId");
CREATE INDEX "WorkspaceMember_userId_idx" ON "WorkspaceMember"("userId");
