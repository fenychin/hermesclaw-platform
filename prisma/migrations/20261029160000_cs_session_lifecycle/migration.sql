-- 客服会话生命周期（2026-10-29 会话结案机制，additive only）
--   ImChatMapping.csStatus: active | closed；结案后客户新消息自动复开
ALTER TABLE "ImChatMapping" ADD COLUMN IF NOT EXISTS "csStatus" TEXT NOT NULL DEFAULT 'active';
ALTER TABLE "ImChatMapping" ADD COLUMN IF NOT EXISTS "csClosedAt" TIMESTAMP(3);
ALTER TABLE "ImChatMapping" ADD COLUMN IF NOT EXISTS "csClosedBy" TEXT;
CREATE INDEX IF NOT EXISTS "ImChatMapping_projectId_csStatus_idx" ON "ImChatMapping"("projectId", "csStatus");
