-- Migration: AuditLog targetId 索引 + IndustryPackInstallation 关联能力索引
-- Issue: MVP 发布前数据链路审查发现
--   1. AuditLog.targetId 无独立索引，按 targetId 查询（如 /api/audit?targetId=xxx）走全表扫描
--   2. AuditLog.targetType 无独立索引，组合查询效率低
-- 解决：添加复合索引 (targetType, targetId, createdAt)，覆盖 AGENTS.md §6 AuditLog 按目标类型+ID+时间窗口的常见查询

-- AuditLog 按目标查询索引（AGENTS.md §6.4：按 targetId 查询审计轨迹是治理基础能力）
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AuditLog_targetType_targetId_idx"
  ON "AuditLog" ("targetType", "targetId", "createdAt" DESC);

-- AuditLog 按 traceId + workspaceId 复合索引（已有 workspaceId+traceId，补充 traceId 单独索引用于跨租户追踪）
CREATE INDEX CONCURRENTLY IF NOT EXISTS "AuditLog_traceId_idx"
  ON "AuditLog" ("traceId");
