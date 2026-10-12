-- A4 ModelUsageRecord 引用键（P1，docs/invite-governance-closure-hardening.md）
-- 可空列：记录侧有值即写；历史数据按 binding→(userId, workspaceId) 兜底归因，不回填不阻断
ALTER TABLE "ModelUsageRecord" ADD COLUMN "campaignId" TEXT;
ALTER TABLE "ModelUsageRecord" ADD COLUMN "bindingId" TEXT;

CREATE INDEX "ModelUsageRecord_campaignId_idx" ON "ModelUsageRecord"("campaignId");
CREATE INDEX "ModelUsageRecord_bindingId_idx" ON "ModelUsageRecord"("bindingId");
