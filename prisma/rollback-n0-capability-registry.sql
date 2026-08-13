-- ============================================================
-- N0 ORRIX Capability Registry 回滚脚本
-- 对应 migration：20260813000000_n0_capability_registry
-- 用途：撤销 N0 新增的 5 张表（纯增量回滚，不触碰任何既有表）
--
-- 执行方式：
--   psql "$DATABASE_URL" -f prisma/rollback-n0-capability-registry.sql
--
-- 执行后必须同步 Prisma 迁移状态（否则 prisma migrate status 会认为该
-- migration 仍为 applied）：
--   cd apps/web
--   pnpm exec prisma migrate resolve --rolled-back 20260813000000_n0_capability_registry --schema=../../prisma/schema.prisma
--
-- 说明：这 5 张表之间无外键依赖，DROP 顺序无硬性约束；
-- 此处按创建顺序逆序 DROP，索引随表自动删除。
-- ============================================================

DROP TABLE IF EXISTS "orrix_capability_audit_events" CASCADE;
DROP TABLE IF EXISTS "orrix_capability_runtime_status" CASCADE;
DROP TABLE IF EXISTS "orrix_capability_policy_bindings" CASCADE;
DROP TABLE IF EXISTS "orrix_capability_implementations" CASCADE;
DROP TABLE IF EXISTS "orrix_capability_contracts" CASCADE;
