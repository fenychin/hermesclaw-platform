# 底座双线同步日志（Base Sync Log）

> 依据：`SPEC.md` §2.6 / §10.7（2026-10-21 追加决议 D-2026-10-21-01）
> 规则：生产侧底座热修 **5 个工作日内**同步进 `orrix-os`；`orrix-os` 底座批次在 B8 后回迁生产发布线，逐 SHA 管理员批准（AGENTS §13.7.2）。

## 当前状态

| 日期 | 方向 | 内容 | commit | 门禁 | 审批 |
|---|---|---|---|---|---|
| 2026-10-21 | — | `orrix-os` 从 `origin/V3.00.24.20-Beta` @ `c3df63ab` 切出；B1 仅文档 | `8ab21b82` | 零生产 diff | OWNER（G1/G2） |
| 2026-10-21 | orrix-os 内部 | B2 契约冻结：OS_API_VERSION / compatibleOsVersion 双读 / API 错误契约 / 可靠性契约 | B2 commit（见 git log） | typecheck + 1,838 tests + 3 边界脚本 | OWNER（G2） |
| 2026-10-21 | orrix-os 内部 | B3.1（进行中）：包独立 Prisma schema + `pack-runtime` 通用路由 + foreign-trade manifest v1.3.0 | 见 B3.1 commit | agent-os 1,850 tests + apps/web tsc + 本地 PG 迁移 | OWNER（G2） |

## 未回迁项（待 B8 后统一回迁生产）

- 新增：`packages/agent-os/src/event-contracts/os-version.ts`
- 新增：`packages/agent-os/src/event-contracts/api-error.ts`
- 新增：`packages/agent-os/src/event-contracts/reliability.ts`
- 修改：`packages/agent-os/src/event-contracts/industry-manifest.ts`（manifest v1.3.0：`compatibleOsVersion` + 双读）
- 修改：`packages/agent-os/src/event-contracts/index.ts`、`contract-versions.ts`
- 修改：`packages/agent-os/src/sdk/loader.ts`、`manifest-compiler.ts`、`legacy-mapper.ts`、`types.ts`
- 新增测试：`os-version.test.ts`、`api-error.test.ts`、`reliability.test.ts`、`sdk/__tests__/os-compatibility.test.ts`

## B3.1 未回迁项（底座代码变更，待 B8 后统一回迁生产）

- 新增：`prisma/packs/foreign-trade.prisma`（包独立 schema，3 model）
- 新增：`packages/agent-os/src/event-contracts/pack-runtime.ts`（Pack Runtime 契约）
- 修改：`packages/agent-os/src/event-contracts/{industry-manifest,index,contract-versions,audit-action}.ts`
- 新增：`apps/web/src/lib/server/pack-runtime-service.ts`、`apps/web/src/app/api/pack-runtime/[packId]/[operation]/route.ts`
- 修改：`industry-packs/foreign-trade/manifest.yaml`（v1.3.0：operations / schemaDeclarations / compatibleOsVersion）
- 新增：`industry-packs/foreign-trade/src/{db,runtime}.ts`、`scripts/packs/generate.mjs`、根 `package.json` 的 `packs:generate`
- 新增（B3.1 尾项）：`apps/web/src/lib/server/pack-schema-provisioner.ts`、`apps/web/src/lib/server/pack-db-factory.ts`、`apps/web/scripts/pack-runtime-e2e.ts`
- 新增（B3.1 尾项）：`industry-packs/foreign-trade/schemas/migrations/001_init.sql`、`schemas/seeds/001_demo.sql`、`scripts/packs/seed.mjs`
- 删除（B3.1 尾项）：`industry-packs/foreign-trade/src/db.ts`（改为宿主 side factory）

> 回迁前必须在生产发布线重跑全量门禁；回迁动作需 OWNER 逐 SHA 批准。
