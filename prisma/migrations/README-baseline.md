# Migration 基线说明（2026-08-16）

## 背景

项目长期使用 `prisma db push` 演进 schema，导致 `prisma/migrations/` 历史与 `schema.prisma`
脱节（drift）。早期基线 `20260816000000_growth_pack_baseline/migration.sql` 采用
`prisma migrate diff --from-empty --to-schema` 生成**全量快照**，覆盖了此前所有迁移已创建的对象，
在全新环境重放时抛 `42710: type "WorkspaceKind" already exists`，造成 migration 历史损坏。

## 根治方案（2026-08-21）

已用**增量迁移**替换全量快照：

- `20260816000000_growth_pack_baseline/migration.sql` 现仅包含相对该迁移之前全部历史迁移的增量：
  - 21 张 growth 相关表（`icp_profiles`、`compliance_profiles`、`sequence_templates`、`prospects`、
    `prospect_assessments`、`outreach_drafts`、`persona_profiles`、`voice_profiles`、`brand_kits`、
    `render_profiles`、`hot_reference_videos`、`reference_analyses`、`product_snapshots`、
    `generated_images`、`video_scripts`、`shot_candidates`、`shot_selections`、`voice_tracks`、
    `master_videos`、`cover_images`、`performance_snapshots`）；
  - 若干既有表列的 `SET DEFAULT`（与历史迁移的默认值对齐）；
  - 1 个索引重命名 `AuditLog_targetType_targetId_idx → AuditLog_targetType_targetId_createdAt_idx`。
- 已删除空的残留迁移目录 `20260820000000_add_video_archive_status`（无 SQL，其意图字段
  `videoArchiveStatus` 已由 `hot_reference_videos` 表定义覆盖）。

生成方式（可复现）：

```bash
cd apps/web
export SHADOW_DATABASE_URL=postgresql://postgres:postgres@localhost:5432/<scratch>
pnpm exec prisma migrate diff \
  --from-migrations ../../prisma/migrations_regen \
  --to-schema ../../prisma/schema.prisma \
  --script
```

其中 `migrations_regen` 为「排除 baseline 之外的全部历史迁移」目录副本。

## 校验

- 已在全新数据库上完整重放全部 53+1 条迁移链（`prisma migrate deploy`），一次性成功、无冲突；
- `prisma migrate status` 显示 `Database schema is up to date!`；
- 21 张 growth 表全部存在，无 schema drift。

## 注意（生产环境）

生产 `_prisma_migrations` 中该迁移的 checksum 已随文件内容变化。若在生产库重跑
`prisma migrate deploy`，需先将该条记录的 `checksum` 更新为新值
`2698317f6cc4da047f8008b89f7d00a4e8eb0dd67d15604bfcf9f9295ba75633`，否则会触发
P3005 checksum 不一致；同时确认 21 张 growth 表已在生产库存在（缺表则先执行新增量 SQL）。