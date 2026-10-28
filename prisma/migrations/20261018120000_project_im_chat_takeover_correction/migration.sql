-- 2026-10-18 【AI 智能客服】项目空间全链路（第一批 M1+M3 + 第二批 M4+M5 schema 预置）
-- 说明：本文件仅包含本次功能变更的增量。
-- schema.prisma 与 migration 链之间既有的历史 drift（compass_proposals、growth 表外键等）
-- 属于先前遗留问题，不混入本迁移，另行处理。

-- AlterTable: Conversation —— 项目空间 IM 群聊 Agent 应答模式 + 真人客服接管状态机
ALTER TABLE "Conversation" ADD COLUMN     "agentAutoReply" TEXT NOT NULL DEFAULT 'mention',
ADD COLUMN     "humanTakeoverMode" TEXT NOT NULL DEFAULT 'none',
ADD COLUMN     "takeoverAt" TIMESTAMP(3),
ADD COLUMN     "takeoverByUserId" TEXT,
ADD COLUMN     "takeoverPendingReason" TEXT;

-- AlterTable: ImChannelAccount —— 渠道账号绑定项目空间（客户消息免 /bind 直路由）与接待 Agent
ALTER TABLE "ImChannelAccount" ADD COLUMN     "agentId" TEXT,
ADD COLUMN     "projectId" TEXT;

-- CreateTable: AI 纠正对 —— AI 草稿 vs 真人客服回复的成对记录（学习进化原始语料）
CREATE TABLE "AiCorrectionPair" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "channel" TEXT NOT NULL DEFAULT 'web',
    "customerQuestion" TEXT NOT NULL,
    "aiDraft" TEXT,
    "humanReply" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "distilledSkillDraftId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AiCorrectionPair_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AiCorrectionPair_workspaceId_idx" ON "AiCorrectionPair"("workspaceId");

-- CreateIndex
CREATE INDEX "AiCorrectionPair_projectId_status_idx" ON "AiCorrectionPair"("projectId", "status");

-- CreateIndex
CREATE INDEX "AiCorrectionPair_conversationId_idx" ON "AiCorrectionPair"("conversationId");

-- CreateIndex
CREATE INDEX "AiCorrectionPair_createdAt_idx" ON "AiCorrectionPair"("createdAt");

-- CreateIndex: 项目维度接管会话巡检
CREATE INDEX "Conversation_projectId_humanTakeoverMode_idx" ON "Conversation"("projectId", "humanTakeoverMode");

-- CreateIndex: 渠道绑定反查
CREATE INDEX "ImChannelAccount_projectId_idx" ON "ImChannelAccount"("projectId");

-- CreateIndex
CREATE INDEX "ImChannelAccount_agentId_idx" ON "ImChannelAccount"("agentId");
