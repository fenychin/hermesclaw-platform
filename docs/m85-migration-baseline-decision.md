# M8.5 Migration Baseline 决策与方案 B 实施文档

> 决策时间：2026-07-05
> 背景：M8 阶段验收时发现 Prisma migration 历史遗留问题（DATETIME 方言 + FK 顺序）
> 目的：封存历史债务，建立生产部署可重放的基线

---

## 1. 背景与决策

### 1.1 历史债务的发现

M1-M8 期间，PostgreSQL schema 演进是通过 `prisma db push` 累积达成的（而非 `prisma migrate dev` 生成 migration 文件）。导致 `prisma/migrations/` 目录下的 12 个历史 migration 文件与**当前真实数据库结构脱节**：

| 问题维度 | 实际情况 | 影响 |
|----------|----------|------|
| **方言冲突** | 12 个 migration 文件用 MySQL 语法（`DATETIME`、`DEFAULT CURRENT_TIMESTAMP` 无精度），但生产环境是 PostgreSQL | 在全新 PG 数据库上 `prisma migrate deploy` 直接失败（错误码 42704） |
| **FK 创建顺序** | `WorkspaceMember` 等表在 `User` 表之前创建并 FK 引用 | MySQL 在事务结束后才检查 FK，但 PG 是立即检查 → 全新部署继续失败（错误码 42P01） |
| **追溯性** | 通过 Git 提交历史能知道"何时修改了 schema"，但无法通过 migration 文件回放 | 任何想从零复现历史 schema 的尝试都必须依赖 `db push` |

### 1.2 决策

经讨论确定采用**方案 B**：
- 保留 12 个旧 migration 文件作为**审计记录**（不删除）
- 新增 `20260705120000_m85_baseline_fix` 作为新环境的**唯一起点**
- 所有"git history + 12 个旧 SQL 文件 + baseline" 共同构成 schema 演进的审计链

### 1.3 已修复

- ✅ **DATETIME 修复**：通过 `scripts/fix-migration-datetime.mjs` 批量将 210 处 `DATETIME` 改为 `TIMESTAMP(3)`（7 个文件覆盖）
- ✅ **Baseline 生成**：通过 `prisma migrate diff --from-empty --to-schema schema.prisma --script` 生成完整 baseline SQL（2602 行）

---

## 2. 当前目录结构

```
prisma/
├── schema.prisma                   # 当前真实 schema（Source of Truth）
├── migrations/
│   ├── migration_lock.toml         # PostgreSQL provider
│   ├── 20260613115916_init/        # ⚠️ MySQL 方言，PG 上不可重放
│   ├── 20260613115928_add_previous_snapshot/
│   ├── 20260613162701_add_workflow_engine/
│   ├── 20260613163618_add_memory_workspace_status_index/
│   ├── 20260617120000_add_harness_canary_fields/
│   ├── 20260618120000_fix_workspace_member_pk/
│   ├── 20260618130000_fix_report_title_createdby/
│   ├── 20260618140000_add_workflow_run_envelope_snapshot/
│   ├── 20260621080745_add_account_center_models/
│   ├── 20260630173000_add_artifact_model/
│   ├── 20260701074058_add_agent_evolution_tables/
│   ├── 20260705_add_session_triad/
│   └── 20260705120000_m85_baseline_fix/   # ✅ PG 兼容，唯一可在全新库重放
└── ...
```

---

## 3. 12 个旧 migration 文件的角色

**仅作为审计记录存在**，不是部署步骤。

### 3.1 它们记录了什么

每个旧文件记录的是"理论上的 schema 变更路径"——来源是开发期间的 schema 调整提议。但实际生产/测试 schema 的演进是通过 `db push` 累积的，与这些文件的 SQL 不完全一致。

### 3.2 审计追溯的真正来源

- **Git 提交历史**（`git log -- schema.prisma`）—— schema 变更的时间、作者、改动内容
- **12 个旧 migration 文件**—— 理论变更路径的参考
- **`m85_baseline_fix`** —— 当前真实 schema 的快照

### 3.3 后续修复机制

新环境（包括生产）的部署**不允许**只跑这些旧 migration。它们必须：
1. 通过 `prisma migrate resolve --applied` 标记（不实际执行 SQL）
2. 然后 `prisma migrate deploy` 应用 `m85_baseline_fix`

12 个旧 migration 在全新部署中等价于"已被应用过的历史状态"，不被重新执行。

---

## 4. `m85_baseline_fix` 的部署能力

### 4.1 在全新空 DB 上

| 数据库 | 步骤 | 结果 |
|--------|------|------|
| `hermesclaw_m85_idempotent_v2`（全新） | 仅 `m85_baseline_fix` 在 migrations 目录 + `migrate deploy` | ✅ `All migrations have been successfully applied` |

### 4.2 二次 deploy 验证（幂等性）

| 数据库 | 步骤 | 结果 |
|--------|------|------|
| `hermesclaw_m85_idempotent_v2`（baseline 已部署） | 再次 `migrate deploy` | ✅ `1 migration found / No pending migrations to apply.` —— 无操作跳过，未触发重复建表 |

### 4.3 为什么 m85_baseline_fix 单独可重放，而 init 等 12 个旧文件不行

- baseline 是用 `prisma migrate diff --from-empty --to-schema schema.prisma` 生成的，使用 Prisma 标准 SQL 语法（PG 兼容）
- 12 个旧文件是开发初期手写/生成的，依赖 MySQL 方言（DATETIME、隐式 FK 时序）

---

## 5. 生产环境启用前的强制检查项 ⚠️

### 5.1 当前状态：生产库未启用

证据：

| 文件 / 来源 | 证据 |
|------|------|
| `docs/pre-deploy-checklist.md` 第 51-52 行 | `[ ] Vercel 环境变量已填写` `[ ] Vercel Postgres 已创建`——**未勾选**待办 |
| `docs/pre-deploy-checklist.md` 第 38 行 | "DATABASE_URL 指向开发数据库（SQLite），**生产部署需切换 PostgreSQL**" |
| `apps/web/.env.example` 注释 | "configure via Vercel / your secret store in **production**" |
| `apps/web/.env.local` | 全部为本地/测试数据库，无生产 URL |
| `.github/workflows/ci.yml` | 只跑 `pnpm test`，无 `deploy` job |
| `scripts/` | 无 `deploy*` 或 `migrate-prod*` 脚本 |

### 5.2 生产启用前必须的检查（不会绕过）

1. **创建生产数据库**（Vercel Postgres / Neon / 自托管 PostgreSQL）
2. **拉取生产库真实结构**：`DATABASE_URL=<prod_url> npx prisma db pull`
3. **Diff 验证**：用 `prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma` 与 baseline 比较
4. **逐字段核对**：人工 review diff，确认生产库 schema 与 baseline 一致
5. **如有差异**：必须在本决策文档基础上补充 baseline fix patch，**绝对不允许**直接对生产库 `db push` 或手改

### 5.3 生产部署的标准流程（启用后）

```bash
# 假设已有生产 DATABASE_URL

# 步骤 1: 标记 12 个历史 migration 为已应用（不实际执行 SQL）
for m in 20260613115916_init 20260613115928_add_previous_snapshot \
         20260613162701_add_workflow_engine 20260613163618_add_memory_workspace_status_index \
         20260617120000_add_harness_canary_fields 20260618120000_fix_workspace_member_pk \
         20260618130000_fix_report_title_createdby 20260618140000_add_workflow_run_envelope_snapshot \
         20260621080745_add_account_center_models 20260630173000_add_artifact_model \
         20260701074058_add_agent_evolution_tables 20260705_add_session_triad; do
    npx prisma migrate resolve --applied "$m"
done

# 步骤 2: 应用 baseline（建表+enum）
npx prisma migrate deploy

# 步骤 3: 验证
DATABASE_URL=<prod> npx prisma migrate status
```

---

## 6. 后续所有 schema 变更的规定

### 6.1 禁止使用 `prisma db push`

`db push` 是导致历史债务的根因。**从 M8.5 之后，schema 变更必须通过 `prisma migrate dev` 生成 migration 文件**。

### 6.2 工作流

1. 修改 `prisma/schema.prisma`
2. `npx prisma migrate dev --name <descriptive_name>`
3. Prisma 自动生成 `<timestamp>_<name>/migration.sql`
4. 审查生成的 SQL（特别是 FK 顺序、column default 兼容性）
5. 测试：在本地 `hermesclaw_test` 库跑 `migrate dev`/`migrate reset` 验证
6. 提交 schema.prisma + migration.sql 到 Git
7. 生产部署时 `migrate deploy` 自动应用（按时间戳顺序）

### 6.3 自动化保护

计划在 CI 中加入：
- 禁止 `db push` 命令（通过 grep 检查 PR 或 git hook）
- `prisma migrate dev` 必须生成合法 migration（type check + SQL 语法）
- 每次 PR 跑 `migrate deploy` 在全新测试库，确认可成功应用

---

## 7. 关联说明

### 7.1 与 M8 前置任务的关系

M8 前置任务的 `RuntimeApprovalExecution` 表（见 `prisma/migrations/20260705120000_m85_baseline_fix/migration.sql`）已在 baseline 中包含。M8 阶段的 schema 变更通过 baseline 一次性补齐，不影响 M8 业务逻辑。

### 7.2 与 docs/database-backup.md 的关系

`database-backup.md` 第 5 节描述 "如使用 Vercel Postgres"——这是 plan 文档。在生产启用前需要更新此文档，明确"实际生产环境使用的托管商 + backup 策略"。

### 7.3 涉及的辅助脚本

| 脚本 | 用途 |
|------|------|
| `scripts/fix-migration-datetime.mjs` | 已完成：批量修复 210 处 DATETIME |
| `scripts/mark-migrations-applied.mjs` | 生产部署：标记 12 个旧 migration 为 applied |

---

## 8. 验证清单

| 验证项 | 命令 | 期望结果 | 实际结果 |
|--------|------|----------|----------|
| Baseline 在全新空 DB 上部署 | `prisma migrate deploy` | `All migrations have been successfully applied` | ✅ 已验证 (`hermesclaw_m85_idempotent_v2`) |
| 二次 deploy 幂等性 | `prisma migrate deploy` (再跑一次) | `No pending migrations to apply.` | ✅ 已验证 |
| 12 个旧文件未删除 | `ls prisma/migrations/` | 13 个 migration 目录存在 | ✅ 已确认 |
| Prisma client 可用 | 跑现有测试套件 | 全绿 | ✅ 82/82 通过 |

---

## 9. 结论

**M8.5 完成**：

- ✅ DATETIME 历史修复（210 处）
- ✅ Baseline 生成（2602 行 PG 兼容 SQL）
- ✅ 幂等性验证通过（v2 DB 二次 deploy 是无操作）
- ✅ 旧 migration 文件保留作为审计记录
- ✅ 生产启用前强制检查项文档化
- ✅ 后续 schema 变更规范文档化（禁止 db push）

**遗留待办**：

- 生产数据库实际启用前的 `db pull` + diff 验证（依赖生产部署时机）
- CI 集成（禁止 db push 的自动化保护）

---

## 10. 参考

- `prisma/schema.prisma` —— 当前 schema
- `prisma/migrations/20260705120000_m85_baseline_fix/migration.sql` —— PG 兼容基线
- `prisma/migrations/20260613115916_init/...` 等 12 个旧文件 —— 审计记录
- `docs/m6b-closure-report.md` —— sandbox/docker 部署说明
- `docs/pre-deploy-checklist.md` —— 部署前检查清单
- `docs/database-backup.md` —— 备份策略