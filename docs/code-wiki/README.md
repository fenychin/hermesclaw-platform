# HermesClaw-v3 Code Wiki

> 代码级维基：面向**当前工作区快照**（分支 `V3.00.23.00-Beta`，核对时间 2026-09-07）。
> 本套文档于 2026-09-07 原位重写：替换此前 2026-07 的过期英文分册（旧版描述的是 v3.44.04-dev 目标态，
> 与真实代码大量脱节）。正文一律以 `apps/`、`packages/`、`prisma/` 等**实际文件**为准，
> 不用仓库内过期 md（根 README/旧 wiki）描述结构；个别无法核实处已明确标注“待核”，宁缺毋滥。

## 这套文档怎么读

| 目的 | 先读 |
| --- | --- |
| 一句话了解这个项目是什么、技术栈、仓库规模 | [00-overview.md](00-overview.md) |
| 想弄清系统整体架构、三域如何落到真实目录、端到端主流程 | [01-architecture.md](01-architecture.md) |
| 想搞清包/工作区/依赖与构建脚本的关系 | [02-monorepo.md](02-monorepo.md) |
| 数据库模型太多记不住 | [03-database.md](03-database.md) |
| 改前端页面/组件/渲染管线/状态 | [04-frontend.md](04-frontend.md) |
| 找 API 端点、鉴权与通用服务端设施 | [05-api-server.md](05-api-server.md) |
| 理解 Agent/Harness 自演化/治理/能力注册/工作流/答案链 | [06-agents-governance.md](06-agents-governance.md) |
| 对话、搜索与深度研究、记忆、定时任务的端到端链路 | [07-chat-search-memory.md](07-chat-search-memory.md) |
| 连接器、IM 渠道、OpenClaw 执行运行时 | [08-connectors-channels.md](08-connectors-channels.md) |
| 行业包、技能/工具、外部技能、增长域（内容工厂） | [09-growth-packs-plugins.md](09-growth-packs-plugins.md) |
| research / vision-ocr / hermes-bridge / browser-vnc 周边服务 | [10-sidecars.md](10-sidecars.md) |
| 本地运行、构建、测试、Docker 与蓝绿部署、运维脚本 | [11-run-deploy.md](11-run-deploy.md) |

## 章节导航

- 0 平台级视角：`00` 概览 → `01` 架构 → `02` 代码组织与依赖 → `03` 数据模型
- 1 应用层：`04` 前端 → `05` API 与服务端设施
- 2 领域层：`06` 控制面（Agent/Harness/治理）→ `07` 对话/搜索/记忆/定时 → `08` 连接器/IM/OpenClaw 运行时 → `09` 行业包/技能工具/外部技能/增长
- 3 运行层：`10` 周边服务 → `11` 运行与部署

## 几个贯穿全文的定位事实

- 主应用是 **apps/web 单体内核**（Next.js 16 App Router + React 19 + Prisma 7 + PostgreSQL），
  绝大多数领域服务位于 `apps/web/src/lib/server/`，前端位于 `apps/web/src/`。
- 共享内核包 `packages/agent-os`（npm 名 `@orrix/agent-os`）承载了 kernel（chat 主链、memory、
  harness/policy、budget、handlers）、adapter（channel/executor/browser/event-stream/artifacts）、
  sdk（行业包加载验证）、event-contracts（全量 Zod 事件契约）、runtime-pool 等大量实现，
  apps/web 通过 `@orrix/agent-os/...` 子路径导入；`packages/agent-os/src` 仍残留 `.gitkeep`/mock
  属迁移中间态，详见 [02-monorepo.md](02-monorepo.md)。
- 周边 Python 子服务（research-service :8100、vision-ocr-service :8101、hermes-bridge :8000）与
  browser-vnc 不在 workspace 内，由 web 经 HTTP + 环境变量 baseURL 调用，详见 [10-sidecars.md](10-sidecars.md)。
- 仓库真实存在 `industry-packs/`（foreign-trade 与 industry-intelligence-v2 两个内容包），见 [09](09-growth-packs-plugins.md)。
- 最高规则：三域原则（Hermes 控制面 / OpenClaw 执行运行时 / Industry Pack 行业包）、
  Contract-First、审计双写、fail-closed、蓝绿三切流点。规范本体见仓库根
  [AGENTS.md](../../AGENTS.md)（最高规则）与 [CLAUDE.md](../../CLAUDE.md)（工程约定）——两者都是
  “规范”，Code Wiki 是“当前代码事实”；不一致时以代码为准并以本 wiki 为准修订认知。

## 维护约定

- 文档内所有代码引用均为从 `docs/code-wiki/` 出发的相对链接；schema 行号（如 `Memory L485`）
  是写作时刻的实测值，改 schema 后需重核。
- 事实性修正直接改对应分册并同步本 README 的核对时间/分支；不要叠加“另起新文件”的旧版英文式写法。
- 新增领域章节时保持 `NN-主题.md`（两位数字前缀）+ 中文正文 + 结尾“相关章节”导航块的约定。
