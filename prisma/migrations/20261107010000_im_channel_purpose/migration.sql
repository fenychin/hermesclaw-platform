-- 2026-11-07 飞书入口隔离（Workspace ADMIN 指令）
--
-- 目标：把「用户个人入口」与「项目智能客服入口」在数据层彻底分开。
-- 1) ImChannelAccount 增加 purpose：personal（个人入口）/ project_cs（项目客服入口）
-- 2) 唯一键由 (workspaceId, channel) 改为 (workspaceId, channel, purpose)：
--    同一工作区同一渠道可各有一个个人账号与一个客服账号（必须各自使用独立平台应用）
-- 3) 存量数据一律迁为 personal，并清空 projectId —— 个人入口不得再自动进入任何项目沙盒
--    （安全优先：成员 DM 自动进项目的旧行为在此迁移后永久关闭）
-- 4) 项目客服入口需新建 project_cs 账号（独立 App ID）并显式绑定 projectId 后才会生效
--
-- 幂等：全部使用 IF NOT EXISTS / IF EXISTS，可重复执行。

ALTER TABLE "ImChannelAccount"
  ADD COLUMN IF NOT EXISTS "purpose" TEXT NOT NULL DEFAULT 'personal';

-- 存量账号 → 个人入口，解除项目绑定（含企微等其它渠道，统一口径）
UPDATE "ImChannelAccount"
   SET "purpose" = 'personal',
       "projectId" = NULL,
       "updatedAt" = NOW()
 WHERE "purpose" = 'personal';

DROP INDEX IF EXISTS "ImChannelAccount_workspaceId_channel_key";

CREATE UNIQUE INDEX IF NOT EXISTS "ImChannelAccount_workspaceId_channel_purpose_key"
  ON "ImChannelAccount" ("workspaceId", "channel", "purpose");

-- 5) 清除「成员 DM 自动进项目」遗留的项目上下文：
--    仅针对 conversation.userId 非空的成员会话（外部客服会话 userId 为空，保留其项目归属）。
--    路由层会把这类映射重建为个人助手会话（getOrCreatePersonalChatMapping 自带修复）。
UPDATE "ImChatMapping" m
   SET "projectId" = NULL,
       "updatedAt" = NOW()
  FROM "Conversation" c
 WHERE c.id = m."conversationId"
   AND m."projectId" IS NOT NULL
   AND c."userId" IS NOT NULL;
