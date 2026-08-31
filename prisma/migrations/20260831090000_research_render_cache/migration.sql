-- 深度研究 HTML 渲染缓存（待办 B，2026-08-31）
-- render-html 确定性渲染结果的跨进程/重启持久化缓存。
-- 仅新增 1 表 + 索引，不改动任何既有表。

-- CreateTable
CREATE TABLE "research_render_cache" (
    "id" TEXT NOT NULL,
    "cacheKey" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "topic" TEXT NOT NULL DEFAULT '',
    "body" JSONB NOT NULL,
    "hitCount" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "research_render_cache_pkey" PRIMARY KEY ("id")
);

-- CreateIndex: cacheKey 全局唯一（查 key 用）
CREATE UNIQUE INDEX "research_render_cache_cacheKey_key" ON "research_render_cache"("cacheKey");

-- CreateIndex: workspace + cacheKey 复合唯一（防止跨租户读取，按 workspace 隔离）
CREATE UNIQUE INDEX "research_render_cache_workspaceId_cacheKey_key" ON "research_render_cache"("workspaceId", "cacheKey");

-- CreateIndex: workspace 维度批量检索/清理
CREATE INDEX "research_render_cache_workspaceId_idx" ON "research_render_cache"("workspaceId");