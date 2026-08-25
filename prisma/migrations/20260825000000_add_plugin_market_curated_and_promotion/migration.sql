-- 插件市场：精选清单运行时覆盖层
CREATE TABLE "CuratedPlugin" (
    "pluginId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "introZh" TEXT NOT NULL,
    "repo" TEXT NOT NULL,
    "repoUrl" TEXT NOT NULL,
    "stars" INTEGER NOT NULL DEFAULT 0,
    "category" TEXT NOT NULL DEFAULT 'tools',
    "tags" TEXT NOT NULL DEFAULT '[]',
    "capabilities" TEXT NOT NULL DEFAULT '[]',
    "icon" TEXT NOT NULL DEFAULT '🧩',
    "status" TEXT NOT NULL DEFAULT 'active',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CuratedPlugin_pkey" PRIMARY KEY ("pluginId")
);

-- 插件市场：入驻申请状态枚举
CREATE TYPE "PluginPromotionStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- 插件市场：入驻申请
CREATE TABLE "PluginPromotionApplication" (
    "id" TEXT NOT NULL,
    "pluginId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "repoUrl" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'community',
    "reason" TEXT,
    "status" "PluginPromotionStatus" NOT NULL DEFAULT 'PENDING',
    "introZh" TEXT,
    "category" TEXT,
    "icon" TEXT,
    "capabilitiesJson" TEXT NOT NULL DEFAULT '[]',
    "tagsJson" TEXT NOT NULL DEFAULT '[]',
    "reviewedBy" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "reviewNote" TEXT,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PluginPromotionApplication_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "PluginPromotionApplication_pluginId_idx" ON "PluginPromotionApplication"("pluginId");
CREATE INDEX "PluginPromotionApplication_status_idx" ON "PluginPromotionApplication"("status");