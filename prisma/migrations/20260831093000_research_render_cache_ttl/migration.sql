-- ResearchRenderCache TTL 过期字段（待办 B，2026-08-31）
-- 为缓存增加 expiresAt 惰性过期列 + 清扫索引，配合 cron /api/cron/prune-render-cache 定期清理。

-- AlterTable: 新增 expiresAt（NOT NULL，默认当前时间 + 30 天，回填存量行）
ALTER TABLE "research_render_cache" ADD COLUMN "expiresAt" TIMESTAMP(3) NOT NULL DEFAULT (CURRENT_TIMESTAMP + INTERVAL '30 days');

-- CreateIndex: TTL 清扫索引（cron 按 expiresAt < now 扫描删除）
CREATE INDEX "research_render_cache_expiresAt_idx" ON "research_render_cache"("expiresAt");