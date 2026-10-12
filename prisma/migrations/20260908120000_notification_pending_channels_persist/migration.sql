-- 通知渠道 pending 授权会话持久化（蓝绿/多实例下跨实例恢复）
-- 修复：扫码授权 pending 会话仅存进程内存，蓝绿双实例下回调/轮询落到另一实例时
-- state 反查失败（"授权回调已失效"）。pending 独立成列，避免与 connected 态
-- （notificationChannels）互相覆盖。
ALTER TABLE "WorkspaceSettings" ADD COLUMN "notificationPendingChannels" TEXT;
