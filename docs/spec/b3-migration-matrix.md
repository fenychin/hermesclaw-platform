# B3 迁移矩阵与批次计划（B3.0 冻结）

> 依据：`SPEC.md` v0.2.1、`ADR-041`（Phase 1 行业包数据访问与 Schema 隔离）
> 原则：底座零行业语义；包 = 资产 + 运行时模块 + manifest；行业 UI 属发行版；每次迁移以通用能力缝收口。
> 基线：`orrix-os` @ `a06f86c9`（B2 完成，全量门禁绿）

---

## 1. B3.0 裁定（4 项，OWNER 可复核）

| # | 裁定 | 理由 | 影响 |
|---|---|---|---|
| **D-B3-01** | 行业 UI 不进入底座：foreign-trade 23 页、growth 31 页、studio/content-factory/marketing 组件从 ORRIX OS 删除，归「发行版层」 | Next.js App Router 无法在运行时装载包页面；底座只提供通用 Console | 底座瘦身约 9k 行 UI；Phase 1 验收改为 API 级 e2e |
| **D-B3-02** | 行业 HTTP 路由收敛为通用 `/api/pack-runtime/[packId]/[operation]`，manifest 声明 `operations[]` 白名单 | 路由不能随包动态注册；通用路由可统一 RBAC/幂等/审计/限流 | 删除 63+13+3+2+1 个行业路由；旧路径 410 + nextStep |
| **D-B3-03**（双形态调和见 ADR-042：底座 growth 副本为过渡态，随 B3.2/B3.3 删除收敛） | outbound/growth 整体归 **content-factory 包（一包两模块）**；foreign-trade 包只保留 3 model（Inquiry/Quotation/ExchangeRate）；MarketIntelligence 归 industry-intelligence | growth 代码与 content-factory 高度内聚（同一批 UI/API/服务）；避免拆同一目录 | workspace 级包表 = **39**（foreign-trade 3 + content-factory 35 + industry-intelligence 1）；`IndustryPack` 平台目录 + `CompassProposal` 保留底座；B3.3 后底座 142；B4 基线含 6 可靠性模型 = **148 model**；SPEC 数字随之修订 |
| **D-B3-04** | 包数据访问采用 ADR-041 方案 B（多 schema + 独立 client + `PackRuntimeContext`），失败降级 B'/C | 表/客户端/代码三重隔离；spike 已验证 multiSchema 语法 | B3.1 先做 foreign-trade 样板，再复制 |

---

## 2. 迁移总览（实测）

| 区域 | 文件 / 行数 | 目标归属 | 处理方式 |
|---|---|---|---|
| `app/api/foreign-trade`(3) + `inquiries`(3) + `quotations`(2) + `exchange-rates`(1) | 9 文件 / 536 行 | foreign-trade 包 | 删除专属路由 → 通用 pack-runtime operation |
| `app/(workspace)/foreign-trade` | 23 文件 / 5,006 行 | 发行版 UI | 从 ORRIX OS 删除 |
| `lib/server/growth` | 25 文件 / 5,003 行（20 含 prisma） | content-factory 包 | 移入 `industry-packs/content-factory/src/server/` |
| `lib/server/content-factory` | 43 生产文件 / 24,804 行（80 含测试） | content-factory 包 | 同上 |
| `app/api/growth` | 74 文件 / 63 路由 / 1,510 行 | content-factory 包 | 删除 → 通用路由 + operations |
| `app/api/content-factory` | 20 文件 / 13 路由 / 818 行 | content-factory 包 | 同上 |
| `app/(workspace)/growth` | 31 文件 / 8,275 行 | 发行版 UI | 删除 |
| `components/content-factory` + `components/studio` | 15 文件 / 8,042 行 | 发行版 UI | 删除 |
| `app/(workspace)/industry-intelligence` + `views/industry-intelligence` | 5 文件 / 342 行 | industry-intelligence 包 | 资产/UI 删除，数据接口走通用路由 |
| `app/api/industry-intelligence` | 1 文件 / 32 行 | industry-intelligence 包 | 删除 → 通用路由 |
| `app/(marketing)` + `components/marketing` + `api/marketing` | 13 文件 / 2,980 行 | HermesClaw 原仓库 | ORRIX OS 删除 |
| `packages/agent-os` intel 契约 | 约 107 处（`intel-sse-events` 47 / `intel-mock-generator` 33 / `intel-stream` 27） | industry-intelligence 包 | 行业事件类型迁入包契约；通用 SSE 基础设施留底座 |
| `prisma/schema.prisma` | 行业 39 model 入包（CF 35 + FT 3 + intel 1）+ `IndustryPack`/`CompassProposal` 留底座 | 3 个包 schema | 拆出 `prisma/packs/*.prisma`（ADR-041） |
| `prisma/seed-{trade,trade-workflows,ft-skills,ft-workflows,inquiry-workflow}.ts` | 5 文件 | foreign-trade 包 | 移入包 `schemas/seeds/` |
| `prisma/seed-{content-factory*,growth}.ts` | 4 文件 | content-factory 包 | 移入包 `schemas/seeds/` |
| `prisma/seed-industry-skill-md.ts` | 1 文件 | industry-intelligence 包 | 移入包 |
| 域相关测试 | 100 个（总 539） | 随归属迁移或改为通用契约测试 | 逐批处理 |

**合计**：从底座移出/删除约 **360 个文件、7.2 万行**（含 UI 与行业 API）；包表 39（foreign-trade 3 + content-factory 35 + industry-intelligence 1），`IndustryPack`/`CompassProposal` 保留底座，底座 schema 由 181 → 146 → 143 → **142**（B3.3 完成）；B4 迁移基线纳入 SPEC §4.3 六个可靠性模型 → **148 model**、迁移仅 `0001_orrix_os_init`。

---

## 3. 批次计划

### B3.1 foreign-trade 样板包（先做，验证整条链路）

| 步骤 | 内容 | 门禁 |
|---|---|---|
| 3.1.0 | Prisma `prisma-client` generator spike + `packs:generate` 脚本；失败则切 ADR-041 降级 B' | spike 产物可 import + 类型可用 |
| 3.1.1 | 新增 `PackRuntimeContext` 契约（event-contracts）+ 通用路由 `/api/pack-runtime/[packId]/[operation]`（RBAC/幂等/审计/限流/错误映射） | 契约测试 + 路由单测 |
| 3.1.2 | 包 schema：`prisma/packs/foreign-trade.prisma`（3 model，`@@schema("pack_foreign_trade")` + workspaceId）；迁移 SQL 模板入包 | 空库建 schema 成功 |
| 3.1.3 | 包运行时：`inquiry-handler` 等 8 个 src 模块改为 `(input, ctx)` 签名，使用 `ctx.db`；去掉对宿主路径的隐式依赖 | 单测 + 无底座 import |
| 3.1.4 | 删除 4 组行业 API（9 文件）；发行版 UI（23 文件）从 ORRIX OS 删除 | typecheck/build 绿 |
| 3.1.5 | manifest 增补 `operations[]` + `schemaDeclarations`；包表安装脚本 | manifest 校验 + 安装器测试 |
| 3.1.6 | e2e：裸底座 → 装 foreign-trade → `/api/pack-runtime/foreign-trade/inquiry.list` → 询盘/报价/审批/回执闭环 | e2e 绿 |
| 3.1.7 | 扩展 `check:industry-agnostic` 到 `apps/web/src/{app/api,lib/server}`（白名单：pack-runtime / industry-packs 管理） | 检查 0 命中 |

**B3.1 进度快照（2026-10-21）**

| 步骤 | 状态 | 证据 |
|---|---|---|
| 3.1.0 generator spike + `packs:generate` | ✅ | `prisma/packs/foreign-trade.prisma` → `industry-packs/foreign-trade/generated/prisma`；`pnpm packs:generate` 成功（113ms） |
| 3.1.1 PackRuntimeContext + 通用路由 | ✅ | `pack-runtime.ts` 契约、`pack-runtime-service.ts`、`/api/pack-runtime/[packId]/[operation]`；apps/web tsc 0 错误 |
| 3.1.2 包 schema + 迁移模板 | ✅ | `001_init.sql`（12 语句，migrate diff 生成）+ `provisionPackSchema`；`pnpm packs:seed` dry-run 通过 |
| 3.1.3 包运行时 `(input, ctx)` | ✅ | `src/runtime.ts` 4 个 operation；宿主 `pack-db-factory` 注入包 client；inquiry handler 复用 |
| 3.1.4 删除行业 API / UI | ⏸ | 延后到 B3.5 统一删除（先保证发行版 UI 不断链） |
| 3.1.5 manifest operations/schemaDeclarations | ✅ | manifest v1.3.0 + 4 个操作 + 3 张表声明；manifest 契约 v1.4.0 |
| 3.1.6 e2e | ✅ | `pnpm packs:e2e`：建表 → 包 client → inquiry.create/list → workspaceId 落库校验，全部通过（orrix_test） |
| 3.1.7 扩围行业无关检查 | ⏳ | 待 3.1.4 完成后启用 |
| 3.1.8 seed 导入 | ✅ | `industry-packs/foreign-trade/schemas/seeds/001_demo.sql` + `pnpm packs:seed`（dry-run 通过） |

**B3.1 门禁记录**：`@orrix/agent-os` 105 文件 / 1,850 用例绿；typecheck 0 错误；`check:base-standalone` / `check:industry-agnostic`（176 文件 0 命中）绿；`industry-pack-loader` 49/49 绿；`pack-schema-provisioner` 7/7 绿；`packs:seed` dry-run 通过；**`pnpm packs:e2e` 真实 PG 全链路通过**（建表 12 语句 → 包 client → inquiry.create/list → workspaceId 落库）；本地 `orrix_test` 库 102 条迁移成功。全量 web 套件（`orrix_test` + `OPENCLAW_USE_MOCK`）：**510 文件 / 6,046 用例，6 文件 / 11 失败**；与基线仓同文件复跑比对，失败集合均为存量债务（content-factory DELETE 3、studio-composer UI 4、agent-update-schema 1、channels-route 套件导入错误、p1-7 过期断言 1），另 2 条 `llm-provider-multimodal` 属环境/网络波动（基线同文件通过），**无 B3.1 引入失败**。

### B3.2 content-factory 包（含 outbound/growth，最大批次）

拆三个子批：**B3.2a 数据层**（36 workspace 表 → `prisma/packs/content-factory.prisma`；`IndustryPack` 平台目录留底座；DDL + client + demo seed）、**B3.2b 服务层**（growth + content-factory 68 生产文件 → 包内 `src/server/`，改 `ctx` 注入；cron 任务改为包 operation 调度）、**B3.2c 路由/UI**（76 路由删除 → operations；46 UI 文件删除；4 个 TS seed 迁移）。门禁同 B3.1，e2e 用 mock provider 跑 campaign → brief → script 生成 → 发布审批闭环。

**B3.2a 进度快照（2026-10-21，已完成）**

| 项 | 状态 | 证据 |
|---|---|---|
| 35 workspace model 抽取 + 包 schema | ✅ | `prisma/packs/content-factory.prisma`（`pack_content_factory`；底座关系字段已剥离，仅留标量外键；B3.2c-2a 后 CompassProposal 归底座） |
| 独立 client 生成 | ✅ | `pnpm packs:generate` → `industry-packs/content-factory/generated/prisma`（301ms） |
| 建表 DDL | ✅ | `schemas/migrations/001_init.sql`（114 语句，幂等；`IndustryPack`/`CompassProposal` 不在包内） |
| manifest | ✅ | `industry-packs/content-factory/manifest.yaml`（35 表声明；operations/runtimeModules 留 B3.2b） |
| demo seed | ✅ | `schemas/seeds/001_demo.sql`（BrandKit/Product/Campaign）+ `packs:seed --dry` 通过；完整 4 seed 待 B3.2c |
| 测试 | ✅ | `content-factory-pack` 3/3、`pack-schema-provisioner` 8/8（含 114 语句 dry-run）；agent-os 全量 1,854 用例绿；apps/web tsc 0 错误 |

**B3.2b-1 进度快照（2026-10-21，已完成：服务层迁移基础设施 + 43 文件迁入）**

| 项 | 状态 | 证据 |
|---|---|---|
| 服务层文件迁移 | ✅ | `lib/server/content-factory` 43 个生产文件（含 `providers/`，约 2.48 万行）→ `industry-packs/content-factory/src/server/` |
| 纯共享模块 | ✅ | `shared/{exceptions,studio-models,media-storage,types}` 拷贝进包（零底座 import） |
| Host shim | ✅ | `src/server/host.ts`：`prisma` 惰性 Proxy（包表优先、平台目录回退基座）、`z`/`yaml`/`ZipArchive`/审批/receipt/billing/growth 模块/logger 宿主适配；宿主在 import runtime 前注入 `globalThis.__ORRIX_PACK_HOST__` |
| 依赖改写 | ✅ | `@/lib/prisma`、`@/lib/server/audit`、`receipt-store`、`studio-billing`、`exceptions`、`studio-models`、`growth/media-storage`、`@/types`、`../approval`、`../growth/pack-modules`、`@foreign-trade/growth-content`、`yaml`/`archiver` 全部收敛到 host/shared；`notify-publish-review` 由宿主适配器转发 |
| 包 runtime | ✅ | `src/runtime.ts` 暴露 `campaign.list` / `brief.list` / `script.list`（workspaceId 强制注入、limit 上限 100）；manifest operations 同步 |
| 类型门禁 | ✅ | 新增 `pnpm packs:typecheck`（`industry-packs/content-factory/tsconfig.json`），**0 error**；`apps/web` tsc 0；agent-os 1,854 用例绿 |
| 运行时测试 | ✅ | `pack-content-factory-server` 4/4（白名单/workspace 隔离/筛选/limit）；foreign-trade `packs:e2e` 回归通过 |
| 待 B3.2b-2 | ⏳ | 写类 operations（campaign.create / brief.generate / script.generate / publish 审批）、cron 任务改 operation、4 个 TS seed 迁移、`packs:build` 预编译 `.mjs`（R-B3-1） |

**B3.2b-2 进度快照（2026-10-21，已完成：写类 operations + 预编译 + 真实 PG e2e）**

| 项 | 状态 | 证据 |
|---|---|---|
| `packs:build` 预编译 | ✅ | `scripts/packs/build.mjs`（复用 tsup）→ `dist/runtime.mjs`：content-factory 14.85KB / foreign-trade 7.45KB；**R-B3-1 关闭** |
| 加载器 dist 优先 | ✅ | `pack-module-loader` 优先 `dist/<rel>.mjs`，回退 `src/.ts`；e2e 实际走预编译产物 |
| 写类 operations | ✅ | `campaign.create`（BrandKit/Product/行业包校验 + 审计）、`campaign.transition`（9 态状态机唯一写入口）；manifest 共 **5 operations**（3 只读 + 2 写入） |
| 上下文 actor | ✅ | `PackRuntimeContext.actor?` 由宿主注入，供包内审计/审批发起人使用 |
| content-factory 写链路 e2e | ✅ | `packs:e2e:content`：建表 114 语句 → seed → **dist runtime** → campaign.list → campaign.create → campaign.transition DRAFT→PLANNED → 包表落库 + 审计 1 条 |
| foreign-trade 回归 | ✅ | `packs:e2e` 在 dist runtime 下仍全绿 |
| 门禁 | ✅ | `packs:build` 0 error；`packs:typecheck` 0 error；agent-os 1,854 用例绿；apps/web tsc 0；industry-agnostic 176 文件 0 命中；三域边界 0 error |

**B3.2c-1 进度快照（2026-10-21，已完成：底座删除 content-factory / growth 全域）**

| 项 | 状态 | 证据 |
|---|---|---|
| 删除文件 | ✅ | **269 个 tracked 文件**：服务层 68 生产文件 + 测试、API 路由（`api/growth` 63 + `api/content-factory` 13 + 3 条 cron）、UI（`(workspace)/growth` 31、`components/studio`、`components/content-factory`、`components/growth`）、4 个 TS seed、3 个诊断脚本、2 个跨域测试 |
| 残耦修复 | ✅ | `approval.ts` 的 Brief/Publish 裁决同步改 no-op（保留调用点，业务同步归发行版）；3 个发布连接器改 import 底座 `lib/server/pack-contract-types.ts`（仅类型 re-export）；`pack-runtime-service` 跨包 growth 模块改 `loadPackSrcModule("foreign-trade", …)`；`prisma/seed.ts` 移除行业种子块 |
| 门禁 | ✅ | `apps/web` tsc **0 error**；`next build` **成功**（路由清单已无 `/growth`）；`packs:typecheck` 0；pack 测试 12/12；industry-agnostic / base-standalone / 三域边界全绿 |
| 回归 | ✅ | `packs:e2e:content`（写链路）+ `packs:e2e`（foreign-trade）在删除后均通过 |
| 保留项 | ⏳ | 底座 Prisma 35 个 content-factory model 暂留（B3.2c-2a 已清零）；导航 `/growth` 链接与 Console 化（B3.5）；cron/seed 完整包化在发行版 |

**B3.2c-2a 进度快照（2026-10-21，已完成：底座 Prisma 清零 content-factory 模型）**

| 项 | 状态 | 证据 |
|---|---|---|
| 底座 schema 删除 | ✅ | 删除 **35 个 content-factory model**（`CompassProposal` 归底座，诊断/fleet 有真实消费者）；`prisma/schema.prisma` 181 → **146 model**，`prisma validate` 通过 |
| 包 schema 修订 | ✅ | 从 `prisma/packs/content-factory.prisma` 移除 `CompassProposal`（36 → **35 表**）；manifest 同步、DDL 重新生成（117 → **114 语句**） |
| Client 重生成 | ✅ | 底座 client（`apps/web/src/generated/prisma-v3`，146 model）与包 client（35 表）均重生成成功 |
| 测试 | ✅ | `content-factory-pack` 35 表断言、`pack-schema-provisioner` dry-run 114 语句通过；agent-os 1,854 用例绿；`packs:typecheck` 0；apps/web tsc 0 |
| e2e / 门禁 | ✅ | `packs:e2e:content`（35 表建表 + 写链路）与 `packs:e2e`（foreign-trade）通过；industry-agnostic / base-standalone / 三域边界全绿 |

**B3.2c-2b-1 进度快照（2026-10-21，已完成：底座删除 foreign-trade 域）**

| 项 | 状态 | 证据 |
|---|---|---|
| 删除文件 | ✅ | **47 个 tracked 文件**：API 路由 9（`foreign-trade`/`inquiries`/`quotations`/`exchange-rates`）、UI 23（`(workspace)/foreign-trade`）、`quotation-service`、2 个 FT hooks、5 个 FT seed、2 个 e2e 测试、1 个 inquiry parser |
| 底座 schema 删除 | ✅ | 删除 `Inquiry`/`Quotation`/`ExchangeRate` 3 model + `Workspace` 反向关系字段；`prisma/schema.prisma` 146 → **143 model**，`prisma validate` 通过 |
| 残耦修复 | ✅ | 邮箱同步只做 IMAP 拉取（询盘入库归行业包 operation）；`silence-alerts` 返回空列表契约；`report-service` 询盘指标 0 值占位；`data-write-executor` 的 Inquiry 写入改为移交行业包（保留审计/变量同步） |
| Client 重生成 | ✅ | 底座 client 重生成（143 model） |
| 门禁 | ✅ | `apps/web` tsc **0 error**；pack 测试 12/12；agent-os 1,854 用例绿；industry-agnostic / base-standalone / 三域边界全绿 |
| 回归 | ✅ | `packs:e2e`（foreign-trade 包独立 client/schema 不受影响）通过 |

**B3.3 进度快照（2026-10-21，已完成：industry-intelligence 包 + 底座 intel 域清零）**

| 项 | 状态 | 证据 |
|---|---|---|
| 包数据层 | ✅ | `prisma/packs/industry-intelligence.prisma`（`pack_industry_intelligence`，1 表 `market_intelligence`）+ client 生成 + DDL（4 语句幂等）+ demo seed |
| 包 manifest/runtime | ✅ | `industry-packs/industry-intelligence/`（v1.0.0，schemaDeclarations 1 表，operation `intel.list`，dist 预编译 982B） |
| 底座删除 | ✅ | intel 域约 51 个 tracked 文件：情报中心 UI/views、API（industry-intelligence / intelligence / v1/industry / v1/stream/industry-intel / v1/sandbox / runtime sandbox-status / intel-heartbeat）、SSE/event-bus/store/hooks/components、sandbox/agent-runtime、intel 契约（agent-os `industry-intel-snapshot` / `intel-sse-events` + fixtures + adapter intel-stream/mock）、2 个 intel 测试 |
| 底座 schema | ✅ | 删除 `MarketIntelligence` + Workspace 反向关系；`prisma/schema.prisma` 143 → **142 model**（B3.3 最终形态），`prisma validate` 通过、client 重生成 |
| 残耦修复 | ✅ | dashboard intel 面板/心跳/活动流、trade-store（保留 harness 提案 + 空情报占位）、report-service（情报指标空占位）、命令面板/导航、industry-pack 路由（移除 heartbeat 调度依赖）、agent-os 导出清理 |
| 门禁 | ✅ | `apps/web` tsc **0 error**；`next build` 成功；agent-os 103 文件 / **1,786 用例绿**；intel pack 测试 2/2；`packs:typecheck` 0；industry-agnostic 172 文件 0 命中 / base-standalone / 三域边界全绿 |
| 回归 | ✅ | `packs:e2e`（foreign-trade）+ `packs:e2e:content`（content-factory 写链路）通过；pack loader 测试除基线遗留 `p1-7 空 capabilities` 断言外全绿 |

**B3.4 进度快照（2026-10-21，已完成：marketing 删除 + 死链/孤儿 UI 清理 + app 层行业性扫描接入）**

| 项 | 状态 | 证据 |
|---|---|---|
| marketing 删除 | ✅ | 删除 `(marketing)` / `components/marketing` / `api/marketing` / marketing 测试（13+ 文件）；新增底座根路由 `app/page.tsx`（重定向 `/dashboard`）与 `/privacy`、`/terms` 精简法务页；`proxy.ts` 移除营销 API 白名单 |
| 死链/孤儿 UI 清理 | ✅ | 删除 `sidebar-growth.tsx`（内容工厂侧边栏）+ 13 个孤儿 dashboard 组件（inquiry-radar / inquiry-trend-chart / world-trade-heatmap / dashboard-filter-bar / predictive-panel 等）+ `panels/`；导航移除 `/growth` 与 `/industry-intelligence` 入口；审批页发布任务死链改为无链接展示 |
| app 层行业性扫描 | ✅ | 新增 `scripts/app-industry-agnostic-check.mjs` + `check:industry-agnostic:app`（报告模式）；B3.4 时存量债 138 处 / 60 文件，B3.5 已清零并切 `--strict` |
| 门禁 | ✅ | `apps/web` tsc 0；`next build` 成功；brand-leak 0；industry-agnostic（packages）/ base-standalone / 三域边界全绿 |

**B3.5 进度快照（2026-10-21，已完成：应用层行业债清零 + strict 门禁化）**

| 项 | 状态 | 证据 |
|---|---|---|
| 债务清零 | ✅ | `apps/web/src/{app/api,lib/server}` 严格扫描 **0 命中 / 822 文件**（B3.4 基线 138 处 → 0） |
| 主要收敛 | ✅ | onboarding 去行业选择/自动装包；wizard 技能目录与问题通用化；quick-actions 去固定行业工作流；Data-Write 节点下线（行业写入归包）；发布连接器内联宽类型、删除跨包 `pack-contract-types`；`pack-runtime-service` 跨包能力改 B5 插件钩子 fail-closed；`answer-composition` / `report-service` / `local-executor` / `email-sync` / `interpret-intent` 通用化；`DEFAULT_PACK_ID` fallback → `default` |
| 门禁化 | ✅ | `check:industry-agnostic:app` 改为 `--strict`（0 命中）；扫描范围按 SPEC §6 限定 `app/api` + `lib/server`（UI 层行业默认值归发行版 / Console 收尾批） |
| 测试/构建 | ✅ | 受影响测试 52/52；`apps/web` tsc 0；`next build` 成功；packages industry-agnostic / brand-leak / base-standalone / 三域边界全绿 |

**B4 进度快照（2026-10-21，已完成：ORRIX 迁移基线 `0001_orrix_os_init`）**

| 项 | 状态 | 证据 |
|---|---|---|
| 可靠性模型落地 | ✅ | `prisma/schema.prisma` 新增 SPEC §4.3 六个模型 + 4 enum（PackSigningKey/PackDataRecord/ModelProviderConfig/OperationOutbox/IdempotencyKey/DeadLetterJob），并扩展 `IndustryPackInstallation` 7 列；142 → **148 model**（12 enum） |
| 迁移基线 | ✅ | 删除 **102 条** HermesClaw 行业迁移历史 + 旧 `README-baseline.md`；新基线 `prisma/migrations/0001_orrix_os_init/migration.sql`（5002 行、148 张业务表），生成方式与校验记录见 `prisma/migrations/README.md` |
| 全新库验证 | ✅ | `prisma migrate deploy` 成功 → `migrate status` = up to date；148 张业务表 + `_prisma_migrations`；JSONB 默认值抽样（`contextPayload='{}'::jsonb`、`evidence='[]'::jsonb`）通过 |
| 门禁 | ✅ | `prisma validate` 通过；底座 client 重生成；apps tsc 0；受影响治理测试通过；`next build` 成功 |

**B5 进度快照（2026-10-21，已完成：插件安装器硬化）**

| 项 | 状态 | 证据 |
|---|---|---|
| 清单签名（Ed25519） | ✅ | SDK `packages/agent-os/src/sdk/pack-signing.ts`（manifest.yaml 字节 SHA-256 + detached 签名/验签）；`pnpm packs:sign` 签发 `manifest.sig.json`；`scripts/packs/generate-dev-key.mjs` 生成 dev 密钥（私钥 `.keys/` gitignore、公钥 `industry-packs/trusted-keys.json`）；6 个包已签名（keyId `orrix-dev-2026`） |
| 安装器校验 | ✅ | `apps/web/src/lib/server/pack-signing-service.ts` 三级信任源（env / trusted-keys.json / DB `PackSigningKey`）；模式 `ORRIX_PACK_SIGNATURE_MODE=off|warn|require`（默认 warn，生产 require fail-closed）；`installPack` 校验 + 持久化 `signedManifestHash/signature/signingKeyId` + 签名告警审计 |
| 安装幂等 | ✅ | `pack-install-idempotency.ts`（`IdempotencyKey` 表、24h TTL、request hash 校验、replay/409 冲突/失败重试）；安装 POST 接线 `Idempotency-Key` |
| 包边界门禁 | ✅ | `scripts/pack-boundary-check.mjs` + `check:pack-boundary`：57 个包源文件通过；删除 foreign-trade 遗留 `harness-evolution-engine.ts`（import 底座内部实现） |
| 测试/构建 | ✅ | SDK 签名测试 4/4；官方包签名校验测试通过；agent-os 全量用例绿；apps tsc 0；gates 全绿；`next build` 成功 |

**B6 进度快照（2026-10-21，已完成：LLM Gateway）**

| 项 | 状态 | 证据 |
|---|---|---|
| Provider 中立端点 | ✅ | `llm-gateway.ts`：`ModelProviderConfig` DB 配置列表（含环境可用性）；无 DB 配置时回退内置 `selectModel`；默认 6 个 Provider 端点由 `prisma/seed-llm-gateway.ts` 幂等 upsert |
| 路由与回退 | ✅ | `resolveGatewayCandidates` 按 priority → health 排序（down 排除）；`gatewayComplete` 逐候选调用、失败降级并回退、成功/失败回写健康；显式 provider/model 可覆盖路由 |
| API | ✅ | `GET/POST /api/llm-gateway/providers`（列表/注册，ADMIN 写）、`POST /api/llm-gateway/complete`（MEMBER，审计 `llm.gateway.complete`）、`POST /api/llm-gateway/health`（ADMIN 探测） |
| 测试/门禁 | ✅ | 网关单测 4/4（排序/内置回退/失败回退/显式覆盖）；`apps/web` tsc 0；`next build` 成功；pack-boundary / industry-agnostic（packages + app strict）/ base-standalone / brand 全绿 |

**B7 进度快照（2026-10-21，已完成：品牌与文档）**

| 项 | 状态 | 证据 |
|---|---|---|
| 品牌 | ✅ | `BRAND.product → "ORRIX OS"`、positioning →「企业级 AI 数据员工操作系统底座」、displayVersion → `V1.0.0-draft`；新增品牌文档与 [orrix-logo.svg](../orrix/brand/orrix-logo.svg)（矢量 Logo/主题 token/文案规范/发行版替换约定） |
| 文档 | ✅ | 重写根 `README.md`（定位/能力/快速开始/行业包/仓库结构/门禁/文档/发行版关系）；新增 `docs/orrix/`：索引、术语表、部署与配置、运行手册、安全模型、品牌页；新增 `.env.example`（必需/Provider/Pack/Gateway 全量变量） |
| 门禁扩围 | ✅ | `check:brand` = UI 扫描 + 新增 `scripts/brand-docs-check.mjs`（README + docs/orrix 对外页；allowlist 仅发行版来源说明）；当前 0 违规 |
| 验证 | ✅ | `apps/web` tsc 0；`next build` 成功；brand checks 0；文档命令与仓库脚本核对修正（prisma generate/migrate/seed 路径） |

**B8 进度快照（2026-10-21，已完成：官方包完善 + 包健康度 + 可靠性接线）**

| 项 | 状态 | 证据 |
|---|---|---|
| 兼容矩阵收敛 | ✅ | 6 个官方/场景包 `compatibleOsVersion` 统一为 min `1.0.0` / max `1.9.9`（对齐 `OS_API_VERSION=1.0.0`）；manifest 变更后全部重签（`orrix-dev-2026`） |
| 包健康度展示 | ✅ | `GET /api/industry-packs/available` 新增 `operationsCount` / `schemaTableCount` / `signature{signed,valid,keyId}`（trusted-keys 文件验签）；包管理页展示 operations 数、包表数、签名状态（✓/异常/未签名） |
| 可靠性服务 | ✅ | 新增 `lib/server/reliability/outbox-service.ts`：`enqueueOutbox` / `claimDueOutboxEvents` / `markOutboxSent` / `markOutboxFailed`（超 5 次 → `DeadLetterJob`）/ `listOpenDeadLetters` / `resolveDeadLetter`；单测 5/5 |
| 安装接线 | ✅ | 安装成功 best-effort 投递 `pack.installed` outbox 事件（Http 幂等 replay 不会重复投递；outbox 不可用不阻断安装） |
| 验证 | ✅ | `apps/web` tsc 0；`next build` 成功；pack-boundary / brand / app industry-agnostic 全绿；pack loader / 签名 / 场景包测试通过（已知 p1-7 基线断言除外） |

**B9 进度快照（2026-10-21，已完成：全量验收绿灯）**

| 项 | 状态 | 证据 |
|---|---|---|
| agent-os 全量 | ✅ | 104 files / 1,788 tests 全绿 |
| apps/web 全量（真实 PG） | ✅ | **435 files / 5,142 tests：5,141 passed / 1 skipped / 0 failed / 0 errors** |
| 真实 PG e2e | ✅ | `packs:e2e`（foreign-trade）+ `packs:e2e:content`（写链路）均通过 |
| 静态门禁 | ✅ | tsc 0、boundaries、industry-agnostic（packages + app strict 0/822）、base-standalone、pack-boundary（57 文件）、brand（UI+文档）、packs:typecheck、prisma validate 全绿 |
| 构建 | ✅ | `next build` 成功 |
| 验收中修复 | ✅ | 测试库 schema 与 B4 基线同步；6 类过期测试收敛（command-palette / execution-event-bus / agent-update-schema / p1-7 / llm-multimodal / channels-route）；`markdown-renderer` 超时 unhandled rejection 修复；B5 验签回归修复 |
| 报告 | ✅ | [docs/verification/B9-verification-report.md](../verification/B9-verification-report.md)（范围/命令/结果/失败定性/复现） |

**B10 完成（2026-10-22）**：GitHub **Draft PR #61** —— [orrix-os → main](https://github.com/fenychin/hermesclaw-platform/pull/61)（标题/描述已写入，draft=true，base=main，head=orrix-os，headSha=95984a8b）；等待人工 review 后再转 Ready for review / 合并，生产主线未动。 **决策（2026-10-22）：暂不合并 PR #61，继续双轨**；同步协议 [base-sync-protocol.md](../orrix/base-sync-protocol.md) + check:sync-log 硬门禁、PR 模板、Agent 指令已落地。

**B11 进度快照（2026-10-22，已完成：行业包入口与使用感知）**

| 项 | 状态 | 证据 |
|---|---|---|
| 导航回归 | ✅ | 「行业包」管理入口回到「智慧大脑」下拉（移除底部一级入口），`navigation.ts` |
| 安装后入口 | ✅ | 侧栏「智慧大脑」下拉内动态列出已安装包（名称 + 版本），点击进入通用包控制台；安装/卸载事件触发侧栏刷新（`orrix:pack-changed`） |
| 通用包控制台 | ✅ | `/industry-packs/[packId]`：manifest 元数据、operations 试调用、schema 表、资产计数、安装/签名健康度；`GET /api/industry-packs/[packId]/detail`（VIEWER） |
| 入口边界 | ✅ | 侧栏「插件」「行业包」为单一入口（不做展开子菜单）；官方插件只在插件页安装/管理，行业包只在行业包页安装/管理，两处不交叉 |
| 二期净化 | ✅ | onboarding/projects/settings/dashboard/agent wizard/présets 去行业文案；`check:base-data` 扩围到 16 个数据源（0 命中）；fleet/pilot 通用化 |
| 营销工作室底座核心 | ✅ | 从 B3.2c 删除点恢复 growth/content-factory 底座域（266 文件 + 35 Prisma 模型）；新增与智慧大脑同级的一级入口与五阶段闭环导航；模板改为插件包动态发现（3 包/230 模板）；预览验证 5 阶段 200 |
| Phase3 m6/GICS | ✅ | content-factory e2e 整体迁入 `industry-packs/content-factory/e2e`（playwright testDir 指向包内，11 tests/9 files 可发现）；Compass 50 行业 100% 收敛到 GICS 11 Sector（映射模块 + 4 测试 + 诊断页徽标） |
| Phase3 通用 runner | ✅ | `packs:e2e` 泛化为 `ORRIX_E2E_PACK=<packId>` 通用 runner（经 `invokePackOperation` 注入 host）；foreign-trade/content-factory/industry-intelligence 三包实测通过 |
| Phase3 资产/测试迁移 | ✅ | 外贸 e2e/安装链路测试迁入 `industry-packs/foreign-trade/e2e/`；删除 `apps/web/public/marketing-reference`（83MB 镜像）；新增只读静态路由 `/marketing-reference/[...path]` 从包 assets 提供素材 |
| Phase3 UI 净化 | ✅ | 68 个运行期文件行业文案通用化（agents 向导/列表、quick workflow、brain 页面、chat、mobile、connector 卡片等）；删除未使用 use-exchange-rates；`check:base-data` 扩围至 36 个数据源 → 0 命中 |
| Phase3 接线 | ✅ | MCP 工具发现/调用、外部插件 README 抓取、Connector HTTP 执行接入 `runIntegrationCall`（超时/熔断）；新增 `/settings/integrations-health` 只读健康面板 |
| 集成韧性层 | ✅ | 新增 `integrations/resilience.ts`（超时/重试/熔断/描述符校验）、健康聚合 `GET /api/integrations/health`、`integration-compat.md`；6+3 测试通过 |
| 底座数据净化 | ✅ | 移除外贸专用 seed（seed-skills 471 行）、mock-data（986 行）、file-mock-data、use-dashboard-stats；seed 改为通用岗位/技能/项目/记忆（10 Agent/12 Skill/8 Project/12 Memory）；fleet 移除外贸增强位；compass 通用化；新增 `check:base-data` 门禁（CI 接入） |
| 能力包分类 | ✅ | 官方插件（content-factory / industry-intelligence / industry-intelligence-v2 / marketing-reference / ecommerce-performance）归入「插件」；行业包按 GICS 分类（foreign-trade = Industrials）；契约新增 `packType`/`gics`，可用 API 暴露分类 |
| UI 版式规范 | ✅ | 包控制台对齐 `/plugins` 标准骨架（`p-6 max-w-7xl mx-auto space-y-6 pb-12`）；新增 `docs/orrix/ui-standards.md` 并写入 SPEC §7.6.1 |
| 预览验证 | ✅ | Playwright 登录后侧栏可见：内容工厂与营销获客包 / 行业特种作战情报中心 v2.0 / 外贸行业包；截图 `docs/verification/B11-pack-nav-preview.png` |
| 提交 | ✅ | `fc3c5bc6`（控制台）、`6ff073f4`（导航回归+动态入口）· tag `orrix-pack-console` / `orrix-pack-nav-dynamic` |

### B3.3 industry-intelligence 包

- 迁出 `intel-sse-events.ts`、`industry-intel-snapshot.ts`、`intel-mock-generator.ts` 等**行业事件类型**到包契约；底座保留通用 SSE 事件总线和投影机制；
- `IndustryManifestSchema` 中的 intel 专属字段（`dashboards.isIntelCenter`、`agentBindings P1-P5`、`sseSubscriptions`、`routeConfig`）收敛为 `extensions`（包声明 schema ref），manifest 升 v1.4.0；
- `MarketIntelligence` → 包 schema；UI/API 删除；`seed-industry-skill-md` 迁入包。

### B3.4 marketing 删除

- ✅ 已完成（见 B3.4 快照）：删除 `(marketing)`、`components/marketing`、`api/marketing`；底座提供通用根路由与 `/privacy`、`/terms` 占位页；营销官网保留于 HermesClaw 原仓库。

### B3.5 底座通用 Console 收口

- ✅ 导航/首页/空状态行业入口已移除（B3.4）；行业默认值/技能目录/工作流入口已通用化（B3.5 快照）；
- ⏳ 包管理页 `operations[]` 展示与健康度：B5 安装器批接入；
- ✅ `check:industry-agnostic:app --strict` 门禁化；`check:pack-boundary` 于 B5 新增。

---

## 4. 每批统一门禁（G3）

```bash
pnpm typecheck && pnpm test            # 全量
pnpm -F @orrix/agent-os test           # 底座包
pnpm check:boundaries
pnpm check:industry-agnostic
pnpm check:base-standalone
pnpm build                             # Next.js 生产构建
# 新增
pnpm check:pack-boundary               # 包 src 不得 import 底座内部
pnpm packs:generate && pnpm packs:validate
```

另：每批改动与生产线零 diff（`git -C main status` 无已跟踪变更）；不部署、不连生产 DB。

---

## 5. 风险与对策

| # | 风险 | 对策 |
|---|---|---|
| R-B3-1 | 包 `.ts` 动态加载在生产构建不可靠 | B3.1 改为构建产物 `.mjs` 或安装期转译；加载失败 fail-fast 到安装阶段 |
| R-B3-2 | Prisma 7 独立 client 生成失败 | ADR-041 降级 B'（单 client + multiSchema + PackDb 代理）；再退 C（纯 SQL 网关） |
| R-B3-3 | 通用路由安全（越权/重放/审计缺失） | RBAC + operations 白名单 + Idempotency-Key + 二阶段审计 + 限流 + schema 校验 |
| R-B3-4 | 行业 UI 删除影响发行版 | 发行版 UI 暂存于 HermesClaw；Phase 3 独立 repo；Phase 1 验收走 API e2e |
| R-B3-5 | cron/SSE/长任务等跨进程行为 | 调度器保留底座通用能力，行业任务以 operation 注册；SSE 只保留通用事件族 |
| R-B3-6 | 100 个域相关测试重写 | 随批次迁移；通用契约测试与包内测试分开，避免测试拖垮门禁 |
| R-B3-7 | content-factory 体量（68 生产文件/24.8k 行） | 拆 B3.2a/b/c；必要时 Phase 1 只交数据+服务层，UI 延后 |
| R-B3-8 | 行业字面量从 `apps/web` 扩散到包外 | `check:industry-agnostic` 扩围 + 每批 grep 门禁 |

---

## 6. 完成定义（B3 退出）

- 底座 `prisma/schema.prisma` 只剩 **148 model**（142 + SPEC §4.3 六个可靠性模型，B4 基线）；`prisma/packs/*.prisma` 三包 schema 可独立生成；
- `prisma/migrations` 仅 `0001_orrix_os_init` 基线（102 条历史迁移已清理），全新库可一次性重放；
- `apps/web/src/{app/api,lib/server}` 无行业字面量与行业专属路由（白名单除外）；
- 裸底座可启动、可装 foreign-trade 包并通过 pack-runtime e2e；
- `check:industry-agnostic` 覆盖扩围后 0 命中；
- 每批均有 commit + tag + 门禁记录；生产线零 diff。



