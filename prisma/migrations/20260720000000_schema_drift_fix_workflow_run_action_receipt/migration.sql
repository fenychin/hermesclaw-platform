-- ============================================================
-- Migration: schema_drift_fix_workflow_run_action_receipt
--
-- 修复 schema.prisma 与数据库之间的 schema 漂移：
--   - WorkflowRun.stepLogs（schema 已声明，DB 缺失）
--   - ActionReceipt.traceId（schema 已声明，DB 缺失）
--   - ActionReceipt.receiptHash（schema 已声明，DB 缺失）
--   - ActionReceipt.errorCode（schema 已声明，DB 缺失）
--   - ActionReceipt.durationMs（schema 已声明，DB 缺失）
--   - ActionReceipt.compensationStrategy（schema 已声明，DB 缺失）
--   - ActionReceipt.version（schema 已声明，DB 缺失）
--
-- 这些字段在 schema.prisma 中已声明，但没有任何迁移实际添加到数据库，
-- 导致 p1-governance-fixes.test.ts 等测试因 ColumnNotFound 失败。
-- 使用 IF NOT EXISTS 使迁移幂等，可在已有数据库上安全重跑。
-- ============================================================

-- ─── WorkflowRun.stepLogs ──────────────────────────────────
-- DAG 引擎步骤审计日志数组（StepLogEntry[]），默认空数组
ALTER TABLE "WorkflowRun" ADD COLUMN IF NOT EXISTS "stepLogs" JSONB NOT NULL DEFAULT '[]'::jsonb;

-- ─── ActionReceipt 治理字段补齐 ──────────────────────────────
-- M11.1 发现#3：端到端 traceId（与 ConnectorLease.traceId / AuditLog.traceId 对齐）
ALTER TABLE "ActionReceipt" ADD COLUMN IF NOT EXISTS "traceId" TEXT;

-- SHA-256 证据哈希，用于不可篡改验证
ALTER TABLE "ActionReceipt" ADD COLUMN IF NOT EXISTS "receiptHash" TEXT;

-- 错误代码（机器可读）
ALTER TABLE "ActionReceipt" ADD COLUMN IF NOT EXISTS "errorCode" TEXT;

-- 执行耗时（毫秒）
ALTER TABLE "ActionReceipt" ADD COLUMN IF NOT EXISTS "durationMs" INTEGER;

-- 补偿策略
ALTER TABLE "ActionReceipt" ADD COLUMN IF NOT EXISTS "compensationStrategy" TEXT;

-- 版本号
ALTER TABLE "ActionReceipt" ADD COLUMN IF NOT EXISTS "version" TEXT NOT NULL DEFAULT '1.0.0';

-- ─── 索引（幂等创建） ───────────────────────────────────────
CREATE INDEX IF NOT EXISTS "ActionReceipt_traceId_idx" ON "ActionReceipt"("traceId");
CREATE INDEX IF NOT EXISTS "ActionReceipt_idempotencyKey_idx" ON "ActionReceipt"("idempotencyKey");
