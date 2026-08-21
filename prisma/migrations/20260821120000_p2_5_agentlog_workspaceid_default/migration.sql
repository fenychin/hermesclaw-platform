-- P2-5 同源修复: 移除 AgentLog.workspaceId 的 @default("default")
-- 防御跨租户写入：未显式传入 workspaceId 时 DB 层直接拒绝（与 20260708120000 AuditLog 修复同源）
-- AGENTS.md §6.1 RBAC 与租户边界
ALTER TABLE "AgentLog" ALTER COLUMN "workspaceId" DROP DEFAULT;
