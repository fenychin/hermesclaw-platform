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

## B3.2a 未回迁项（content-factory 数据层，待 B8 后统一回迁生产）

- 新增：`prisma/packs/content-factory.prisma`（36 workspace 表，`pack_content_factory` schema）
- 新增：`industry-packs/content-factory/manifest.yaml`（36 表声明）、`schemas/migrations/001_init.sql`、`schemas/seeds/001_demo.sql`
- 修改：`packages/agent-os/src/event-contracts/pack-runtime.ts`（列类型白名单 +BigInt/Decimal/Bytes，契约 1.1.0）
- 修改：`packages/agent-os/src/event-contracts/contract-versions.ts`（PACK_RUNTIME 1.1.0）
- 新增测试：`packages/agent-os/src/sdk/__tests__/content-factory-pack.test.ts`
- 说明：`IndustryPack` 平台模板目录保留在底座 schema，不回迁、不入包。

## B3.2b-1 未回迁项（content-factory 服务层，待 B8 后统一回迁生产）

- 新增：`industry-packs/content-factory/src/server/**`（43 个生产服务文件 + host shim + shared 纯模块，约 2.48 万行）
- 新增：`industry-packs/content-factory/src/runtime.ts`（3 个只读 operation）、`industry-packs/content-factory/tsconfig.json`
- 修改：`apps/web/src/lib/server/pack-runtime-service.ts`（注入 pack host 适配器：zod/yaml/ZipArchive/approval/receipt/billing/growth/notify/baseDb）
- 新增：`apps/web/src/test/pack-content-factory-server.test.ts`；根 `package.json` 新增 `packs:typecheck`
- 说明：包内 `zod` 为根依赖（可解析）；`yaml`/`archiver`/审批/receipt/billing/growth 等宿主依赖一律经 host shim 转发，包目录不携带 node_modules。

## B3.2b-2 未回迁项（写操作 + 预编译，待 B8 后统一回迁生产）

- 新增：`scripts/packs/build.mjs`（`packs:build` 预编译 dist/runtime.mjs）、根 `package.json` 的 `packs:build` / `packs:e2e:content`
- 修改：`apps/web/src/lib/server/pack-module-loader.ts`（优先加载 dist 预编译产物）
- 修改：`industry-packs/content-factory/src/runtime.ts`（新增 campaign.create / campaign.transition）、`manifest.yaml`（5 operations）
- 修改：`packages/agent-os/src/event-contracts/pack-runtime.ts`（`PackRuntimeContext.actor?`）
- 新增：`apps/web/scripts/content-factory-pack-e2e.ts`；`.gitignore` 增加 `industry-packs/*/dist/`
- 说明：包 `dist/` 为构建产物（gitignore），生产发布时随包分发或安装期构建。

> 回迁前必须在生产发布线重跑全量门禁；回迁动作需 OWNER 逐 SHA 批准。
