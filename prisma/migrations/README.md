# ORRIX OS 迁移基线（B4）

## 基线

- 目录：`0001_orrix_os_init/migration.sql`
- 生成方式（可复现）：

```bash
cd apps/web
pnpm exec prisma migrate diff \
  --from-empty \
  --to-schema ../../prisma/schema.prisma \
  --script \
  -o ../../prisma/migrations/0001_orrix_os_init/migration.sql
```

- 覆盖底座 `prisma/schema.prisma` 全部 **148 model**（142 + SPEC §4.3 六个可靠性模型：
  `PackSigningKey` / `PackDataRecord` / `ModelProviderConfig` / `OperationOutbox` /
  `IdempotencyKey` / `DeadLetterJob`）及全部枚举、索引、外键。
- **不继承** HermesClaw 的 102 条行业迁移历史；行业表由行业包独立 schema
  （`industry-packs/<id>/schemas/migrations/*.sql`）在安装期建表。

## 校验记录（2026-10-21）

- 全新数据库 `prisma migrate deploy`：成功；`prisma migrate status` = `Database schema is up to date!`
- 建表：148 张业务表（+ `_prisma_migrations`）
- JSONB 默认值抽样校验：`CronContinuitySnapshot.contextPayload` = `'{}'::jsonb`、
  `HarnessProposal.evidence` = `'[]'::jsonb`
- 说明：`prisma migrate diff` 在 Prisma 7 对 JSONB 默认值存在 23 行“补 DEFAULT”的已知比较偏差
  （数据库实际已有默认值），不作为 drift 判据；以全新库重放 + `migrate status` 为准。

## 约定

- 基线之后新增迁移使用递增目录名：`0002_xxx`、`0003_xxx`……
- 行业包 schema 变更不进底座迁移；由包版本 + `migrationRules` 管理。
