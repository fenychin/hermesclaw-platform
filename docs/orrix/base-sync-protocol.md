# ORRIX OS 双轨同步协议（Base Sync Protocol）

> 状态：生效（2026-10-22）
> 决策：PR #61 **暂不合并，继续双轨**；本协议为双轨期间唯一事实源。
> 关联：[SPEC.md](../../SPEC.md) · [b3-migration-matrix.md](../spec/b3-migration-matrix.md) · [base-sync-log.md](../spec/base-sync-log.md)

## 1. 分支拓扑与水印

| 分支 | 角色 | 规则 |
|---|---|---|
| `V3.00.24.20-Beta` | **存量生产线** | 只接 bugfix / 安全 / 合规；不接新功能；生产部署需人工批准 |
| `main` | 长期主干（待 PR #61 合并后成为 ORRIX 主干） | 合并前不做底座改造 |
| `orrix-os` | **ORRIX OS 底座候选主干** | 新能力/架构优化只在此演进；不直接部署生产 |

当前同步水印（2026-10-22）：

- 生产：`V3.00.24.20-Beta` = `63b96746`（origin 基线 `c3df63ab`）
- `main` = `2b53c755`
- ORRIX：`orrix-os` = `7e6e108b`（B10 Draft PR #61，未合并）
- 说明：B1-B10 为**单向抽出**（生产分支未改动），本协议自生效起要求 A 类改动双向登记。

## 2. 改动分类（开工第一步）

| 类别 | 路径/对象 | 同步策略 |
|---|---|---|
| **A. 共通核** | `packages/agent-os/**`、`apps/web/src/lib/server/**`（行业无关模块：认证/RBAC/审批/审计/LLM Gateway/运行时池/包运行时/可靠性服务）、`prisma/schema.prisma` 共有部分、`scripts/**` 门禁 | **必须双向同步**；生产先修 → 前向移植；未登记不得合并 |
| **B. 行业/业务** | `industry-packs/**`、行业页面/服务、`prisma/packs/**` | 只进 ORRIX 的 pack；禁止写入底座 |
| **C. 发行配置** | 品牌、`DEFAULT_INDUSTRY_PACK_ID`、部署参数、签名密钥 | 各发行版独立配置，不进底座代码 |

判定不清时按 A 处理（从严）。

## 3. 生产迭代 → ORRIX 同步流程（7 步）

1. 生产 hotfix 分支只改 A 类最小范围；commit 前缀 `fix(prod):`。
2. 合并生产后，在 `orrix-os` 建 `sync/prod-<short-sha>`。
3. `git cherry-pick -x <prod-sha>` 前向移植；冲突按「契约最新版 + 生产行为兼容」解。
4. 更新 `docs/spec/base-sync-log.md`（模板见 §4）。
5. 跑完整门禁（§5）。
6. 合并到 `orrix-os`，打 tag `orrix-sync-<生产版本或短SHA>`。
7. 在生产侧记录反查链接。

## 4. 同步日志条目模板（必须字段）

```md
## Sync <YYYY-MM-DD> · prod <sha> → orrix <sha>
- 类别: A-共通核 / B-行业包 / C-配置
- 生产 PR/commit: <链接/短SHA>（版本 V3.00.24.xx）
- ORRIX commit: <短SHA>
- 改动摘要: <一句话：修了什么、影响哪些模块>
- 迁移影响: 无 / 新增 0002_xxx（说明如何映射到 ORRIX 基线）
- 契约影响: 无 / OS_API_VERSION / CONTRACT_VERSION / manifest 兼容区间（是否重签）
- 验证: agent-os / apps/web / packs e2e / gates（附结果）
- 回滚方式: <revert 策略/包回滚/无>
```

## 5. 门禁（DoD，缺一不可合并）

```bash
pnpm -F @orrix/agent-os test
pnpm -F @hermesclaw/web exec vitest run
ORRIX_PACK_SCHEMA_PROVISION=1 ORRIX_E2E_PACK=foreign-trade pnpm packs:e2e
ORRIX_PACK_SCHEMA_PROVISION=1 ORRIX_E2E_PACK=content-factory pnpm packs:e2e
pnpm -F @hermesclaw/web exec tsc --noEmit && pnpm -F @hermesclaw/web build
pnpm check:boundaries && pnpm check:industry-agnostic
node scripts/app-industry-agnostic-check.mjs --strict
pnpm check:base-standalone && pnpm check:pack-boundary
pnpm check:brand && pnpm packs:typecheck
pnpm check:sync-log
```

DoD = 门禁全绿 + 同步日志已登记 + 迁移/契约/签名影响已写明。

## 6. 专项规则

| 领域 | 规则 |
|---|---|
| 契约版本 | `CONTRACT_VERSION` / `OS_API_VERSION` 变更需 ADR + 兼容窗口；两侧一周内跟进 |
| 迁移 | 已应用迁移禁止修改；生产新增按 `b4-migration-matrix` 映射到 ORRIX 基线 `0002+`；删表/改列需双写回填方案 |
| 包签名 | 改 `manifest.yaml` 必须 `pnpm packs:sign` 重签；dev key 与生产密钥分离；`ORRIX_PACK_SIGNATURE_MODE=require`；私钥不入库 |
| 边界 | A 类不得出现行业字面量（app strict 0 命中）；包不得 import 底座内部（`check:pack-boundary`） |
| 禁止 | fork 底座、平行底座分支、行业代码回灌、跨侧大扫除式合并、Agent 擅自部署/轮换生产密钥 |

## 7. 节奏与责任

- **每次生产 hotfix**：当天登记同步事项（可先开 `sync/` 占位分支）。
- **每两周**：同步窗口（批量移植 + 全量门禁 + 报告）。
- **每次生产 Release**：产出 `orrix-sync-<tag>` + 验收报告；未完成项列入 Release 风险。
- **每月**：分歧审计（A 类文件 diff 报告 + 人工 review）。
- 责任：生产 owner 判定是否 A 类；ORRIX owner 负责移植完整性与门禁；主干合并权归唯一 trunk owner。

## 8. 自动拦截

`pnpm check:sync-log`（`scripts/check-sync-log.mjs`）：

- 触碰 A 类路径的变更，若未修改 `docs/spec/base-sync-log.md`，CI 失败；
- 允许在 commit subject 使用 `[sync-skip]` 或 `[orrix-only]` 显式豁免（需在 PR 模板说明理由）；
- 默认对比 `origin/main...HEAD`，可用 `--base <ref>` 指定。
- **CI 接入（2026-10-22）**：`.github/workflows/ci.yml` 新增 `sync-log` job（PR 触发，失败阻断）；`.github/workflows/sync-divergence.yml` 每日 03:15 UTC 生成 A 类分歧报告（Job Summary + artifact，report-only）。

## 9. 变更记录

| 日期 | 变更 |
|---|---|
| 2026-10-22 | 协议生效；PR #61 暂不合并、继续双轨；新增 `check:sync-log`、PR 模板、Agent 指令 |
