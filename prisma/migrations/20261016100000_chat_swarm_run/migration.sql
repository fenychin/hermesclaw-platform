-- 聊天蜂群执行（2026-10-16 ruflo 蜂群融合）：workspace 级任务式蜂群（additive 新表）
CREATE TABLE "ChatSwarmRun" (
    "id" TEXT NOT NULL,
    "swarmId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "conversationId" TEXT,
    "topic" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'running',
    "phase" TEXT NOT NULL DEFAULT 'queen',
    "agentIds" TEXT NOT NULL,
    "participantModels" TEXT,
    "queenBrief" TEXT,
    "currentThinking" TEXT,
    "agentOutputs" TEXT,
    "agentScores" TEXT,
    "report" TEXT,
    "votes" TEXT,
    "tokenBudgetUsed" INTEGER NOT NULL DEFAULT 0,
    "startedBy" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "concludedAt" TIMESTAMP(3),
    "endReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ChatSwarmRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ChatSwarmRun_swarmId_key" ON "ChatSwarmRun"("swarmId");
CREATE INDEX "ChatSwarmRun_workspaceId_status_idx" ON "ChatSwarmRun"("workspaceId", "status");
CREATE INDEX "ChatSwarmRun_startedAt_idx" ON "ChatSwarmRun"("startedAt");

-- AddForeignKey
ALTER TABLE "ChatSwarmRun" ADD CONSTRAINT "ChatSwarmRun_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
