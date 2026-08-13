# N0 Migration + 回滚演练报告（G1 门禁）

- **Story**：ORX-N0
- **门禁**：G1（真实数据库 migration deploy + 回滚演练，契约文档 §12 第 8 条）
- **执行日期**：2026-08-13
- **结果**：**PASS**（migration 纯增量、可回滚、可重复应用）
- **数据库**：embedded-postgres（项目本地开发实例，非 Docker，见 docs/mvp-v3.00.18.09-freeze-review-report.md §4.2）

---

## 1. 环境与方法

| 项 | 值 |
|---|---|
| 数据库 | embedded-postgres 18.4.0-beta.17（darwin-x64） |
| 启动方式 | `cd apps/web && pnpm start-db`（`apps/web/scripts/start-db.ts`） |
| 数据目录 | `~/.local/share/pgdata-v3` |
| 端口 | 5432 |
| 测试库 | 全新空库 `hermesclaw_n0_g1`（隔离于既有 `hermesclaw_dev`，演练后已删除） |

> 说明：既有 `hermesclaw_dev` 是历史 `db push` 建库（非 migration 管理），`migrate deploy` 对其报 P3005「schema 非空」。故用全新空库从零应用全部 migration，以隔离验证 N0 增量 migration。

---

## 2. 演练步骤与原始输出

### 步骤 1：migrate deploy（应用全部 migration）

```bash
DATABASE_URL="postgresql://feng@localhost:5432/hermesclaw_n0_g1" \
  pnpm exec prisma migrate deploy --schema=../../prisma/schema.prisma
```

输出（节选）：`49 migrations found ... All migrations have been successfully applied.`

（49 = 48 既有 + 1 新增 `20260813000000_n0_capability_registry`）

### 步骤 2：验证新表存在 + 旧表完好

```
=== 新增 5 表 ===
  ✅ orrix_capability_audit_events
  ✅ orrix_capability_contracts
  ✅ orrix_capability_implementations
  ✅ orrix_capability_policy_bindings
  ✅ orrix_capability_runtime_status
  数量: 5
=== 旧表完好性（抽样）===
  ✅ CapabilityUsageLog
  ✅ CapabilityVersion
  ✅ Workspace
=== 公共 schema 总表数 === 118
```

### 步骤 3：执行回滚脚本（`prisma/rollback-n0-capability-registry.sql`）

```
✅ 回滚脚本已执行，DROP 语句数: 5
=== 新表残留数: 0 ===
=== 旧表完好（抽样）===
  ✅ CapabilityUsageLog
  ✅ CapabilityVersion
  ✅ Workspace
```

### 步骤 4：迁移状态同步（发现文档 bug）

```bash
pnpm exec prisma migrate resolve --rolled-back 20260813000000_n0_capability_registry
```

输出：`Error: P3012 Migration ... cannot be rolled back because it is not in a failed state.`

**发现**：`migrate resolve --rolled-back` 仅适用于「failed」状态的 migration，对已成功应用的 migration 报 P3012。回滚脚本原注释中的该命令有误，已修正为「删除 `_prisma_migrations` 账本记录」的正确做法。

### 步骤 5：可重复应用（删除账本记录 → 重放）

```sql
DELETE FROM "_prisma_migrations" WHERE migration_name = '20260813000000_n0_capability_registry';
```

随后再次 `migrate deploy`：

```
The following migration(s) have been applied:
migrations/
  └─ 20260813000000_n0_capability_registry/
    └─ migration.sql
All migrations have been successfully applied.
```

重放后验证：5 张 `orrix_capability_*` 表全部恢复，数量 5。

---

## 3. 结论

1. ✅ **migration 纯增量**：N0 migration 在真实 PostgreSQL 上应用成功，49 个 migration 全链路无冲突；旧表（CapabilityVersion / CapabilityUsageLog / Workspace）结构完好。
2. ✅ **可回滚**：回滚脚本 5 个 `DROP TABLE IF EXISTS` 生效，新表清零，旧表完好。
3. ✅ **可重复应用**：删除迁移账本记录后 `migrate deploy` 重放成功，5 表恢复。
4. 🔧 **回滚脚本已修正**：`migrate resolve --rolled-back`（仅 failed 态）→ 改为删除 `_prisma_migrations` 记录的文档说明。

**G1 门禁关闭**。EX-N0-2（DB migration 环境豁免）可标记 CLOSED。

---

## 4. 遗留

- 既有 `hermesclaw_dev` 库的 migration 基线问题（P3005）：由历史 `db push` 建库导致，与 N0 无关；如需在该库上启用 migration 管理，须执行 `prisma migrate resolve --applied` 基线化（N1 前建议，但非 N0 阻塞）。
- embedded-postgres 实例保留运行（端口 5432），供 N1 开发使用。
