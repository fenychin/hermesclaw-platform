-- Phase 1: 聊天意图分流 — ConversationMessage 加 taskId/workflowRunId/traceId 可查询关联
ALTER TABLE "ConversationMessage" ADD COLUMN "taskId" TEXT;
ALTER TABLE "ConversationMessage" ADD COLUMN "workflowRunId" TEXT;
ALTER TABLE "ConversationMessage" ADD COLUMN "traceId" TEXT;

CREATE INDEX "ConversationMessage_taskId_idx" ON "ConversationMessage"("taskId");
CREATE INDEX "ConversationMessage_workflowRunId_idx" ON "ConversationMessage"("workflowRunId");
CREATE INDEX "ConversationMessage_traceId_idx" ON "ConversationMessage"("traceId");
