# 00 - 项目概述

HermesClaw-v3 是 HermesClaw 平台的第三次主要迭代。该文件是一站式概述：定义、技术堆栈、文档索引和三域架构的快速参考。

## 一句话定义

HermesClaw-v3是一款面向中小企业的AI数字化员工操作系统。它不是“Hermes Agent 和 OpenClaw 的包装”，而是由以下组成的三域产品：

|领域 |名称 |职责|
|--------|------|----------------|
|控制内核| Hermes控制内核|意图理解、规划、记忆、编排、策略、治理、演化 |
|执行运行时 | OpenClaw 执行运行时 |多通道会话、Connector操作、设备协作、现场数据捕获、事件摄取 |
|行业插件层|Industry Pack层|模板、角色技能、知识包、工作流模板、KPI 模型、Connector映射 |

来源：[AGENTS.md sec 1.1](../../AGENTS.md)。

## 技术堆栈

|层|技术 |
|--------|------------|
|框架| Next.js 16.2.7（App Router + Turbopack）|
|UI| React 19.2.4、Tailwind CSS 4、Zustand 5、@base-ui/react、Framer Motion 12 |
|数据获取| TanStack Query 5，自定义 SSE 解析器 |
|后端| Next.js API 路由、Prisma 7.8.x ORM、PostgreSQL |
|授权 | NextAuth.js v5 (JWT + OAuth) + @auth/prisma-adapter |
|AI / LLM | Anthropic Claude SDK、DeepSeek、Vercel AI SDK、Tavily Web Search |
|可视化| Three.js (3D)，Recharts 3 |
|包管理器 | pnpm 11.5.2 + Turborepo |
|测试| Vitest 4，Testing Library，Supertest，Playwright |
|部署| Docker Compose、Vercel、阿里云 ECS |
|浏览器自动化 | playwright-core（必选）、patchright / playwright-extra-stealth（可选 peer 依赖）|

事实依据：[apps/web/package.json](../../apps/web/package.json)、[package.json](../../package.json)。

## 顶级目录骨架

```
HermesClaw-v3/
  apps/                      - Applications
    web/                     - Next.js main app (@hermesclaw/web v3.00.00)
    research-service/        - Python FastAPI research microservice
  packages/                  - Shared libraries
    event-contracts/         - Cross-domain Zod schemas (33 files)
    hermes-kernel/           - Hermes control kernel + 12 handlers
    hermes-runtime-pool/     - Runtime pool (v3.43, M2 MVP)
    industry-pack-sdk/       - Industry pack loader SDK
    openclaw-adapter/        - OpenClaw adapter (executor + channels + gateway)
    shared-types/            - Shared TypeScript types
  industry-packs/            - Industry pack assets (declarative YAML + handler sources)
    foreign-trade/           - v1.2.0
    industry-intelligence-v2/ - v2.0.0
  prisma/                    - Database schema + 13 seed scripts + migrations
  docker/                    - Docker deployment config
  docs/                      - Project docs (this wiki lives here)
  scripts/                   - Operational scripts
  tests/                     - Cross-package integration tests
  tools/                     - Tooling (e.g. review-bundle export)
  AGENTS.md                  - Meta governance (supreme)
  CLAUDE.md                  - Engineering specification
  README.md                  - Top-level readme
  CODE_WIKI.md               - Legacy single-file code wiki (kept for reference)
  package.json               - Workspace root
  pnpm-workspace.yaml        - pnpm workspace
  turbo.json                 - Turborepo config
```

## 治理文件索引

|文件|路径|目的|
|----------|------|---------|
|AGENTS.md | [AGENTS.md](../../AGENTS.md) |最高治理：系统边界、三域原则、运行时合约、审计、Canary（灰度） |
|SOUL.md | [SOUL.md](../../SOUL.md) | Hermes Agent 角色与用户交互规则 |
|CLAUDE.md | [CLAUDE.md](../../CLAUDE.md) |工程约定：技术栈、目录结构、代码风格、版本演变 |
|PRD | [prd.md](../../prd.md) / [prd2.0.md](../../prd2.0.md) |产品要求|
| API 2.0 | [API2.0.md](../../API2.0.md) | API版本控制规范|
|技术债务| [TECH_DEBT.md](../../TECH_DEBT.md) |技术债务登记册 |
|路由约定| [apps/web/src/app/api/ROUTE_CONVENTION.md](../../apps/web/src/app/api/ROUTE_CONVENTION.md) | API路由规则（瘦网关，每条路由最多40行）|
| HermesClaw 能力会话/运行时合约 | [hermesclaw_capability_session_runtime_contract.md](../../hermesclaw_capability_session_runtime_contract.md) |能力和运行时会话契约 (34KB) |

## 三域边界（高层概览）

1. Hermes Control Kernel：拥有意图解释、工作流生成与编排、记忆管理、模型路由、Harness 评估/提案/审批/回滚、审计真相源，以及 Agent Policy 的最终解释权。
2. OpenClaw执行运行时：拥有通道/设备/Connector在线状态、现场执行上下文、任务执行过程状态、动作接收/ExecutionEvent事实入口以及本地/移动Agent缓冲。
3、Industry Pack层：是一个插件层，不是分散的业务代码。每个包必须通过标准清单安装，并通过公共运行时模式仅注入列出的资产。

Industry Pack 无法修改 Hermes 核心治理/执行顺序、OpenClaw 核心事件协议/网关配置、RBAC 机制、租户边界或审批门。

## 版本状态（截至 2026-07-23）

- 顶级包：`hermesclaw-v2` Workspace位于 v3.00.00（注意：即使目录是 v3，包名称仍然是 v2）。
- 底座伞包：`@orrix/agent-os`（Phase 5 合并原 `@hermesclaw/event-contracts`、`hermes-kernel`、`industry-pack-sdk`、`openclaw-adapter`、`hermes-runtime-pool` 五个包，含 event-contracts/kernel/sdk/adapter/runtime-pool 多入口）。
- Hermes 内核：`@orrix/agent-os/kernel`（原 `@hermesclaw/hermes-kernel` v0.1.0）。
- 运行时池：`@orrix/agent-os/runtime-pool`（原 `@hermesclaw/hermes-runtime-pool` v0.1.0，M2 MVP 已完成）。
- Edge 执行层适配器：`@orrix/agent-os/adapter`（原 `@hermesclaw/openclaw-adapter` v0.2.0）。
- AGENTS.md：V3.44.04-dev。
- Industry Pack：
  - `foreign-trade` v1.2.0。
  - `industry-intelligence-v2` v2.0.0。

## 常见任务

最常见操作的快速参考，请参阅 [17-runtime.md](./17-runtime.md) 了解详细信息。

- 本地开发：`pnpm install`，然后 `pnpm dev`（Next.js + Turbopack）。
- 类型检查：`pnpm exec tsc --noEmit`。
- 棉绒：`pnpm lint`。
- 测试：`pnpm test`。
- 迁移：`pnpm db:generate`。
- 评论包：`pnpm review:export`。
