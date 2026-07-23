# 02 - Monorepo：Workspace、包和依赖关系图

该文件描述了 pnpm Workspace布局和跨包依赖规则。它是代码所在位置以及哪个包可以导入哪个的规范参考。

## Workspace配置

- 根：[package.json](../../package.json)。Workspace包声明为 `apps/*` 和 `packages/*`。
- 锁定文件：[pnpm-lock.yaml](../../pnpm-lock.yaml)。
- Turbo 管道：[turbo.json](../../turbo.json)。管道任务仅限于 `build`、`dev`、`lint`、`test`（通过 `turbo.json` 每个包各一个）。
- Workspace YAML：[pnpm-workspace.yaml](../../pnpm-workspace.yaml)。列出允许的构建目标（`@embedded-postgres/darwin-x64`、`@prisma/engines`、`better-sqlite3`、`prisma` 等）。

## 顶级树

```
HermesClaw-v3/
  apps/
    web/                       @hermesclaw/web v3.00.00 (Next.js 16)
    research-service/          Python FastAPI microservice
  packages/
    event-contracts/           @hermesclaw/event-contracts (Zod schemas)
    hermes-kernel/             @hermesclaw/hermes-kernel v0.1.0
    hermes-runtime-pool/       @hermesclaw/hermes-runtime-pool v0.1.0 (M2 MVP)
    industry-pack-sdk/         @hermesclaw/industry-pack-sdk
    openclaw-adapter/          @hermesclaw/openclaw-adapter v0.2.0
    shared-types/              @hermesclaw/shared-types
  industry-packs/
    foreign-trade/             v1.2.0 (YAML + handler sources)
    industry-intelligence-v2/  v2.0.0 (declarative YAML only)
  prisma/                      Schema + seeds + migrations
```

来源：`pnpm-workspace.yaml`、`package.json#workspaces`，各包的 `package.json`。

## 依赖方向（仅限自上而下）

```
                       apps/web  (the only consumer of everything below)
                           |
        +------------------+------------------+------------------+
        v                  v                  v                  v
  hermes-kernel    openclaw-adapter   hermes-runtime-pool  industry-pack-sdk
        |                  |                  |                  |
        +--------+---------+--------+---------+--------+---------+
                          v                  v
                  event-contracts      shared-types
```

规则（由 lint 配置和 AGENTS §1.3 / 2.x 强制执行）：

- `@hermesclaw/hermes-kernel` 不得导入 `@hermesclaw/openclaw-adapter`。通信由 `@hermesclaw/event-contracts` 介导。
 `@hermesclaw/openclaw-adapter` 不得包含 React / Next / 前端 UI 依赖项（它是仅服务器包）。
- `@hermesclaw/hermes-runtime-pool` 不得导入 Hermes 认知业务逻辑或直接调用 OpenClaw 适配器。来源：[packages/hermes-runtime-pool/src/index.ts](../../packages/hermes-runtime-pool/src/index.ts) 和 `runtime-pool-manager.ts:30-50` 评论。
- `@hermesclaw/industry-pack-sdk` 不得导入内部 `src/lib/server/*`。它与文件系统和 `@hermesclaw/event-contracts` 通信。
- `@hermesclaw/event-contracts` 不得导入任何应用程序代码或 `@/` 别名。
- `apps/web` 是唯一将封装连接在一起的消费者。

## 逐包卡

### @hermesclaw/事件合同

- 目的：跨域 Zod 模式和推断类型。
- 条目：[packages/event-contracts/src/index.ts](../../packages/event-contracts/src/index.ts)。
- 值得注意的文件：shared.ts、runtime-pool.ts、capability-registration.ts、connector-lease.ts、 human-approval-checkpoint.ts、execution-event.ts、task-envelope.ts、harness-bundle.ts、harness-proposal.ts。
- 版本：根据需要按合同增加；在 [CHANGELOG.md](../../packages/event-contracts/CHANGELOG.md) 中跟踪。

### @hermesclaw/hermes-kernel

- 用途：控制内核纯逻辑库（顶层无 Next/无 Prisma；通过 `*Deps` 使用 DI）。
- 条目：[packages/hermes-kernel/src/index.ts](../../packages/hermes-kernel/src/index.ts)。
- 子区域：`orchestration/`、`memory/`、`policy/`、`harness/`、`handlers/`、`budget/`、`search/`、`research/`。
- 顶级公共界面：`checkPolicy`、`enforceBoundary`、`enforceAutomationGate`、`parseIntent`、`orchestrate`、`createTaskEnvelope`，以及 12 个处理程序（聊天、任务、浏览器、仪表板、大脑、Harness、报告、工作流、Workspace、Agent、Connector、协调器）。
- 构建：`tsup` 至 `dist/index.{js,mjs,d.ts}`，具有 `./memory`、`./orchestration`、`./harness`、`./policy`、`./handlers`、`./handlers/chat-handler` 的子路径导出。

### @hermesclaw/openclaw-适配器- 用途：OpenClaw执行运行时适配器；将 Hermes 生成的 `TaskEnvelope` 转化为实际的副作用。
- 条目：[packages/openclaw-adapter/src/index.ts](../../packages/openclaw-adapter/src/index.ts)。
- 子区域：`executor/`、`channel/`、`gateway/`、`browser/`、`event-stream/`、`client/`、`artifacts/`。
- 顶级导出：`createOpenClawAdapter`、`FeishuChannelAdapter`、`WecomChannelAdapter`、`OpenClawHttpClient`、`createGatewayClient`、`executeApprovedProposal`、`validateLease`、`publishExecutionEvent`、 `publishActionReceipt`、`searchWeb`（塔维利）。
- 构建：`tsup`，具有 `./gateway`、`./executor`、`./browser`、`./browser/engines` 的子路径导出。
- 对等依赖项：`playwright-extra`、`playwright-extra-plugin-stealth`、`patchright` - 全部可选。

### @hermesclaw/hermes-runtime-pool

- 目的：管理 Hermes Runtime 实例租约生命周期（独占/粘性/短暂）。
- 条目：[packages/hermes-runtime-pool/src/index.ts](../../packages/hermes-runtime-pool/src/index.ts)。
- 组件：`RuntimePoolManager`、`InMemoryLeaseStore`、`HeartbeatMonitor`、`InMemoryMockProvisioner`、`ProcessProvisioner` (M5+)、`RuntimeIncidentMonitor`、`routeFallback`、`FallBackProviderRouter`。
- 状态：M2 MVP 仅在记忆中。生产级分布式租约店登陆M9。
- 审计：每个 `RuntimeLease` 生命周期事件都必须通过注入的 `AuditLogWriter` 写入 AuditLog（`runtime.lease.requested`、`runtime.session.opened` 等）。

### @hermesclaw/industry-pack-sdk

- 目的：加载并验证Industry Pack资产（清单、工作流、技能、仪表板、评估规则、提示）。
- 条目：[packages/industry-pack-sdk/src/index.ts](../../packages/industry-pack-sdk/src/index.ts)。
- 值得注意的文件：`loader.ts`、`manifest-compiler.ts`、`scenario-pack-loader.ts`、`schemas.ts`、`skill-validator.ts`、`output-extractors.ts`、`critical-action-registry.ts`。
- 由：`apps/web` 和 `industry-packs/*/manifest.yaml` 验证器使用。

### @hermesclaw/共享类型

- 目的：跨包重用的小型枚举/联合包（Workspace角色、公共事件负载位）。
- 条目：`src/index.ts`。
- 谨慎使用：更喜欢为新模式扩展 `@hermesclaw/event-contracts`。

## apps/web组合

`apps/web/package.json` 将所有六个包声明为Workspace依赖项：

```
"@hermesclaw/event-contracts":  "workspace:*",
"@hermesclaw/hermes-kernel":    "workspace:*",
"@hermesclaw/hermes-runtime-pool": "workspace:*",
"@hermesclaw/industry-pack-sdk": "workspace:*",
"@hermesclaw/openclaw-adapter": "workspace:*",
"@hermesclaw/shared-types":     "workspace:*",
```

它还引脚供应商库：`next 16.2.7`、`react 19.2.4`、`prisma 7.8.x`、`next-auth 5.0.0-beta.31`、`@anthropic-ai/sdk`、`zustand 5`、`@tanstack/react-query 5`、`framer-motion 12`、 `recharts 3`、`tailwindcss 4`、`@base-ui/react`。

来源：[apps/web/package.json](../../apps/web/package.json)。

## 循环依赖监视列表

上述域边界由 `apps/web/eslint.config.mjs` 和 `packages/*/.eslintrc.json` 中的 ESLint 配置强制实施。通过提取子处理程序解决了几个历史周期（例如，从 `app/api/chat/route.ts` 中提取聊天处理程序以删除通过 Next.js 运行时的导入）。请参阅 [TECH_DEBT.md](../../TECH_DEBT.md) 和 grep `// extracted from` 移动文件中的注释。

## 构建和测试矩阵

```
pnpm dev               -> turbo dev; runs every package's `dev` task
pnpm build             -> turbo build
pnpm lint              -> turbo lint
pnpm test              -> turbo run test
pnpm test:kernel       -> vitest run --project @hermesclaw/hermes-kernel
pnpm test:e2e          -> vitest run --project @hermesclaw/web
pnpm test:boundary     -> e2e tests filtered by name pattern "boundary"
pnpm seed:auto-workflow -> scripts/seed-auto-workflow.ts
pnpm review:export     -> tools/export-review-bundle (code review bundle)
```

来源：[package.json](../../package.json)。