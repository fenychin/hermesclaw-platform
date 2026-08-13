-- 补齐 Conversation.userId 列
-- 背景：schema.prisma 中 Conversation.userId 字段用于用户级数据隔离（CLAUDE.md 数据主权原则）
-- 但 20260613115916_init migration 创建 Conversation 表时未包含此列，且后续无 ALTER TABLE "Conversation" 迁移。
-- 导致运行期生成 client 期待 userId 列存在，但 PostgreSQL 实际表中无此列，触发
-- "Invalid `prisma.conversation.create()` invocation: The column `(not available)` does not exist in the current database."
--
-- 防御性包裹：duplicate_column 异常忽略，允许在历史 DB 已手动加过列时跳过。
DO $$ BEGIN
  ALTER TABLE "Conversation" ADD COLUMN "userId" TEXT;
EXCEPTION WHEN duplicate_column THEN NULL; END $$;

-- 同步缺失的索引（schema.prisma @@index([userId]) 与 @@index([workspaceId, userId, updatedAt])）
-- 使用 IF NOT EXISTS 防止重复创建（Postgres 9.5+ 支持）。
CREATE INDEX IF NOT EXISTS "Conversation_userId_idx" ON "Conversation"("userId");
CREATE INDEX IF NOT EXISTS "Conversation_workspaceId_userId_updatedAt_idx"
  ON "Conversation"("workspaceId", "userId", "updatedAt");