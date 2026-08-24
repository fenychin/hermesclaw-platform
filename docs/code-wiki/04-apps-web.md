# 04 - apps/web：Next.js 应用程序界面

`apps/web` 是唯一将所有其他封装连接在一起的消费封装。它基于带有 Turbopack 的 Next.js 16 App Router 构建，并公开 Next.js HTTP 接口（UI 页面 + API 路由）、服务器端业务库和集成粘合代码。

> 归档说明：本文档中的封装/import 引用符合 @orrix/agent-os 伞包新架构——`@hermesclaw/event-contracts`、`@hermesclaw/industry-pack-sdk` 等已并入 `@orrix/agent-os`（路径 `packages/event-contracts/` → `packages/agent-os/src/event-contracts/`、`packages/industry-pack-sdk/` → `packages/agent-os/src/sdk/`）。`@hermesclaw/shared-types` 仍为独立包。

源根目录：[apps/web/src](../../apps/web/src/)。

## 目录布局

```
apps/web/src/
  app/                 Next.js App Router (routes + UI pages + API)
    (auth)/            Public auth pages (signin, signup, invite, reset-password)
    (marketing)/       Public marketing surfaces
    (workspace)/       Authenticated workspace pages (chat, brain, settings)
    admin/             Admin console
    api/               HTTP API routes (80+)
    billing/           Billing UI
    invite/            Invite landing UI
    mobile/            Mobile companion UI
    rewards/           Rewards UI
    workspace/         Workspace selection and switch UI
    layout.tsx         Root layout
    providers.tsx      Client Providers (TanStack Query, Zustand, NextAuth)
    globals.css        Tailwind v4 globals
    error.tsx          Root error boundary
    global-error.tsx   Top-level global error boundary
    instrumentation.ts  Auth prewarm helpers (dev mode)
    proxy.ts           Edge proxy
  components/          Shared UI components (shadcn-style)
  config/              Static configuration
  constants/           Static enums and constants
  contexts/            React context providers
  contracts/           Local re-export of @orrix/agent-os/event-contracts
  generated/           Prisma client output (gitignored)
  hooks/               Custom React hooks
  lib/                 Server + client shared library
    api.ts             Fetch client factory
    env.ts             Env loader + required-var validator
    prisma.ts          Singleton Prisma client
    logger.ts          Pino-style logger
    server/            All server-side business logic (90+ services)
    client/            Client utilities
    browser/           Browser-side helpers (cookies, anonymisation)
    models/            Model-side helpers
    industry-pack-sdk/ Local alias mirror of @orrix/agent-os/sdk
  services/            Client-side services (fetch wrappers)
  stores/              Zustand stores
  test/                Cross-cutting test fixtures
  types/               Local type declarations
  views/               Composed view components (page-level)
  workers/             Web workers
```

## 顶级配置文件

- [next.config.ts](../../apps/web/next.config.ts)：Next.js 配置（CSP、图像域等）。
- [instrumentation.ts](../../apps/web/src/instrumentation.ts)：开发模式身份验证预热列表（`/api/auth/session`、`/api/auth/providers`、`/api/auth/csrf`）；请参阅第 9 行的注释块。
- [proxy.ts](../../apps/web/src/proxy.ts)：用于租户路由的边缘式Agent。
- [package.json](../../apps/web/package.json)：脚本+依赖项。
- [vitest.config.ts](../../apps/web/vitest.config.ts)：vitest 配置（内核与 Web 的Workspace项目）。
- [playwright.config.ts](../../apps/web/playwright.config.ts)：e2e 配置。

## 服务器库映射（lib/server）

这是应用程序的核心 - 90 多个服务模块。按关注点分组：

### 域服务

|模块|目的|
|--------|---------|
|Agent执行服务.ts |调度Agent动作；整合政策门|
|Agent治理服务.ts |Agent治理好帮手|
|AgentHarness服务.ts |Agent+Harness交联|
|Agent向导服务.ts |Agent向导创建流程 |
|Agent突变.ts |Agent增删改查 |
|Agent序列化器.ts |为客户Agent数据整形|
|Agent日志.ts |Agent日志写入 |
|Agent-md.ts |加载聊天提示中使用的治理条款 |
|审计.ts | `writeAuditLog`、`createAuditEntry`、`updateAuditEntry` |
|审计-write.ts |用于审计数据库写入的包装器 |

### 工作流和编排|模块|目的|
|--------|---------|
|工作流/运行时引擎.ts |基于DAG的运行时；取代旧版 dag-engine.ts |
|工作流/dag-engine.ts |旧版引擎，已`deprecated` |
|工作流/dag-runner.ts |传统跑步者 |
|工作流/技能执行器.ts |技能节点执行者（LLM编排）|
|工作流/数据写入执行器.ts |数据写入节点执行器 |
|工作流/子工作流-executor.ts |子工作流节点执行器 |
|工作流/scheduler.ts |工作流调度器|
|工作流/utils/topo-sort.ts |统一拓扑排序（`topoSortFlat`、`topoSortLayers`）|
| Orchestrator.ts |多Agent编排（OrchestrationSession + SubAgentTask）|
|任务调度服务.ts |聊天->任务调度集成|
|工作流执行服务.ts |路由运行时引擎的薄包装器 |
|工作流运行starter.ts |启动工作流运行 |
|工作流运行完成服务.ts |完成工作流运行 |
|工作流运行解析器.ts |解析按 id 运行的工作流 |
|ExecutionEvent摄取服务.ts | ExecutionEvent 事实入口 |
|ExecutionSummary服务.ts |ExecutionSummary构建 |
|ExecutionSummary存储.ts |坚持执行总结 |
|执行提案服务.ts |执行提案汇总 |
|执行提案调度服务.ts |将提案发送到运行时 |
|执行提案策略.ts |提案政策门|

### 功能和Connector

|模块|目的|
|--------|---------|
|能力-registry.ts |能力+版本+健康状况（37k行策略）|
|Connector/email-connector.ts | SMTP 出站 (33k) |
|Connector/电子邮件/sync-connector.ts | IMAP 同步 |
|Connector/github-connector.ts | GitHub 适配器 |
|Connector/http-connector.ts |通用 HTTP |
|Connector/代码执行器-connector.ts |代码执行 |
|Connector/openclaw-gateway-connector.ts | OpenClaw 网关 |
|Connector/openclaw-chat-executor.ts | OpenClaw聊天执行器|
|Connector/real-connectors.ts | 13 OAuth/API 密钥Connector |
|Connector/connector-registry.ts | CapabilityRegistry注册|
|Connector/Connector-schema.ts |能力元数据+zod模式|
|聊天Connector服务.ts |聊天界面的Connector |
|Connector自动化.ts |Connector自动化助手|
|Connector突变.ts |Connector增删改查 |
|Connector绑定提案服务.ts |Connector绑定建议|
|Connector设置服务.ts |向导设置 |
|Connector设置执行服务.ts |向导执行 |
|Connector注册表.ts |旧版注册 |
|Connector.ts |Connector立面/调度|

### 项目和 L4 大门|模块|目的|
|--------|---------|
|项目服务.ts |项目增删改查 |
|项目突变.ts |项目 CUD |
|项目上下文服务.ts |项目级上下文（说明、文件、Skill Binding、优先级链接）|
|项目上下文调度程序.ts |用于项目上下文检索的调度程序 |
|项目-helpers.ts |实用|
|Skill Binding-service.ts |特工级Skill Binding（L4 审批门）|
|Skill Binding提案服务.ts |绑定变更提案 |
|技能.ts |技能门面|

### Industry Pack

|模块|目的|
|--------|---|
|Industry Pack装载机.ts |服务器端包安装（55k） |
|行业英特尔服务.ts |行业情报快照|
|研究概况-治理.ts |研究概况生命周期|
|研究档案包源.ts |包源选择器 |

### 记忆、Agent、利用

|模块|目的|
|--------|---------|
|记忆服务.ts |记忆 CRUD + 版本 |
|Memory Policy服务.ts |Memory Policy快照 |
|记忆突变.ts |记忆CUD |
|记忆/Agent记忆服务.ts |每个Agent的记忆 |
|Harness评估.ts |Harness评测入口|
|Harness-llm.ts |利用 LLM 助手 |
|Harness快照.ts |快照创建+恢复|
|Harness提案服务.ts |利用提案 CRUD |
|Harness提案回滚服务.ts |回滚建议|
|手动回滚服务.ts |手动回滚入口点|
|Canary（灰度）.ts |Canary（灰度）生命周期 |
|回滚.ts |回滚服务（32k）|
|提案引擎.ts |提案生成器 |
|Harness/orchestrator.ts |评估协调器（评估信号 -> 提案）|
|Harness/metrics.ts |指标计算|
|Harness/eval-window.ts |评估窗口助手 |
|Harness/report-builder.ts |报告生成器 |
|Harness/harness-rollback.ts |利用回滚助手|
|Harness/Harness规格生成器.ts |规格生成 |

### 审批和回执

|模块|目的|
|--------|---------|
|审批.ts | ApprovalCheckpoint CRUD + 决策 |
| openclaw-approval-gate.ts | OpenClaw 侧审批门 (L3/L4) |
|运行时审批绑定.ts |运行时+审批接线|
|检查自动化gate.ts |内联门检查助手 |
|ActionReceipt服务.ts | ActionReceipt 助手 |
|操作-回执-摄取-service.ts |回执摄入|
|回执-store.ts |回执持久化 |
|运行时事件调度程序.ts |事件调度程序|

### 杂项服务|模块|目的|
|--------|---------|
| llm-provider.ts | Anthropic / DeepSeek / MiniMax 包装器 |
| llm-输出-guard.ts | LLM 输出秘密/PII 保护 |
|输出-guard.ts |输出防护门面 |
|机密输出过滤器.ts |输出机密过滤器 |
|机密提示.ts |保密提示|
|护栏.ts |护栏好帮手|
|模型路由器.ts |Workspace模型路由器|
|意图服务.ts |意图分类|
|会话迁移适配器.ts |会话迁移适配器 |
|运行时池/factory.ts |使用 Prisma 租约商店构建 RuntimePoolManager |
|运行时池/prisma-audit-log-writer.ts |审计日志桥 |
|运行时池管理器的使用租约管理|
|治理-timers.ts |治理计时器助手|
|预算使用.ts |预算使用助手|
|例外/护栏/... |异常定义 |
|异常.ts |常见异常类型 |
|验证器.ts |主体/有效负载验证器 |
| api-handler.ts | API 包装 |
| api-response.ts | API 响应实用程序 |
| api-utils.ts |其他 API 助手 |
|搜索/... |搜索子系统 |

## API 路由图 (lib/app/api)

路由遵循 AGENTS 第 6 条约定。每条路由都是一个瘦网关；繁重的工作位于 `lib/server` 之下。|前缀 |目的|
|--------|---------|
| `/api/health` |活性探针|
| `/api/auth/*` | NextAuth 端点（会话、提供商、csrf、回调）|
| `/api/chat` |聊天流（代表 Hermes-kernel）|
| `/api/agents`，`/api/agent/*` |Agent增删改查 |
| `/api/agents-md` | AGENTS.md 治理端点 |
| `/api/approvals` |审批关卡|
| `/api/artifacts` |神器商店 |
| `/api/audit` |审计日志查询 |
| `/api/billing/*` |计费|
| `/api/brain` |大脑仪表板 |
| `/api/browser/*` |浏览器自动化 |
| `/api/capabilities` |能力登记|
| `/api/circuit-breaker` |断路器状态 |
| `/api/connectors/*` |Connector |
| `/api/conversations` |对话 |
| `/api/cron/*` |预定的工作（见下文）|
| `/api/dashboard` |仪表板 |
| `/api/devices` |设备|
| `/api/diag-env` |环境诊断|
| `/api/email-templates` |电子邮件模板 |
| `/api/error-report` |错误报告 |
| `/api/exchange-rates` |汇率增删改查 |
| `/api/execution-events` | ExecutionEvent 摄取/查询 |
| `/api/execution-proposals` |执行提案 |
| `/api/feedback` |反馈 |
| `/api/fetch-meta` |获取元数据 |
| `/api/files` |档案记录|
| `/api/foreign-trade` |外贸特定端点|
| `/api/governance` |治理端点|
| `/api/harness/*` |Harness评估/建议/Canary（灰度）|
| `/api/hermes` | Hermes内核直接访问|
| `/api/industry-intelligence` |行业情报 |
| `/api/industry-packs/*` |Industry Pack安装/卸载 |
| `/api/inquiries` |查询 |
| `/api/intelligence` |情报|
| `/api/internal` |仅限内部端点（令牌门控）|
| `/api/maintenance` |维修工作 |
| `/api/marketing` |营销|
| `/api/memory` |记忆增删改查 |
| `/api/metrics` |指标|
| `/api/models` |模型路由器管理|
| `/api/openclaw` | OpenClaw 调试/状态 |
| `/api/orchestration` |编排会议 |
| `/api/projects/*` |项目空间|
| `/api/quotations` |行情 |
| `/api/reasoning-traces` |追踪查询 |
| `/api/receipts` |ActionReceipt |
| `/api/recent` |最近的`active`提要 |
| `/api/reports` |报告|
| `/api/research` |研究工作流|
| `/api/rewards` |奖励 |
| `/api/rollbacks/*` |回滚管理 |
| `/api/runtime` |运行时池管理 |
| `/api/schedules` |用户日程 |
| `/api/search` |搜索 |
| `/api/sessions` |会议 |
| `/api/settings` |Workspace设置 |
| `/api/skill-drafts` |技能`draft`|
| `/api/skills` |技能 |
| `/api/supermemory` |超级记忆同步|
| `/api/tasks` |任务 |
| `/api/tools` |工具|
| `/api/v1` | V1稳定API |
| `/api/workflow-runs/*` |工作流运行 |
| `/api/workflows` |工作流目录|
| `/api/workspace` |Workspace信息 |
| `/api/workspaces` |Workspace列表 |

## Cron 路由

预定作业 (Vercel Cron)。每个都是服务层上的薄垫片。|克朗路线 |目的|
|------------|---------|
| `/api/cron/canary-eval` |每 5 分钟评估一次运行的Canary（灰度）；提升或回滚 |
| `/api/cron/capability-health` |每小时刷新一次能力健康指标 |
| `/api/cron/evaluation` |触发Harness评估周期|
| `/api/cron/expire-approvals` |过时的 ApprovalCheckpoints 过期 |
| `/api/cron/expire-leases` |过时的 RuntimeLeases 过期 |
| `/api/cron/intel-heartbeat` |英特尔模拟心跳|
| `/api/cron/invite-email-outbox` |发送排队的邀请电子邮件 |
| `/api/cron/invite-onboarding-outbox` |发送排队的入职电子邮件 |
| `/api/cron/invite-sweep-expiry` |扫一扫过期邀请令牌 |
| `/api/cron/session-dualwrite-check` |验证双写一致性 |
| `/api/cron/tavily-quota-check` | Tavily配额健康检查|
| `/api/cron/user-cron-tick` |用户计划任务 |
| `/api/cron/workflow-timeout` |超时强制执行（无进程内 setTimeout）|

## UI 界面（lib/app）

|集团|页数 |
|--------|--------|
| `(auth)` | `/signin`、`/signup`、`/reset-password`、`/invite/[token]` |
| `(workspace)` | `/[workspace]/chat`、`/[workspace]/agents`、`/[workspace]/brain`、`/[workspace]/projects`、`/[workspace]/settings`、`/[workspace]/marketplace`、`/[workspace]/governance` 等 |
| `admin` | `/admin/*` - 管理控制台|
| `workspace` | `/workspace/[id]` |
| `mobile` |移动伴侣 UI |
| `marketing` |公共营销页面|
| `rewards` | `/rewards` |

## 沙盒

用于测试和隔离执行的独立节点服务器位于 [apps/web/src/lib/server/sandbox/server.ts](../../apps/web/src/lib/server/sandbox/server.ts)。它实现了 `pnpm dev:sandbox` 和沙箱测试工具使用的内部 HTTP API。