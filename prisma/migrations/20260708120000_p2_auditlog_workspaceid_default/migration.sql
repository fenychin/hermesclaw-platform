-- P2-5: 移除 AuditLog.workspaceId 的 @default("default")
-- 防御跨租户写入：未显式传入 workspaceId 时 DB 层直接拒绝
-- AGENTS.md §6.1 RBAC 与租户边界
ALTER TABLE "AuditLog" ALTER COLUMN "workspaceId" DROP DEFAULT;
