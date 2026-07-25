-- ============================================================
-- Migration: b5_b16_b17_governance_fields
-- 合并三项 P2 修复（审查报告 §六 P2-B5 / B16 / B17）：
--   B5:  AgentLog 加 traceId 顶层字段（+ 索引）
--        —— §3.5 四层日志链 AuditLog → ActionReceipt → ExecutionSummary → AgentLog
--           通过 workflowRunId + traceId 双顶层字段关联
--   B16: Agent 加 9 个 v3.5 治理派生字段
--        —— 此前由前端 types/agent.ts 声明但无 Prisma 列，
--           agent-serializer 序列化时被静默剥离
--   B17: SkillBinding 加 version / orderId / automationLevel
--        —— AGENTS.md §4.2 SkillBinding 是可进化对象，
--           绑定级需记录版本与自动化等级
--
-- 幂等修复（2026-07-20）：使用 IF NOT EXISTS 避免在已应用过该迁移
-- 部分字段的环境下重复执行报错（42701 duplicate column）。
-- ============================================================

-- ─── B5: AgentLog 加 traceId ──────────────────────────────
ALTER TABLE "AgentLog" ADD COLUMN IF NOT EXISTS "traceId" TEXT;
CREATE INDEX IF NOT EXISTS "AgentLog_traceId_idx" ON "AgentLog"("traceId");

-- ─── B16: Agent 加 9 个 v3.5 治理派生字段 ─────────────────
ALTER TABLE "Agent" ADD COLUMN IF NOT EXISTS "harnessStatus"         TEXT;
ALTER TABLE "Agent" ADD COLUMN IF NOT EXISTS "riskLevel"             TEXT;
ALTER TABLE "Agent" ADD COLUMN IF NOT EXISTS "activeCanaryId"        TEXT;
ALTER TABLE "Agent" ADD COLUMN IF NOT EXISTS "latestProposalId"      TEXT;
ALTER TABLE "Agent" ADD COLUMN IF NOT EXISTS "latestProposalStatus"  TEXT;
ALTER TABLE "Agent" ADD COLUMN IF NOT EXISTS "policySnapshotVersion" TEXT;
ALTER TABLE "Agent" ADD COLUMN IF NOT EXISTS "auditTraceId"          TEXT;
ALTER TABLE "Agent" ADD COLUMN IF NOT EXISTS "leaseStatus"           TEXT;
ALTER TABLE "Agent" ADD COLUMN IF NOT EXISTS "runtimeHealth"         TEXT;

-- ─── B17: SkillBinding 加 version / orderId / automationLevel ──
ALTER TABLE "SkillBinding" ADD COLUMN IF NOT EXISTS "version"         TEXT    NOT NULL DEFAULT '1.0.0';
ALTER TABLE "SkillBinding" ADD COLUMN IF NOT EXISTS "orderId"         INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "SkillBinding" ADD COLUMN IF NOT EXISTS "automationLevel" TEXT    NOT NULL DEFAULT 'L2';
CREATE INDEX IF NOT EXISTS "SkillBinding_orderId_idx" ON "SkillBinding"("orderId");
