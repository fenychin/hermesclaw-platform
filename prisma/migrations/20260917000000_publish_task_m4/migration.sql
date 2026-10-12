-- M4 审核、发布包与安全分发：ApprovalCheckpoint 域扩展 + PublishTask / ExportPackage
-- 纯净增量（手写迁移）：仅包含 schema.prisma 的 M4 变更。
-- 注意：本仓 migrate dev 会被历史迁移 checksum 漂移阻断，且 migrate diff 会夹带
-- 既有漂移杂音（含 DROP COLUMN "Agent"."externalPluginHooks" 等危险修复），
-- 故本迁移手写并经 `prisma migrate deploy` 应用（对齐执行计划部署侧纪律）。

-- AlterTable: ApprovalCheckpoint M4 域扩展（全可空，兼容 workflow/brief 域旧数据）
ALTER TABLE "ApprovalCheckpoint" ADD COLUMN     "entityType" TEXT,
ADD COLUMN     "entityId" TEXT,
ADD COLUMN     "requestedBy" TEXT,
ADD COLUMN     "reviewComment" TEXT,
ADD COLUMN     "checklist" JSONB;

-- CreateTable: 发布任务（状态机 DRAFT -> READY -> SCHEDULED -> PUBLISHED | FAILED | CANCELLED）
CREATE TABLE "publish_tasks" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "campaignId" TEXT,
    "scriptId" TEXT,
    "title" TEXT NOT NULL,
    "caption" TEXT NOT NULL DEFAULT '',
    "hashtags" JSONB NOT NULL DEFAULT '[]',
    "locale" TEXT NOT NULL DEFAULT 'en-US',
    "channel" TEXT NOT NULL DEFAULT 'export',
    "scheduledAt" TIMESTAMP(3),
    "coverAssetId" TEXT,
    "contentAssetIds" JSONB NOT NULL DEFAULT '[]',
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "approvalCheckpointId" TEXT,
    "approvalRevision" INTEGER NOT NULL DEFAULT 1,
    "exportPackageUrl" TEXT,
    "externalReference" JSONB,
    "failureReason" JSONB,
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "createdBy" TEXT NOT NULL,
    "updatedBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "publish_tasks_pkey" PRIMARY KEY ("id")
);

-- CreateTable: 导出包（zip 真产物，走 media-storage）
CREATE TABLE "export_packages" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "publishTaskId" TEXT NOT NULL,
    "bundleKey" TEXT NOT NULL,
    "bundleUrl" TEXT NOT NULL,
    "manifest" JSONB NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'READY',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "export_packages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "publish_tasks_workspaceId_status_idx" ON "publish_tasks"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "publish_tasks_workspaceId_campaignId_idx" ON "publish_tasks"("workspaceId", "campaignId");

-- CreateIndex
CREATE INDEX "publish_tasks_scriptId_idx" ON "publish_tasks"("scriptId");

-- CreateIndex
CREATE INDEX "export_packages_workspaceId_publishTaskId_idx" ON "export_packages"("workspaceId", "publishTaskId");

-- CreateIndex: 按业务实体查审批历史
CREATE INDEX "ApprovalCheckpoint_entityType_entityId_idx" ON "ApprovalCheckpoint"("entityType", "entityId");
