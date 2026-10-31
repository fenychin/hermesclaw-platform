# ORRIX OS B9 全量验收报告

- 日期：2026-10-21（Asia/Shanghai）
- 分支：`orrix-os`（基线 `b8-official-packs`/`5d098329` + 本批验收修复）
- 环境：Windows 11 / Node 22.20 / pnpm 11.5.2 / PostgreSQL 16（本地 `localhost:5432`，测试库 `orrix_test`）
- 结论：**B1-B8 交付全部通过验收**；B9 全量门禁绿；生产主线 `main` / `V3.00.24.20-Beta` 未受影响。

## 1. 验收范围

| 类别 | 内容 |
|---|---|
| 契约/内核/SDK | `@orrix/agent-os` 全量单测（event-contracts / kernel / sdk / adapter / runtime-pool） |
| 应用层 | `apps/web` 全量 vitest（单元 + 组件 + API + e2e，真实 PG） |
| 包运行时 | `packs:e2e`（foreign-trade）+ `packs:e2e:content`（content-factory 写链路，真实 PG） |
| B5-B8 新能力 | 清单签名 / 安装幂等 / outbox-dead-letter / LLM Gateway / 包健康度 |
| 静态门禁 | tsc、三域边界、行业无关性（packages + app strict）、底座独立打包、包边界、品牌（UI+文档）、packs:typecheck、prisma validate |
| 构建 | Next.js 生产构建 |
| 迁移 | `0001_orrix_os_init` 基线（B4 已在全新库验证）；测试库 schema 与基线同步 |

## 2. 结果汇总

| 项目 | 命令 | 结果 |
|---|---|---|
| agent-os 全量 | `pnpm -F @orrix/agent-os test` | ✅ 104 files / **1,788 tests** 通过 |
| apps/web 全量 | `pnpm -F @hermesclaw/web exec vitest run` | ✅ 435 files / **5,142 tests（5,141 passed / 1 skipped / 0 failed）** |
| 包 e2e（外贸） | `pnpm packs:e2e` | ✅ 全部通过（真实 PG schema 建表/读取/调用） |
| 包 e2e（内容工厂写链路） | `pnpm packs:e2e:content` | ✅ 全部通过（campaign/brief/script 写链路） |
| B5-B8 定向 | 签名 + gateway + outbox + provisioner | ✅ 22/22 |
| 类型检查 | `pnpm -F @hermesclaw/web exec tsc --noEmit` | ✅ 0 error |
| 生产构建 | `pnpm -F @hermesclaw/web build` | ✅ 成功 |
| 三域边界 | `pnpm check:boundaries` | ✅ 通过 |
| 行业无关性（包） | `pnpm check:industry-agnostic` | ✅ 0 命中 |
| 行业无关性（应用） | `node scripts/app-industry-agnostic-check.mjs --strict` | ✅ 0 命中 / 822 文件 |
| 底座独立打包 | `pnpm check:base-standalone` | ✅ 通过 |
| 包边界 | `pnpm check:pack-boundary` | ✅ 57 文件通过 |
| 品牌（UI+文档） | `pnpm check:brand` | ✅ 0 违规 |
| 包侧类型检查 | `pnpm packs:typecheck` | ✅ 通过 |
| Prisma schema | `prisma validate` | ✅ valid（148 model 基线） |

### 2.1 apps/web 全量最终结果

```
Test Files  435 passed | 1 skipped (435)
     Tests  5,141 passed | 1 skipped (5,142)
   Errors  0
   Exit    success=true (code 0)
```

## 3. 失败项定性与处置（B9 过程记录）

全量首跑暴露 11 个失败文件 / 13 个失败用例 + 7 个未处理异常，逐项定性如下：

### 3.1 环境/数据前置（非代码缺陷）

| 失败 | 根因 | 处置 |
|---|---|---|
| `p1-final-gaps` / `p1-rbac-render` / `p1-rl-rbac-render`（pack POST） | `orrix_test` 测试库仍是旧 schema，缺 B4 新增表（`IdempotencyKey` 等）与 `IndustryPackInstallation` 新列 | 对测试库执行 `prisma db push --accept-data-loss` 同步 148-model 基线（生产库不受影响） |
| `dashboard-accuracy`（suite 级） | 同上，B4 新表缺失 | 同步后通过 |
| `cross-tenant-rejection` CT-1/CT-4 | E2E suite 以 `DATABASE_URL_TEST` 作为启用开关，未设置时 `beforeAll` 提前 return 但用例仍执行 | 验收命令显式设置 `DATABASE_URL_TEST`（文档化），通过 |

### 3.2 功能下线导致的过期测试（B3.3/B3.4 遗留）

| 测试 | 过期原因 | 处置 |
|---|---|---|
| `command-palette`「行业舆情」入口 | B3.4 已下线行业舆情入口 | 删除该断言 |
| `execution-event-bus-routing`（3 例） | B3.3 已把 `industry-intel-service.ts` 迁出底座 | 重写测试，仅保留 evolution/adopt 与 execution-bus 兼容覆盖 |

### 3.3 契约演进导致的过期断言（历史基线债）

| 测试 | 过期原因 | 处置 |
|---|---|---|
| `agent-update-schema`「bindConnectors 可通过」 | v3.44.10 起 `bindConnectors` 已下架并 `.strict()` 拒绝 | 更新为断言拒绝 |
| `p1-7`「空 capabilities 应失败」 | 2026-10-06 契约允许纯资产模板包空 capabilities（仅 warning） | 更新为断言合法 + warning |

### 3.4 测试环境隔离问题

| 测试 | 根因 | 处置 |
|---|---|---|
| `llm-provider-multimodal`（2 例） | 未设置 `MINIMAX_API_KEY` → provider 不可用走 mock 回显，fetch 0 次 | `beforeEach` stub 测试 key |
| `channels-route`（suite 级） | 默认 jsdom 环境下 Anthropic SDK 拒绝初始化 | 加 `// @vitest-environment node` |

### 3.5 真实代码缺陷（已修复）

| 位置 | 问题 | 修复 |
|---|---|---|
| 官方包 manifest（content-factory / industry-intelligence） | 预览复核发现 migrationRules: []，安装器要求至少 1 条迁移规则 → 安装失败 | 补齐 migrationRules（0.9.0→1.0.0）并重签 manifest.sig.json；content-factory 安装验证通过（114 条 DDL + installed） |

| 位置 | 问题 | 修复 |
|---|---|---|
| `components/common/markdown-renderer.tsx` | chunk 加载超时 Promise 在组件/测试卸载后 reject，产生 7 个 unhandled rejection（全量跑必现） | 超时改为 resolve 哨兵 + `finally` 清理定时器，不再产生未处理拒绝 |
| `lib/server/industry-pack-loader.ts` | 预览 seed 发现：OS API 兼容校验用产品版本（3.00.00）比较，B8 收敛后的官方包（1.0.0-1.9.9）被误拒 | 改用 `OS_API_VERSION`（1.0.0）并补 loader 回归测试 |
| `lib/server/pack-signing-service.ts` | B5 回归：包目录/manifest 不存在时验签抛错，穿透安装主流程（28 个 loader 单测失败） | 降级为 `{signed:false,valid:false,reason}`；`warn` 告警、`require` fail-closed |

## 4. 复现命令

```bash
# 环境（真实 PG）
export DATABASE_URL=postgresql://postgres:postgres@localhost:5432/orrix_test
export DATABASE_URL_TEST=$DATABASE_URL
export OPENCLAW_USE_MOCK=true
export ORRIX_PACK_SCHEMA_PROVISION=1

pnpm -F @orrix/agent-os test
pnpm -F @hermesclaw/web exec vitest run
pnpm packs:e2e && pnpm packs:e2e:content
pnpm -F @hermesclaw/web exec tsc --noEmit && pnpm -F @hermesclaw/web build
pnpm check:boundaries && pnpm check:industry-agnostic && node scripts/app-industry-agnostic-check.mjs --strict
pnpm check:base-standalone && pnpm check:pack-boundary && pnpm check:brand && pnpm packs:typecheck
pnpm check:sync-log && pnpm check:divergence && pnpm check:base-data
```

## 6. 交付 PR

- GitHub Draft PR #61（orrix-os → main）：https://github.com/fenychin/hermesclaw-platform/pull/61（draft=true，未合并/未部署）
- PR 描述：`docs/verification/B10-draft-pr.md`

## 5. 未决项 / 风险

- **无阻断项**。
- 测试库 schema 通过 `db push` 与基线同步；正式环境以 `prisma migrate deploy` 应用 `0001_orrix_os_init`（B4 已做全新库重放验证）。
- 已知非阻断：全量 e2e 需要本地 PostgreSQL；CI 需提供同版本 PG 服务即可复现。
- B8 遗留接线（outbox 批量消费者 cron/worker、死信处置 UI）按计划在 B10 之后迭代，不影响 B9 验收结论。
