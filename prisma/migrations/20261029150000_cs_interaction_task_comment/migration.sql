-- W3 智能客服交互档案 + W2c 任务留言（2026-10-29 空间项目批次，additive only）
CREATE TABLE "CsInteractionRecord" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "customerName" TEXT,
    "customerMessage" TEXT NOT NULL,
    "routedAgentId" TEXT,
    "routedAgentName" TEXT,
    "routerDecision" TEXT,
    "replyExcerpt" TEXT,
    "satisfactionVerdict" TEXT,
    "escalatedToHuman" BOOLEAN NOT NULL DEFAULT false,
    "escalationCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CsInteractionRecord_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "CsInteractionRecord_workspaceId_projectId_idx" ON "CsInteractionRecord"("workspaceId", "projectId");
CREATE INDEX "CsInteractionRecord_conversationId_idx" ON "CsInteractionRecord"("conversationId");
CREATE INDEX "CsInteractionRecord_workspaceId_createdAt_idx" ON "CsInteractionRecord"("workspaceId", "createdAt");
CREATE INDEX "CsInteractionRecord_routedAgentId_satisfactionVerdict_idx" ON "CsInteractionRecord"("routedAgentId", "satisfactionVerdict");

CREATE TABLE "TaskComment" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "authorName" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'suggestion',
    "content" TEXT NOT NULL,
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "TaskComment_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "TaskComment_workspaceId_projectId_idx" ON "TaskComment"("workspaceId", "projectId");
CREATE INDEX "TaskComment_taskId_createdAt_idx" ON "TaskComment"("taskId", "createdAt");
CREATE INDEX "TaskComment_projectId_readAt_idx" ON "TaskComment"("projectId", "readAt");
