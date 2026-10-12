-- ============================================================
-- N0 ORRIX Capability Registry 回滚脚本
-- 对应 migration：20260813000000_n0_capability_registry
-- 用途：撤销 N0 新增的 5 张表（纯增量回滚，不触碰任何既有表）
--
-- 执行方式：
--   psql "$DATABASE_URL" -f prisma/rollback-n0-capability-registry.sql
--
-- 执行后必须同步 Prisma 迁移状态，否则 prisma migrate deploy/status 仍认为该
-- migration 已 applied（表已删但账本仍记录 → schema 漂移）。
--
-- 注意：`migrate resolve --rolled-back` 仅适用于「failed」状态的 migration，
-- 对已成功应用的 migration 会报 P3012（本次 G1 演练实测）。
-- 正确做法是删除迁移账本中的记录，再 migrate deploy 重放：
--
--   # 方式 A：psql 直删
--   psql "$DATABASE_URL" -c 'DELETE FROM "_prisma_migrations" WHERE migration_name = '\''20260813000000_n0_capability_registry'\'';'
--
--   # 方式 B：经 Prisma db execute
--   cd apps/web
--   echo 'DELETE FROM "_prisma_migrations" WHERE migration_name = '\''20260813000000_n0_capability_registry'\'';' \
--     | pnpm exec prisma db execute --schema=../../prisma/schema.prisma --stdin
--
--   # 然后重放（仅重放 N0 这一个 migration）
--   pnpm exec prisma migrate deploy --schema=../../prisma/schema.prisma
--
-- 说明：这 5 张表之间无外键依赖，DROP 顺序无硬性约束；
-- 此处按创建顺序逆序 DROP，索引随表自动删除。
-- ============================================================

DROP TABLE IF EXISTS "orrix_capability_audit_events" CASCADE;
DROP TABLE IF EXISTS "orrix_capability_runtime_status" CASCADE;
DROP TABLE IF EXISTS "orrix_capability_policy_bindings" CASCADE;
DROP TABLE IF EXISTS "orrix_capability_implementations" CASCADE;
DROP TABLE IF EXISTS "orrix_capability_contracts" CASCADE;
