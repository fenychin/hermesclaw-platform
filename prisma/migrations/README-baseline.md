# Migration 基线说明（2026-08-16）

## 背景

本项目长期使用 `prisma db push` 演进 schema，导致 `prisma/migrations/` 历史与 `schema.prisma`
脱节（drift）：`migrate dev` 检测到 drift 会要求 reset（丢数据）。

## 基线方案

`20260816000000_growth_pack_baseline/migration.sql` 是当前完整 schema 的快照（145 张表，
由 `prisma migrate diff --from-empty --to-schema ../../prisma/schema.prisma --script` 生成）。

## 恢复到干净迁移链（可选，需 release owner 确认）

```bash
cd apps/web && source .env.local

# 1. 归档旧迁移（保留为审计证据，非删除）
mkdir -p ../../prisma/migrations.bak.20260816
mv ../../prisma/migrations/*/ ../../prisma/migrations.bak.20260816/
# 注意：保留 20260816000000_growth_pack_baseline

# 2. 重建迁移历史表，仅基线
#    （DB 已与 schema 同步，用 migrate resolve 标记基线为已应用，不执行 SQL）
npx prisma migrate resolve --applied 20260816000000_growth_pack_baseline
```

> ⚠️ 上述操作为破坏性（重建迁移历史表）。执行前务必 `pg_dump` 备份，且由 release owner 签字。
> 日常开发仍建议 `db push`（增量、无数据丢失风险）；基线用于满足 CLAUDE.md §10 的迁移审计诉求。
