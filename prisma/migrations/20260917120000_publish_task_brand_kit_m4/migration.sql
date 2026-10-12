-- M4 E2E 揭出缺陷修复：PublishTask 落库 brandKitId（BrandKit 软引用，无 FK 服务层校验）。
-- 缺陷根因：创建入参 brandKitId 仅参与创建时预检门禁、不落库；发起审批时
-- createPublishApproval 硬编码 brandKitId=null，无 Script/Campaign 关联的任务
-- 解析链全落空 → PUBLISH_BRANDKIT_REQUIRED → 门禁误拦（fail-closed 误触发）。
-- 纯净增量（手写迁移，对齐 20260917000000_publish_task_m4 的手写纪律）。

-- AlterTable
ALTER TABLE "publish_tasks" ADD COLUMN     "brandKitId" TEXT;

-- CreateIndex
CREATE INDEX "publish_tasks_brandKitId_idx" ON "publish_tasks"("brandKitId");
