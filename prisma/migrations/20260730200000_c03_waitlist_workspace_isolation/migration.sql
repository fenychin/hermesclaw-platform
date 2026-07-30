-- C-03 修复：WaitlistEntry 加 workspace 隔离
-- 1. 添加 workspaceId 字段（NOT NULL DEFAULT 'default'，现有数据自动填充）
-- 2. 删除原 email 全局唯一索引
-- 3. 添加 (workspaceId, email) 复合唯一索引
-- 4. 添加 (workspaceId, status) 复合索引

ALTER TABLE "WaitlistEntry" ADD COLUMN "workspaceId" TEXT NOT NULL DEFAULT 'default';

-- 删除原 email 全局唯一索引（Prisma 生成的索引名为 WaitlistEntry_email_key）
DROP INDEX IF EXISTS "WaitlistEntry_email_key";

-- 添加复合唯一索引（workspace 内 email 唯一）
CREATE UNIQUE INDEX "WaitlistEntry_workspaceId_email_key"
  ON "WaitlistEntry" ("workspaceId", "email");

-- 添加 workspaceId + status 复合索引（按 workspace 查询申请列表时加速）
CREATE INDEX "WaitlistEntry_workspaceId_status_idx"
  ON "WaitlistEntry" ("workspaceId", "status");
