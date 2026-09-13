# 02 代码组织与依赖关系（Code Wiki）

> 信息核对时间 2026-09-07，分支 `V3.00.23.00-Beta`。

## 1. 工程底座配置

| 文件 | 内容与要点 |
| --- | --- |
| [package.json](../../package.json) | 根包名 `hermesclaw-platform`（version 3.00.00，与当前发布分支号不必一致）；`packageManager: pnpm@11.5.2`；workspaces 声明 `apps/*`、`packages/*`；根依赖极简（zod + devDeps：turbo/vitest/eslint/dotenv/concurrently/pg/tsx 类） |
| [pnpm-workspace.yaml](../../pnpm-workspace.yaml) | workspaces 同上；网络调优（fetchRetries=12 等）；大量 `overrides` 是 2026-09-05 安全审计批次（semver/brace-expansion/js-yaml/sharp/undici/qs 等锁定修复版）；`allowBuilds` 白名单（prisma/esbuild/sharp/better-sqlite3/@embedded-postgres 等）。注意注释：pnpm 11.5 必须用 `allowBuilds` 布尔映射，勿回退 `onlyBuiltDependencies` |
| [.npmrc](../../.npmrc) | `node-linker=hoisted`（扁平化 node_modules，embedded-postgres 二进制等依赖 hoisted 路径，见 start-db.ts 的 PG_CTL 路径） |
| [turbo.json](../../turbo.json) | tasks：`build`（依赖 `^build`，缓存 .next/** dist/**）、`dev`（persistent、不缓存）、`lint`、`test`（依赖 `^build`）、`typecheck`（依赖 `^build`） |
| [vitest.config.ts](../../vitest.config.ts) | vitest 以两个 project 聚合：`apps/web/vitest.config.ts`、`packages/agent-os/vitest.config.ts`；alias：`@` -> `apps/web/src`、next-auth 相关 |

## 2. Workspace 成员与依赖

### 2.1 成员清单

| 包 | 位置 | 名称/版本 | 发布性 | 说明 |
| --- | --- | --- | --- | --- |
| web | [apps/web/package.json](../../apps/web/package.json) | `@hermesclaw/web` 3.00.00 | private | 唯一 Next.js 应用（pnpm 工程内）。apps 下另三个目录 research-service / vision-ocr-service / hermes-bridge 无 package.json，是 Python 子服务，不进 pnpm workspace |
| agent-os | [packages/agent-os/package.json](../../packages/agent-os/package.json) | `@orrix/agent-os` 0.1.0 | `private: false`（可发布） | 伞包统一发布包：`kernel / sdk / adapter / event-contracts / runtime-pool` |
| shared-types | [packages/shared-types/package.json](../../packages/shared-types/package.json) | `@hermesclaw/shared-types` 0.1.0 | private | 极小的共享类型包 |

### 2.2 依赖关系

- `@hermesclaw/web` 依赖：`@orrix/agent-os: workspace:*`、`@hermesclaw/shared-types: workspace:*`
  （见 [apps/web/package.json](../../apps/web/package.json)）。
- `@orrix/agent-os`：deps = playwright-core / yaml / zod；**peerDeps（均 optional）** = patchright /
  playwright-extra / playwright-extra-plugin-stealth；**禁止依赖任何 `@hermesclaw/*` 私有包**
  （CI 有「伞包自包含」检查，cd packages/agent-os 校验 deps 前缀）。构建 tsup（多入口 dist），
  测试 vitest（[packages/agent-os/vitest.config.ts](../../packages/agent-os/vitest.config.ts)，
  包自引用 + alias 到 src）。
- `@hermesclaw/shared-types`：零依赖，tsup 构建 dist。
- agent-os 多入口 `exports`：`.` / `./event-contracts` / `./kernel` / `./sdk` / `./adapter` /
  `./adapter/browser` / `./kernel/policy` / `./kernel/orchestration` / `./runtime-pool`；
  web 侧按子入口 import（如 `import { createSseResponse } from "@orrix/agent-os/kernel"`，
  `loadIndustryPrompt from "@orrix/agent-os/sdk"`，`emitEvent from "@orrix/agent-os/adapter"`）。
- 顶层约束（next.config.ts `serverExternalPackages` + webpack externals）：`@orrix/agent-os`、
  `@prisma/client`、`@prisma/adapter-pg`、`pg`、playwright(-core)、chromium-bidi、bcryptjs、
  undici、ali-oss 等全部服务端外部化，客户端 bundle 禁打包 node 生态。

## 3. 根脚本 -> turbo/vitest 映射

| 根脚本 | 实际执行 | 说明 |
| --- | --- | --- |
| `pnpm dev` | `turbo dev` | 透传到各包 dev；web = `next dev`（Turbopack） |
| `pnpm dev:sandbox` | `tsx --tsconfig tsconfig.sandbox.json src/lib/server/sandbox/server.ts`（cd apps/web） | 沙盒服务 |
| `pnpm dev:research` | `pwsh -File apps/research-service/run.ps1` | Python 研究服务 |
| `pnpm dev:all` | concurrently 起 web/sandbox/research 三进程 | 本地全家桶 |
| `pnpm build` | `turbo build` | 先 build workspace 依赖（^build）再 next build；NODE_ENV=production 时 next build 类型检查严格（next.config `ignoreBuildErrors`） |
| `pnpm lint` | `turbo lint` | web = eslint；另有 `lint:domains` = `eslint packages`（三域边界检查之一） |
| `pnpm test` | `turbo run test` | 落到各包 vitest；web 项目名 `@hermesclaw/web`（jsdom + setup 文件 + 30s 超时，见 [apps/web/vitest.config.ts](../../apps/web/vitest.config.ts)），agent-os 项目名 `@orrix/agent-os`（node 环境） |
| `pnpm typecheck` | `turbo run typecheck` | web/agent-os/shared-types 各自 `tsc --noEmit` |
| `pnpm test:kernel` | `vitest run --project '@orrix/agent-os'` | 只跑 agent-os |
| `pnpm test:e2e` | `vitest run --project '@hermesclaw/web' --reporter=verbose` | web 全域（含 e2e 目录测试） |
| `pnpm test:smoke` | vitest 单文件 `foreign-trade-smoke.test.ts` | 外贸冒烟 |
| `pnpm test:boundary` | web 项目内 `-t "boundary\|..."` | 边界/跨租户测试 |
| `check:boundaries` | `pnpm -w lint:domains`（eslint packages 通过） | 三域边界红线 |
| `check:industry-agnostic` | `node scripts/industry-agnostic-check.mjs` | 底座无行业硬编码 |
| `check:base-standalone` | `node scripts/base-standalone-check.mjs` | agent-os 可独立打包 |
| `check:brand` | `node scripts/brand-leak-check.mjs` | 品牌词泄漏检查 |
| `review:export*` | tools/export-review-bundle | 导出 code review 包 |
| `perf:baseline` / `perf:report` | tsx scripts/perf/*.ts | 性能基线 |

web 自身另有脚本：`start-db/stop-db`（embedded-postgres）、`db:generate`（= `prisma generate
--schema=../../prisma/schema.prisma`，postinstall 同款）、`seed:*`（prisma 目录下 seed）、
`test:ui / test:coverage`、`e2e:projection*`（Playwright）等，见 [apps/web/package.json](../../apps/web/package.json)。

## 4. 目录规范与边界红线（标题级引用）

- CLAUDE.md §3.2 目录边界（monorepo 模式）核心条款：
  1) `src/app/` 不得含业务规则，数据取 `lib/server/*`、类型取契约包；
  2) kernel/adapter 纯逻辑层零 Prisma/Next 依赖，外部依赖走 `*Deps` DI；
  3) `lib/server/` 与内核之间禁跨域直接 import 私有实现；
  4) 契约包不得反向依赖 server/kernel/adapter；
  5) industry-pack-sdk 只放装载校验、具体行业逻辑落在 `industry-packs/<pack-id>/`；
  6) pack 不得侵入核心，只经 SDK 注入点通信；
  7) 任何 kernel/server 内的 `industryId` 字面量（如 "foreign-trade"）都是 anti-pattern。
- AGENTS.md 第八章：前端三域 Store 隔离防线（8.1 前端状态机划分；8.2 `/brain` 边界隔离）。
- AGENTS.md 第十章：Monorepo 包构建与依赖更新约定（10.1 包导出变更必须重新构建；
  10.2 包构建后必须重启 dev server；10.3 包消费方禁止跨 dist 反向引用源码）。
- AGENTS.md 第十二章 12.6 跨层引用的物理约束；第十二章 UIRR 上游接口优先审查制度。
- CI 把上述红线固化为 job（`pnpm check:boundaries` + `check:industry-agnostic` +
  `check:base-standalone` + agent-os 自包含脚本），见 [ci.yml](../../.github/workflows/ci.yml)。

## 5. agent-os 伞包现状（如实描述）

- **它是什么**：将原五个 `@hermesclaw/*` 底座包源码合并的单一可发布作用域包
  （[packages/agent-os/README.md](../../packages/agent-os/README.md) 有对照表：
  event-contracts / hermes-kernel / industry-pack-sdk / openclaw-adapter / hermes-runtime-pool ->
  agent-os 的 event-contracts / kernel / sdk / adapter / runtime-pool）。
- **已有什么**：`src/` 下五个子模块均有真实代码与测试（如 kernel/handlers、kernel/harness、
  kernel/policy、kernel/memory、kernel/search、kernel/research、kernel/orchestration、
  runtime-pool/process-provisioner、event-contracts 数十个契约文件、sdk/pack-runtime-mounter、
  manifest-compiler、scenario-pack-loader、skill-validator 等）；`src/adapter|kernel|sdk` 目录内
  仍残留 `.gitkeep` 与 `mock.ts` 等早期骨架产物（初建占位，未清理）；agent-os 有自己的
  vitest 项目与 tsup 构建，CI 验证其自包含与可独立打包。
- **未来拆分预期（未完成，勿当已实现）**：agent-os 说明与出口（subpath exports）暗示后续可能
  按子入口拆分/单独发布或对外部公开部分入口；同时 apps/web 内仍保留同名旧目录
  （`src/lib/server/adapters/{hermes,openclaw}`、`src/lib/industry-pack-sdk`）作为集成/历史代码，
  两处「同名不同源」尚未完成收敛——改动涉及底座类型/导出时，需同步确认消费方走的是
  agent-os 子入口还是 web 内旧路径（AGENTS 第十章「包导出变更必须重建」红线）。
- 使用者注意：web 运行时主链路已 import agent-os 子入口（chat-route-service.ts 等），
  直接改 `packages/agent-os/src/**` 的导出会影响 web，需 `pnpm build` 重建 dist 后再起 dev。

## 6. 相关章节（Code Wiki 导航）

- [README.md](./README.md) - Code Wiki 入口与总索引
- [00-overview](./00-overview.md) - 产品定位与总体概览
- [01-architecture](./01-architecture.md) - 整体架构与三域
- [02-monorepo](./02-monorepo.md) - 代码组织与依赖（本篇）
- [03-database](./03-database.md) - 数据模型总览
- [04-frontend](./04-frontend.md) - 前端与渲染
- [05-api-server](./05-api-server.md) - API 服务层
- [06-agents-governance](./06-agents-governance.md) - Agent 与治理
- [07-chat-search-memory](./07-chat-search-memory.md) - 对话/搜索/记忆
- [08-connectors-channels](./08-connectors-channels.md) - 连接器与渠道
- [09-growth-packs-plugins](./09-growth-packs-plugins.md) - 增长/行业包/外部技能
- [10-sidecars](./10-sidecars.md) - 运行时池与边车
- [11-run-deploy](./11-run-deploy.md) - 运行与部署
