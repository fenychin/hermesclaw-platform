# 00 产品定位与总体概览（Code Wiki）

> 本文档基于仓库当前分支 `V3.00.23.00-Beta`（最新提交 632d2934）撰写，信息核对时间 2026-09-07。
> 所有结论均来自仓库内实际文件，未做臆测。

## 1. 产品定位

HermesClaw-v3 是面向中小企业的 **AI 数字员工基础平台**，对外形态是一个 **Web 工作台**
（单体 Next.js 应用）。定位描述（见根 [README.md](../../README.md) 与 [AGENTS.md](../../AGENTS.md) 第一章）：

- 双端分工：**Hermes（云端控制面）+ OpenClaw（移动端/边缘数据面）**，Web 工作台是两者的管理、
  对话与治理入口。
- **首个行业：外贸**。行业能力以「行业包」形式落地在 [industry-packs/](../../industry-packs/)，
  目前实际存在 `foreign-trade` 与 `industry-intelligence-v2` 两个内容包，底座本体保持行业无关
  （CI 中有 `check:industry-agnostic` 门禁）。
- **核心差异化：Harness 自演化引擎**。系统周期性评估自身运行表现（DB 信号采集 + LLM 分析），
  生成 `HarnessProposal` 治理提案，经人工审批后以「直接生效（active）」或「24h Canary 观察」两种
  路径落地，可回滚。所有治理动作落 `AuditLog`。自动化等级（L1-L4）与风险等级（low/critical）
  的裁决矩阵 `checkPolicy()` 是治理门禁的核心（README「Harness Self-Evolution Engine」一节）。

### 1.1 三域抽象（AGENTS.md 第一章，标题级）

- **Hermes Control Kernel**：控制内核，拥有意图解释、编排、记忆管理、模型路由、
  Harness 治理与审计真相源的所有权。
- **OpenClaw Execution Runtime**：执行运行时，拥有渠道/设备/连接器在线路由、执行上下文、
  ActionReceipt/ExecutionEvent 事实回传。
- **Industry Pack Layer**：行业插件层，通过 manifest 注入 Agent/Workflow/Skill/Knowledge/
  Connector Mapping/Dashboard/Eval Rules/Domain KPI，禁止侵入核心代码。
- 原则（1.2 三域原则）：Hermes 不常驻执行、OpenClaw 无最终治理权、Pack 不侵入核心、
  能力可装载/停用/升级/回滚、高风险动作必须过治理门禁。
- AI-First 再定义（1.3）：AI 完成 规划-执行-反馈-评估-提案；人类负责 边界-审批-复盘-追责；
  进化优先作用于 Harness Runtime 对象而非源码。

## 2. 技术栈

来源：根 [README.md](../../README.md)「Tech Stack」+ [apps/web/package.json](../../apps/web/package.json)
（版本号以后者实际声明的范围值为准）：

| 层 | 选型 |
| --- | --- |
| 框架 | Next.js `16.2.12`（App Router，Turbopack dev；webpack 模式可用 `dev:webpack`） |
| UI | React `19.2.4` + Tailwind CSS v4 + Base UI（`@base-ui/react`，shadcn 系）+ Lucide + sonner + react-resizable-panels |
| 状态/数据 | Zustand `5` + TanStack Query `5` + Framer Motion + Recharts |
| 认证 | next-auth `5.0.0-beta.32`（`@auth/prisma-adapter`）+ 自有 auth 服务层（`src/lib/server/auth-*.ts`） |
| i18n | next-intl `4`（`src/i18n/request.ts` 插件化接入） |
| 数据库 | Prisma `7.8`（`@prisma/client`，generator `prisma-client`，schema 在根 [prisma/schema.prisma](../../prisma/schema.prisma)），生产 PostgreSQL；开发可用 embedded-postgres |
| 校验 | zod `4`（根与各包通用） |
| 浏览器自动化 | Playwright / playwright-core（`@orrix/agent-os` 依赖）+ novnc + three |
| 构建编排 | pnpm `11.5.2` workspaces + Turbo（turbo.json） |
| 测试 | Vitest 4（项目级配置，见 [vitest.config.ts](../../vitest.config.ts)）+ Playwright（e2e 目录） |
| Python 子服务 | research-service（FastAPI/langchain，8100）、vision-ocr-service（RapidOCR，8101）、hermes-bridge（记忆桥 sidecar，8000），均 Docker 化，不在 pnpm workspace 内 |

## 3. 顶层目录职责表

| 目录 | 职责 |
| --- | --- |
| [apps/web/](../../apps/web/) | 唯一 pnpm 应用：Next.js 单体工作台（`src/app/` 页面与 API、`src/components/`、`src/lib/server/` 集成层、`src/stores/`、`src/hooks/`、`src/types/`、`src/config/`），含 `scripts/`（dev DB 启动等）、e2e/、messages/（i18n） |
| [apps/research-service/](../../apps/research-service/) | Python 深度研究子服务（FastAPI，端口 8100，GPT-Researcher 类管线），Docker 构建 |
| [apps/vision-ocr-service/](../../apps/vision-ocr-service/) | Python 图像 OCR 子服务（RapidOCR ONNX，端口 8101），Docker 构建 |
| [apps/hermes-bridge/](../../apps/hermes-bridge/) | Hermes 记忆桥接薄 sidecar（Python，端口 8000），Docker 构建 |
| [packages/agent-os/](../../packages/agent-os/) | 可发布伞包 `@orrix/agent-os`：kernel / sdk / adapter / event-contracts / runtime-pool 五子模块合一（详见 02 篇） |
| [packages/shared-types/](../../packages/shared-types/) | 私有包 `@hermesclaw/shared-types`：跨端共享类型 |
| [prisma/](../../prisma/) | 数据模型真相源：`schema.prisma`（162 个 model、8 个 enum）+ 迁移链 + seed/backfill 脚本 |
| [industry-packs/](../../industry-packs/) | 行业包资产（只放包内容，代码逻辑不入 core）：`foreign-trade`、`industry-intelligence-v2` |
| [docker/](../../docker/) | 本地/生产/蓝绿/Canary compose 与 Dockerfile、browser-vnc 子目录、crontab、production.env.example |
| [docs/](../../docs/) | 设计/验收/复盘文档（含本 code-wiki 目录） |
| [scripts/](../../scripts/) | 仓库级运维/校验/种子脚本（部署、冒烟、品牌/边界检查、性能基线等） |
| [tests/](../../tests/) | 跨应用测试（unit / helpers / fixtures / reports） |
| [tools/](../../tools/) | 导出 code review bundle 等工具 |
| [.github/](../../.github/) | CI（ci.yml）+ Docker 镜像构建推送（build-push.yml） |
| 根文件 | [AGENTS.md](../../AGENTS.md)（最高规则）、[CLAUDE.md](../../CLAUDE.md)（工程规范）、[README.md](../../README.md)、[prd.md](../../prd.md)/prd2.0.md、turbo.json、pnpm-workspace.yaml、vitest.config.ts、vercel.json 等 |

注意：根 [README.md](../../README.md)「Directory Skeleton」一节仍写着 `packages/hermes-kernel /
event-contracts / openclaw-adapter / industry-pack-sdk`，这些物理目录**已不存在**——
当前已合并进 `packages/agent-os` 伞包（[packages/agent-os/README.md](../../packages/agent-os/README.md)
有迁移对照表），README 该节属于过期内容。

## 4. 规模数字（2026-09-07 实测）

| 指标 | 数值 | 统计口径 |
| --- | --- | --- |
| API 路由处理器 | 476 个 `route.ts` | 全部位于 `apps/web/src/app/api/**`（`page.tsx` 之外无 `route.ts`） |
| 页面文件 | 94 个 `page.tsx` | `apps/web/src/app/**`（含 (auth)/(marketing)/(workspace)/brain/mobile 分组路由） |
| Prisma 模型 | 162 个 `model` | `prisma/schema.prisma`，Grep `^model ` |
| Prisma 枚举 | 8 个 `enum` | 同上，Grep `^enum `（WorkspaceKind/SkillSource/HarnessProposalStatus/RuntimeExecutionStatus/RuntimeCompensationStatus/LearnedSkillDraftStatus/LearnedSkillDraftProposedBy/PluginPromotionStatus） |
| schema 体量 | 约 4900 行 | 最后模型 `CronHandoffRecord` 位于第 4876 行 |
| lib/server 顶层服务文件 | 约 151 个 `.ts` | `apps/web/src/lib/server/*.ts` 直下文件（不含子目录与测试） |
| 迁移数 | 70+ 条 | `prisma/migrations/` 自 `20260613115916_init` 起的增量链，最新 `20260905120000_model_usage_record_governance_refs` |
| workspace 包 | 3 个 | `apps/web`、`packages/agent-os`、`packages/shared-types` |

## 5. 主要界面与入口（快速定位）

- 营销/登录：`src/app/(marketing)/page.tsx`、`src/app/(auth)/login/page.tsx`
- 工作台（主应用）：`src/app/(workspace)/…`（含 `workspace/chat` 对话工作区，见
  `workspace/chat/page-client.tsx`）
- 大脑中枢：`src/app/brain/…`（agents/kpi/mcp/memory/skills 等子页）
- 移动任务视图：`src/app/mobile/tasks/`；奖励/邀约：`src/app/rewards/`
- API 总览见 [05-api-server](./05-api-server.md)；规模已如上一节。

## 相关章节（Code Wiki 导航）

本文件是 Code Wiki 十三篇之一。全部文件：

- [README.md](./README.md) - Code Wiki 入口与总索引
- [00-overview](./00-overview.md) - 产品定位与总体概览（本篇）
- [01-architecture](./01-architecture.md) - 整体架构与三域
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
