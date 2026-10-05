-- 2026-10-05 生产蓝绿部署前漂移修复（手写增量迁移，additive only）
--
-- 背景：commit 24bd9ca2（素材收藏落库 + 素材中心 CRUD）为 StudioTemplateFavorite /
-- StudioMediaFavorite / StudioTemplateStat 三个模型追加了 schema 定义，但未生成
-- 对应迁移 → 生产 DB（173 表）与 schema（176 模型）漂移 3 张表，容器启动链
-- m10-verify-tables 校验失败（set -e）中断后台链，openclaw gateway 未启动。
--
-- 生成方式：prisma migrate diff --from-empty --to-schema（Prisma 7.8.0），
-- 抽取上述 3 表的 CREATE TABLE + CREATE INDEX 段落，人工核验为纯增量
--（无 DROP / 无对既有表的改动 / 无枚举依赖）。

-- CreateTable
CREATE TABLE "studio_template_favorites" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "studio_template_favorites_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "studio_media_favorites" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "jobType" TEXT NOT NULL DEFAULT 'image',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "studio_media_favorites_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "studio_template_stats" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "templateId" TEXT NOT NULL,
    "clickCount" INTEGER NOT NULL DEFAULT 0,
    "lastClickedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "studio_template_stats_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "studio_template_favorites_workspaceId_userId_idx" ON "studio_template_favorites"("workspaceId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "studio_template_favorites_workspaceId_userId_templateId_key" ON "studio_template_favorites"("workspaceId", "userId", "templateId");

-- CreateIndex
CREATE INDEX "studio_media_favorites_workspaceId_userId_idx" ON "studio_media_favorites"("workspaceId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "studio_media_favorites_workspaceId_userId_assetId_key" ON "studio_media_favorites"("workspaceId", "userId", "assetId");

-- CreateIndex
CREATE INDEX "studio_template_stats_workspaceId_idx" ON "studio_template_stats"("workspaceId");

-- CreateIndex
CREATE UNIQUE INDEX "studio_template_stats_workspaceId_templateId_key" ON "studio_template_stats"("workspaceId", "templateId");
