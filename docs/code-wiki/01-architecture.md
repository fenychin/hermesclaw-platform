# 01 整体架构与三域落地（Code Wiki）

> 信息核对时间 2026-09-07，分支 `V3.00.23.00-Beta`。
> 先读规范（AGENTS.md / CLAUDE.md），再对照真实代码目录，最后给运行时拓扑与端到端主流程。

## 1. 权威规范骨架（只列章节标题与要点，不展开）

### 1.1 AGENTS.md（[链接](../../AGENTS.md)，最高规则，约 74KB，勿整读）

- 第一章 系统重新定义：1.1 一句话定义（三大运行域）；1.2 三域原则（Hermes 不常驻执行 /
  OpenClaw 无最终治理权 / Pack 不侵入核心 / 可装载可回滚 / 高风险过门禁）；
  1.3 AI-First 再定义（AI 完成 规划-执行-反馈-评估-提案，人类负责 边界-审批-复盘-追责）。
- 第二章 三域架构与所有权：2.1 Hermes Control Kernel 所有权（Intent/Workflow/Memory/Model
  Router/Harness 治理/Policy 最终解释/Audit 真相源）；2.2 OpenClaw Execution Runtime 所有权
  （渠道设备在线路由/现场上下文/执行过程状态/回执与事件回传/事件缓冲）；2.3 Industry Pack Layer
  注入面（Agent/Workflow/Skill/Knowledge/Connector Mapping/Dashboard/Eval Rules/Domain KPI）。
- 第三章 运行时契约（Runtime Contracts）：3.1 核心契约对象（TaskEnvelope / ExecutionEvent /
  ActionReceipt / ExecutionSummary / CapabilityRegistration / ConnectorLease /
  HumanApprovalCheckpoint），并含 3.1.1 Capability Registry 实现、3.2.1 Industry Pack Loader v2
  实现；3.2 任务真相（Hermes）与执行真相（OpenClaw）分离；3.3 必备字段最小集；3.4 幂等与补偿；
  3.5 实现状态补充约定；3.6 Hermes Runtime Pool。
- 第四章 Harness Runtime 定义：4.1 Harness 不是 Prompt；4.2 可进化对象边界；4.3 版本与灰度
  （4.3.1 快照实现 / 4.4.1 Canary 实现 / 4.5.1 回滚实现 / 4.6.1 Multi-Agent Orchestration +
  Workflow Runtime 实现）。
- 第五章 动态进化机制：进化闭环、Level 与 Automation 分离、评估输入、提案输出。
- 第八章 前端架构与三域 Store 隔离防线约定（8.1 前端状态机划分 / 8.2 `/brain` 边界隔离）。
- 第十章 Monorepo 包构建约定（10.1-10.3）；第十二章 上游接口优先审查（UIRR）；第十三章 生产部署与蓝绿运维硬约束（详见 [11-run-deploy](./11-run-deploy.md)）。

### 1.2 CLAUDE.md §3 仓库结构（[链接](../../CLAUDE.md)）

- 3.1 当前阶段（v3.x）：pnpm monorepo（含一张「物理目录-等价角色」对照表，见 02 篇引用）；
- 3.2 目录边界（monorepo 模式）：`app/` 不持有业务规则、kernel/adapter 纯逻辑零 Prisma/Next 依赖
  且经 `*Deps` DI、server 层经契约通信禁跨域 import、event-contracts 不得反向依赖、
  industry-pack-sdk 不写行业实现、pack 不侵入核心、禁 `industryId` 字面量；
- 3.3 拆分完成状态（v3.x）：宣称 6 步拆分完成并稳定为
  `apps/web + packages/{hermes-kernel,openclaw-adapter,event-contracts,industry-pack-sdk} +
  industry-packs + prisma`——注意这是「目标态描述」，物理目录与最新实际不一致（见下节）。

## 2. 三域落地的真实代码现状（对照实际目录）

说明：规范里的理想结构（CLAUDE §3.3）与仓库物理现状有偏移，下面以实测为准。

| 域 | 规范归属 | 实测代码位置 |
| --- | --- | --- |
| Hermes Control Kernel | `packages/hermes-kernel` | 已并入 [packages/agent-os/src/kernel/](../../packages/agent-os/src/kernel/)（handlers/harness/policy/budget/orchestration/memory/search/research/…），apps/web 侧集成实现仍在 [apps/web/src/lib/server/](../../apps/web/src/lib/server/)（harness-eval.ts、proposal-engine.ts、harness-proposal-service.ts、canary.ts、rollback.ts、intent-service.ts、task-dispatch-service.ts 等） |
| OpenClaw Execution Runtime | `packages/openclaw-adapter` | 已并入 [packages/agent-os/src/adapter/](../../packages/agent-os/src/adapter/) 与 runtime-pool；apps/web 侧旧目录 [apps/web/src/lib/server/adapters/openclaw/](../../apps/web/src/lib/server/adapters/openclaw/)（gateway-ws-client、gateway-client、execution-bus、execution-event-adapter、device-pairing、channel-config、cron-adapter、mock）仍存在 |
| Hermes API 适配 | - | [apps/web/src/lib/server/adapters/hermes/](../../apps/web/src/lib/server/adapters/hermes/)（client、session-adapter、memory-adapter、supermemory-adapter、mcp-client、skill-invoke、prompt-assembler、mock、degradation-audit）；dev 走 mock、生产可选真实 HTTP（compose 中 `HERMES_API_URL` 指向 hermes-bridge） |
| Industry Pack Layer | `packages/industry-pack-sdk` | 双份存在：apps/web 内 [apps/web/src/lib/industry-pack-sdk/](../../apps/web/src/lib/industry-pack-sdk/)（schemas/loader/legacy-mapper/index）与 [packages/agent-os/src/sdk/](../../packages/agent-os/src/sdk/)；加载器服务 [apps/web/src/lib/server/industry-pack-loader.ts](../../apps/web/src/lib/server/industry-pack-loader.ts)；包资产在 [industry-packs/](../../industry-packs/) |
| 事件契约 | `packages/event-contracts` | [packages/agent-os/src/event-contracts/](../../packages/agent-os/src/event-contracts/)（数十个 Zod schema 文件，含 shared.ts / schema-registry.ts 版本兼容） |
| 运行时池 | `packages/hermes-runtime-pool` | [packages/agent-os/src/runtime-pool/](../../packages/agent-os/src/runtime-pool/)（runtime-pool-manager、process-provisioner、heartbeat-monitor、in-memory-lease-store、ports、mock-provisioner、fallback-provider-router）+ 相关 Prisma 表（见 03 篇） |
| 共享类型 | - | [packages/shared-types/](../../packages/shared-types/)（`@hermesclaw/shared-types`，session 等少量类型） |

关键判断（如实陈述）：

1. `packages/agent-os` 与 `packages/shared-types` **不是空骨架**。agent-os 的
   `src/adapter`、`src/kernel`、`src/sdk` 目录里仍保留初建时的 `.gitkeep` 占位（[核实存在]），
   `src/adapter/mock.ts`、`adapters/hermes/mock.ts`、`adapters/openclaw/mock.ts` 也真实存在——
   但 kernel/event-contracts/runtime-pool/sdk 下已迁入大量真实实现（数百个文件，含测试）。
2. 因此三域代码目前处于**迁移中间态**：真相源正从 `apps/web/src/lib/server/…`（含同名
   adapters 子目录、industry-pack-sdk）收敛到 `@orrix/agent-os` 伞包的对应子入口
   （`/kernel /sdk /adapter /event-contracts /runtime-pool`），apps/web 运行时已大量直接 import
   `@orrix/agent-os`（chat 主链路即 `import { createSseResponse } from "@orrix/agent-os/kernel"`）。
   规范文档（CLAUDE §3.3）描述的是收敛完成后的目标态，物理目录尚未完全对齐。
3. `apps/web/src/lib/server/` 仍是「集成层主战场」：151 个顶层服务文件 + `adapters/`、`chat/`、
   `search/`、`research/`、`workflow/`、`invite/`、`sandbox/`、`context-security/`、`utils/` 等
   子目录，是对话、任务、工作流、治理、搜索研究等逻辑与 Prisma/HTTP 的胶水层。

## 3. 运行时拓扑

### 3.1 生产拓扑（AGENTS.md 第十三章 13.1，关键细节见 11 篇）

```
用户浏览器
   |  DNS -> os.acadai.cn
   v
129.204.7.198（腾讯云·宝塔反向代理）
   |  虚拟主机 os.acadai.cn -> proxy_pass http://139.224.245.136:3000
   v
139.224.245.136（HermesClaw 生产机）
   |-- Nginx router-3000.conf 监听 0.0.0.0:3000
   |     + upstream app_pool (primary=活跃色 backup=回滚色)
   |     + /api/schedules、/api/notification-channels 两个硬编码 location（切流三件套）
   |-- Docker app-blue   127.0.0.1:3002:3000   （候选色）
   |-- Docker app-green  127.0.0.1:3001:3000   （活跃色）
   |-- sidecar：cron / research-service(8100) / vision-ocr-service(8101)
   |            / hermes-bridge(8000) / browser-vnc(CDP 9222 + noVNC 6080)
   `-- PostgreSQL 15（生产用托管 PG 或 compose 内置 postgres）
```

容器内 app 是「Next.js + OpenClaw Gateway 双进程」：Web 走容器内 3000，Gateway WebSocket 走
18789（生产只 loopback 内部自连，见 [docker/docker-compose.bluegreen.yml](../../docker/docker-compose.bluegreen.yml)）。

### 3.2 本地/开发拓扑

- `pnpm dev` 起 Next.js（Turbopack，http://localhost:3000），需要本地 PostgreSQL：
  开发推荐 embedded-postgres（`pnpm start-db`，数据目录 `~/.local/share/pgdata-v3`，端口 5432，
  见 [apps/web/scripts/start-db.ts](../../apps/web/scripts/start-db.ts)）。
- `pnpm dev:sandbox` 起沙盒服务（`apps/web/src/lib/server/sandbox/server.ts`）；
  `pnpm dev:research` 起 Python research-service。
- dev 默认 mock 化：`HERMES_USE_MOCK` / `OPENCLAW_USE_MOCK`（.env.local 体系），OpenClaw Gateway
  以 mock 模式联调；生产 compose 显式注入 `"false"`。

### 3.3 数据与 Python 子服务边界

- 单库多表：所有租户数据同一 PostgreSQL（schema 见 03 篇），租户隔离按 `workspaceId` 列 + 服务层
  边界校验（`boundary.ts`/`governance-scope.ts`）。
- Python 子服务只做能力性服务：research（深度研究）、OCR（图像文本抽取）、hermes-bridge（记忆桥），
  通过 `RESEARCH_SERVICE_URL`/`VISION_OCR_URL`/`HERMES_API_URL` 注入，容器内走服务名。

## 4. 端到端主流程（按真实入口文件）

以下三条约化概括，路由与服务为实测存在的文件，内部更细的调用顺序以代码为准。

### 4.1 对话问答主流程（chat -> 意图/上下文 -> LLM 流式 -> 答案与留痕）

1. 入口 [apps/web/src/app/api/chat/route.ts](../../apps/web/src/app/api/chat/route.ts)：
   `rateLimit(20/min)` -> 体积校验（25MB）-> `ChatMessageSchema` -> `buildWorkspaceContext(req)`
   （无 `x-workspace-id` 头时回退 session 默认 workspace）-> `handleChatPost`。
2. 业务体 [apps/web/src/lib/server/chat/chat-route-service.ts](../../apps/web/src/lib/server/chat/chat-route-service.ts)：
   模型路由（`model-router.ts`）、SSE 流（`llm-provider.ts` 的 `openChatStream`）、
   行业 prompt（`loadIndustryPrompt` 来自 agent-os/sdk）、治理条款（`agents-md.ts`）、
   记忆检索（`chat-memory-service.ts`）、上下文胶囊与机密防护（`context-security/*` 与
   `confidential-output-filter.ts`/`output-guard.ts`）、`createSseResponse`（来自 agent-os/kernel）。
3. 意图分类与任务分流：`intent-service.ts` 的 `classifyChatIntent` -> 命中任务类时
   `task-dispatch-service.ts` 的 `dispatchTaskFromChat`；纯问答则直接 LLM 流式。
4. 留痕：`agent-log.ts`、`reasoning-trace.ts`、`audit.ts`，持久化见
   Conversation/ConversationMessage/AnswerSnapshot 等模型（03 篇）。
5. 前端消费：`src/app/workspace/chat/page-client.tsx` + `src/hooks/useChat.ts` /
   `answer-stream-adapter.ts`（SSE 渲染见 04/05 篇）。

### 4.2 任务/Agent 执行与治理回流（task -> dispatch -> 执行运行时 -> 回执/事件）

1. 入口：`/api/hermes/task`（[route.ts](../../apps/web/src/app/api/hermes/task/route.ts)）或
   `/api/tasks/dispatch`；服务层 [task-dispatch-service.ts](../../apps/web/src/lib/server/task-dispatch-service.ts)
   与 [workflow-execute-service.ts](../../apps/web/src/lib/server/workflow-execute-service.ts)。
2. 编排执行：[apps/web/src/lib/server/workflow/](../../apps/web/src/lib/server/workflow/)
   （dag-engine / dag-runner / runtime-engine / skill-executor / scheduler / research-orchestrator /
   research-report-persist），子任务经 agent-os kernel/orchestration 的契约。
3. 跨进程侧（OpenClaw）：[adapters/openclaw/](../../apps/web/src/lib/server/adapters/openclaw/)
   （gateway-ws-client / execution-bus / execution-event-adapter / device-pairing / client 等）；
   runtime 会话与租约模型：HermesCognitiveSession / OpenClawDeliverySession / RuntimeLease（03 篇）。
4. 回传与审批：execution-events、action-receipts、receipts 路由 + `approval.ts`、
   `runtime-approval-binding.ts`、`openclaw-approval-gate.ts`；全程落 `AuditLog`。
   治理相关详见 [06-agents-governance](./06-agents-governance.md)。

### 4.3 搜索/深度研究/报告流（search -> research -> 报告渲染）

1. 搜索入口路由在 [apps/web/src/app/api/search/](../../apps/web/src/app/api/search/)
   （quick / dispatch / deep-research / research/plan|stream|render-html / reports / internal / handoff），
   其中 `/api/search/internal` 也供 Python research-service 回调（生产 INTERNAL_SEARCH_URL）。
2. TS 侧引擎：`src/lib/server/search/`（multi-search-engine、chat-search-bridge、deep-research-engine、
   execute-search-task、primary-sources、social-connector、exa-mcp-client、external-search-policy、
   outbound-query-sanitizer、search-cache 等）+ `src/lib/server/research/`（HTML 渲染、
   LLM 归一化、json-extractor 等），LLM 输出经 `validateLlmMarkdownOutput` 守卫。
3. Python 子服务 research-service（FastAPI，8100）做深度研究管线，搜索结果页/报告经
   `render-html-job.ts` 渲染、SearchReport/ResearchRenderCache 等模型持久化（03 篇）。
4. 结果以报告卡片呈现在 workspace 对话流，相关契约与前端见 04/07 篇。

## 5. 相关章节（Code Wiki 导航）

- [README.md](./README.md) - Code Wiki 入口与总索引
- [00-overview](./00-overview.md) - 产品定位与总体概览
- [01-architecture](./01-architecture.md) - 整体架构与三域（本篇）
- [02-monorepo](./02-monorepo.md) - 代码组织与依赖
- [03-database](./03-database.md) - 数据模型总览
- [04-frontend](./04-frontend.md) - 前端与渲染
- [05-api-server](./05-api-server.md) - API 服务层
- [06-agents-governance](./06-agents-governance.md) - Agent 与治理
- [07-chat-search-memory](./07-chat-search-memory.md) - 对话/搜索/记忆
- [08-connectors-channels](./08-connectors-channels.md) - 连接器与渠道
- [09-growth-packs-plugins](./09-growth-packs-plugins.md) - 增长/行业包/外部技能
- [10-sidecars](./10-sidecars.md) - 运行时池与边车
- [11-run-deploy](./11-run-deploy.md) - 运行与部署
