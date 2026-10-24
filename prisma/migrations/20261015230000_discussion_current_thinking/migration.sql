-- 讨论引擎流式思考过程（2026-10-15）：实时思考内容瞬态字段（additive，可空）
-- AlterTable
ALTER TABLE "ProjectDiscussionSession" ADD COLUMN "currentThinking" TEXT;
