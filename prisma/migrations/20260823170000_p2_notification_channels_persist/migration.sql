-- P2: 自动化通知渠道绑定持久化（邮箱/Webhook/飞书/企业微信 connected 态）
-- WorkspaceSettings 增加通知渠道绑定 JSON 列，重启服务后无需重连
ALTER TABLE "WorkspaceSettings" ADD COLUMN "notificationChannels" TEXT;
