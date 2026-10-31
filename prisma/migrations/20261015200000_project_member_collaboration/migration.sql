-- 项目空间多用户协作（2026-10-15）
-- 1) ConversationMessage 发送者归属字段（多用户/多 Agent 群聊渲染）
-- 2) ProjectMember 项目成员表（真人 USER + 智能体 AGENT）
-- 3) ProjectDiscussionSession 讨论会话表（死亡螺旋防护：partial unique index 限定同项目仅一个 running）
-- 注：本迁移由 `prisma migrate diff --from-config-datasource` 生成后人工裁剪，
--     剔除了与本次变更无关的历史漂移噪音（若干 SET DEFAULT 差异），勿用 migrate dev 重建。

-- AlterTable
ALTER TABLE "ConversationMessage" ADD COLUMN     "senderUserId" TEXT,
ADD COLUMN     "senderAgentId" TEXT,
ADD COLUMN     "senderName" TEXT;

-- CreateTable
CREATE TABLE "ProjectMember" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "memberType" TEXT NOT NULL DEFAULT 'USER',
    "userId" TEXT,
    "agentId" TEXT,
    "role" TEXT NOT NULL DEFAULT 'MEMBER',
    "addedBy" TEXT NOT NULL DEFAULT 'system',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProjectMember_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ProjectDiscussionSession" (
    "id" TEXT NOT NULL,
    "sessionId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "topic" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'running',
    "roundCount" INTEGER NOT NULL DEFAULT 0,
    "maxRounds" INTEGER NOT NULL DEFAULT 6,
    "participantAgentIds" TEXT NOT NULL,
    "conversationId" TEXT,
    "tokenBudgetUsed" INTEGER NOT NULL DEFAULT 0,
    "conclusionSummary" TEXT,
    "startedBy" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "concludedAt" TIMESTAMP(3),
    "endReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProjectDiscussionSession_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ProjectMember_workspaceId_idx" ON "ProjectMember"("workspaceId");

-- CreateIndex
CREATE INDEX "ProjectMember_userId_idx" ON "ProjectMember"("userId");

-- CreateIndex
CREATE INDEX "ProjectMember_agentId_idx" ON "ProjectMember"("agentId");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectMember_projectId_userId_key" ON "ProjectMember"("projectId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectMember_projectId_agentId_key" ON "ProjectMember"("projectId", "agentId");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectDiscussionSession_sessionId_key" ON "ProjectDiscussionSession"("sessionId");

-- CreateIndex
CREATE INDEX "ProjectDiscussionSession_projectId_status_idx" ON "ProjectDiscussionSession"("projectId", "status");

-- CreateIndex
CREATE INDEX "ProjectDiscussionSession_workspaceId_idx" ON "ProjectDiscussionSession"("workspaceId");

-- CreateIndex
CREATE INDEX "ProjectDiscussionSession_startedAt_idx" ON "ProjectDiscussionSession"("startedAt");

-- 防死亡螺旋闸 #4：同一项目同时仅允许一个 running 讨论会话（数据库级互斥）
-- Prisma schema 无法表达 partial unique index，与 ProjectSkillBinding 同范式由 migration 创建
CREATE UNIQUE INDEX "ProjectDiscussionSession_project_running_key"
  ON "ProjectDiscussionSession"("projectId")
  WHERE "status" = 'running';

-- AddForeignKey
ALTER TABLE "ProjectMember" ADD CONSTRAINT "ProjectMember_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectMember" ADD CONSTRAINT "ProjectMember_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectMember" ADD CONSTRAINT "ProjectMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectMember" ADD CONSTRAINT "ProjectMember_agentId_fkey" FOREIGN KEY ("agentId") REFERENCES "Agent"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectDiscussionSession" ADD CONSTRAINT "ProjectDiscussionSession_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectDiscussionSession" ADD CONSTRAINT "ProjectDiscussionSession_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
