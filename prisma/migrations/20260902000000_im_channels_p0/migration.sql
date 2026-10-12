-- IM 通道接入（P0）：飞书/企微/Telegram/WhatsApp/Discord 入站打通
-- 新增 4 张表（纯增量，无破坏性变更）：
--   ImChannelAccount  渠道账号与加密凭据
--   ImUserBinding     IM 用户 ↔ 平台用户绑定（绑定码流程）
--   ImChatMapping     IM 会话 ↔ 平台对话/项目映射
--   ImInboundMessage  入站消息队列（channel+messageId 幂等）
-- 说明：本迁移因仓库存在既有迁移历史漂移，采用 migrate diff 离线生成 +
-- db execute 应用 + migrate resolve 归档的方式落地（与 mcp_health_check 先例一致）。

-- CreateTable
CREATE TABLE "ImChannelAccount" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "displayName" TEXT,
    "ingressMode" TEXT NOT NULL DEFAULT 'webhook',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "encryptedCredentials" TEXT NOT NULL,
    "credentialHint" TEXT,
    "lastEventAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ImChannelAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImUserBinding" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "channel" TEXT,
    "platformUserId" TEXT,
    "platformName" TEXT,
    "userId" TEXT NOT NULL,
    "workspaceRole" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "bindCode" TEXT,
    "bindCodeExpireAt" TIMESTAMP(3),
    "boundAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ImUserBinding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImChatMapping" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "bindingId" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "chatId" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "projectId" TEXT,
    "lastActiveAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ImChatMapping_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ImInboundMessage" (
    "id" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "chatId" TEXT NOT NULL,
    "senderId" TEXT NOT NULL,
    "msgType" TEXT NOT NULL DEFAULT 'text',
    "text" TEXT,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "lastError" TEXT,
    "traceId" TEXT,
    "accountId" TEXT,
    "processedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ImInboundMessage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ImChannelAccount_channel_enabled_idx" ON "ImChannelAccount"("channel", "enabled");

-- CreateIndex
CREATE UNIQUE INDEX "ImChannelAccount_workspaceId_channel_key" ON "ImChannelAccount"("workspaceId", "channel");

-- CreateIndex
CREATE INDEX "ImUserBinding_workspaceId_userId_idx" ON "ImUserBinding"("workspaceId", "userId");

-- CreateIndex
CREATE INDEX "ImUserBinding_userId_idx" ON "ImUserBinding"("userId");

-- CreateIndex
CREATE INDEX "ImUserBinding_workspaceId_status_idx" ON "ImUserBinding"("workspaceId", "status");

-- CreateIndex
CREATE INDEX "ImUserBinding_bindCode_status_idx" ON "ImUserBinding"("bindCode", "status");

-- CreateIndex
CREATE UNIQUE INDEX "ImUserBinding_channel_platformUserId_key" ON "ImUserBinding"("channel", "platformUserId");

-- CreateIndex
CREATE INDEX "ImChatMapping_workspaceId_idx" ON "ImChatMapping"("workspaceId");

-- CreateIndex
CREATE INDEX "ImChatMapping_bindingId_idx" ON "ImChatMapping"("bindingId");

-- CreateIndex
CREATE INDEX "ImChatMapping_conversationId_idx" ON "ImChatMapping"("conversationId");

-- CreateIndex
CREATE UNIQUE INDEX "ImChatMapping_channel_chatId_key" ON "ImChatMapping"("channel", "chatId");

-- CreateIndex
CREATE INDEX "ImInboundMessage_status_createdAt_idx" ON "ImInboundMessage"("status", "createdAt");

-- CreateIndex
CREATE INDEX "ImInboundMessage_chatId_createdAt_idx" ON "ImInboundMessage"("chatId", "createdAt");

-- CreateIndex
CREATE INDEX "ImInboundMessage_accountId_idx" ON "ImInboundMessage"("accountId");

-- CreateIndex
CREATE UNIQUE INDEX "ImInboundMessage_channel_messageId_key" ON "ImInboundMessage"("channel", "messageId");
