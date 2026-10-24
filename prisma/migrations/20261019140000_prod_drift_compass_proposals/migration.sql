-- 2026-10-19 生产漂移补齐：compass_proposals 建表（additive only）
--
-- 背景：CompassProposal（诊断罗盘方案）此前只存在于 schema.prisma 与开发库
--（历史经 db push 而非 migration 创建），migration 链中无建表语句 —— 2026-10-18
-- 迁移注释已标记该 drift「另行处理」但一直未落地。本次发布（标准编队打样）
-- 的 getFleetOverview / deployFleet 均查询 compass_proposals，生产库缺表导致
-- GET /api/brain/fleet 与 POST /api/brain/fleet/deploy 双双 500（候选验收发现）。
--
-- 本迁移按开发库权威结构补建（生产库全库对比确认仅缺此一张表/15 列，其余完全同步）。
-- 全部为 additive 操作，不影响旧版本（f97037c8 不查询该表）。

-- CreateTable
CREATE TABLE "compass_proposals" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "clientName" TEXT NOT NULL,
    "country" TEXT NOT NULL,
    "packageMode" TEXT NOT NULL,
    "industryId" TEXT NOT NULL DEFAULT '',
    "industryName" TEXT NOT NULL DEFAULT '',
    "surveyMode" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "planMarkdown" TEXT NOT NULL,
    "submissionJson" TEXT NOT NULL,
    "engine" TEXT NOT NULL,
    "fallbackUsed" BOOLEAN NOT NULL DEFAULT false,
    "projectId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "compass_proposals_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "compass_proposals_workspaceId_createdAt_idx" ON "compass_proposals"("workspaceId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "compass_proposals_projectId_idx" ON "compass_proposals"("projectId");
