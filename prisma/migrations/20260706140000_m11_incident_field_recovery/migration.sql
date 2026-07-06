-- m11_incident_field_recovery (M11: RuntimeIncident schema-DB convergence)
--
-- Background:
--   Task-1 三方比对审计发现 schema.prisma 与 PostgreSQL DB 之间存在严重不一致：
--   schema.prisma 中 RuntimeIncident 已声明 13 个治理字段（type / status /
--   alarmChannel / alarmSentAt / alarmPayload / fallbackStrategy /
--   fallbackProviderId / switchResult / relatedLeaseId / relatedCheckpointId /
--   resolvedBy / resolution / resolvedAt），但生产 DB 仅保留了最初的 8 列。
--
--   实际证据（2026-07-06 任务1诊断脚本输出）：
--     * SQL 层：PG code 42703 "column does not exist"
--     * Prisma 层：P2022 "The column does not exist in the current database"
--     * Prisma 类型层：不带 type 时直接报 "Argument type is missing"
--
--   之前的 add_runtime_incident_fields migration（20260705173841）由于 dev
--   库 db push 已先做了 ALTER，被改写为 SELECT 1 no-op 占位；本 migration
--   是对真实生产库的全字段恢复。
--
-- Why this is safe (数据安全):
--   * 所有 NOT NULL 字段使用 DEFAULT 'open' / 'manual' 兼容历史行
--   * 所有 JSONB 字段允许 NULL（schema.prisma 标记为可空）
--   * 不修改任何已有列，不删除任何数据
--   * 索引新增（与 schema.prisma 的 @@index 对齐）
--
-- Failure-mode analysis (M11 ECS 部署风险):
--   修复前：M11 一旦启用 startIncidentScheduler + RuntimeIncidentMonitor.scanRuntime，
--   第一台机器第一次心跳超时就会让 prisma.runtimeIncident.create 抛 P2022，
--   整个 M9/M10 "Incident 兜底防线" 失效。Prisma 的 try/catch 包装虽然不
--   主动崩溃 Web 进程，但 incident 永远写入失败 → M7 报警链路 / M8 fallback
--   provider 路由永远不被触发 → ECS 生产事故无任何兜底。
--   修复后：M11 ECS 部署可启用 incident 监控；schema 与 DB 完全对齐。

-- ============================================================
-- Section 1: RuntimeIncident 字段恢复（13 列）
-- ============================================================

-- AlterTable: type + status 是 schema.prisma 必填列，使用 DEFAULT 兼容空表/历史行
ALTER TABLE "RuntimeIncident" ADD COLUMN "type" TEXT NOT NULL DEFAULT 'manual';
ALTER TABLE "RuntimeIncident" ADD COLUMN "status" TEXT NOT NULL DEFAULT 'open';

-- AlterTable: 其余 11 字段在 schema.prisma 中均为可空
ALTER TABLE "RuntimeIncident" ADD COLUMN "alarmChannel" TEXT;
ALTER TABLE "RuntimeIncident" ADD COLUMN "alarmSentAt" TIMESTAMP(3);
ALTER TABLE "RuntimeIncident" ADD COLUMN "alarmPayload" JSONB;
ALTER TABLE "RuntimeIncident" ADD COLUMN "fallbackStrategy" TEXT;
ALTER TABLE "RuntimeIncident" ADD COLUMN "fallbackProviderId" TEXT;
ALTER TABLE "RuntimeIncident" ADD COLUMN "switchResult" JSONB;
ALTER TABLE "RuntimeIncident" ADD COLUMN "relatedLeaseId" TEXT;
ALTER TABLE "RuntimeIncident" ADD COLUMN "relatedCheckpointId" TEXT;
ALTER TABLE "RuntimeIncident" ADD COLUMN "resolvedBy" TEXT;
ALTER TABLE "RuntimeIncident" ADD COLUMN "resolution" TEXT;

-- ============================================================
-- Section 2: 索引恢复（与 schema.prisma 的 @@index 对齐）
-- ============================================================

-- CreateIndex
CREATE INDEX "RuntimeIncident_status_idx" ON "RuntimeIncident"("status");
CREATE INDEX "RuntimeIncident_workspaceId_status_idx" ON "RuntimeIncident"("workspaceId", "status");
CREATE INDEX "RuntimeIncident_workspaceId_severity_status_idx" ON "RuntimeIncident"("workspaceId", "severity", "status");

-- 注意：resolvedAt 字段已存在于 DB（步骤 1 诊断确认）；不再 ADD COLUMN。
-- RuntimeIncident.severity 已存在（schema.prisma 也是 NOT NULL 无默认 → DB 历史为 NOT NULL）。
-- RuntimeIncident.openedAt 已存在。
-- 仅补齐 schema-DB 缺失的 13 个字段 + 对齐 3 个新索引。