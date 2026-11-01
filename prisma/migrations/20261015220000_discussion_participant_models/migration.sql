-- 讨论引擎模型多样性（2026-10-15）：各参与智能体独立模型分配（additive，可空）
-- AlterTable
ALTER TABLE "ProjectDiscussionSession" ADD COLUMN "participantModels" TEXT;
