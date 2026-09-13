-- per-profile 浏览器容器改造（2026-09-13）：
-- BrowserProfile 增加 cookieMigratedAt：旧 encryptedCookies 已注入
-- per-profile 专属容器（Chromium 原生持久化）的时间；null = 尚未迁移。
-- additive only：encryptedCookies 字段保留（停写不停读，作一次性迁移源）。
ALTER TABLE "BrowserProfile" ADD COLUMN "cookieMigratedAt" TIMESTAMP(3);
