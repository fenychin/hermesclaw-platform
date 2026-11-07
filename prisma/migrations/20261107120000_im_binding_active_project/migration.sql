-- 2026-11-07 项目沙盒开关（Workspace ADMIN 指令）
-- 每用户每 IM 渠道一个「当前打开的项目」；单字段保证同一时刻只能开一个项目，默认 NULL（关闭）。
ALTER TABLE "ImUserBinding"
  ADD COLUMN IF NOT EXISTS "activeProjectId" TEXT;
