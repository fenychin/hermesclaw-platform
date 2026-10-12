-- M5 数据回流、实验与复盘：PerformanceMetric / Experiment
-- 纯净增量（手写迁移）：仅包含 schema.prisma 的 M5 变更。
-- 注意：本仓 migrate dev 会被历史迁移 checksum 漂移阻断，且 migrate diff 会夹带
-- 既有漂移杂音，故本迁移手写并经 `prisma migrate deploy` 应用（对齐 M4 先例）。

-- CreateTable: 表现指标（唯一键 publishTaskId+metricDate+source；ctr 计算列；attribution 导入时冻结）
CREATE TABLE "performance_metrics" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "publishTaskId" TEXT NOT NULL,
    "metricDate" DATE NOT NULL,
    "impressions" INTEGER NOT NULL,
    "views" INTEGER,
    "watch3sRate" DOUBLE PRECISION,
    "completionRate" DOUBLE PRECISION,
    "clicks" INTEGER,
    "ctr" DOUBLE PRECISION,
    "engagements" INTEGER,
    "leads" INTEGER,
    "conversions" INTEGER,
    "revenue" DOUBLE PRECISION,
    "source" TEXT NOT NULL,
    "rawPayload" JSONB NOT NULL,
    "attribution" JSONB NOT NULL,
    "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "importedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "performance_metrics_pkey" PRIMARY KEY ("id")
);

-- CreateTable: 实验（DRAFT -> CONCLUDED；variants JSON；retrospective 三分离硬 schema）
CREATE TABLE "experiments" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "hypothesis" TEXT NOT NULL,
    "primaryMetric" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "variants" JSONB NOT NULL,
    "winningVariantId" TEXT,
    "decisionReason" TEXT,
    "retrospective" JSONB,
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "experiments_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "performance_metrics_publishTaskId_metricDate_source_key" ON "performance_metrics"("publishTaskId", "metricDate", "source");

-- CreateIndex
CREATE INDEX "performance_metrics_workspaceId_idx" ON "performance_metrics"("workspaceId");

-- CreateIndex
CREATE INDEX "performance_metrics_workspaceId_publishTaskId_idx" ON "performance_metrics"("workspaceId", "publishTaskId");

-- CreateIndex
CREATE INDEX "performance_metrics_publishTaskId_idx" ON "performance_metrics"("publishTaskId");

-- CreateIndex
CREATE INDEX "experiments_workspaceId_campaignId_idx" ON "experiments"("workspaceId", "campaignId");

-- CreateIndex
CREATE INDEX "experiments_workspaceId_status_idx" ON "experiments"("workspaceId", "status");
