-- 讨论引擎流式状态（2026-10-15）：当前发言人字段（additive，可空）
-- AlterTable
ALTER TABLE "ProjectDiscussionSession" ADD COLUMN "currentSpeakerAgentId" TEXT;
