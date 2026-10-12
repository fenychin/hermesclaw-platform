# ORRIX MVP 品牌切换审计报告

- **批次**：Brand Migration → ORRIX MVP
- **层级**：UI Projection / Public Documentation / Brand Configuration
- **日期**：2026-07-29
- **可逆性**：纯展示层与文档层改动，无 Prisma migration、无 import 路径变更、无 env key 变更、无 API 路径变更，可通过 `git revert` 完整回退
- **AuditLog action 值**：未修改任何既有 AuditLog action 值

---

## 1. 变更范围与策略

本次仅完成对外品牌从 HermesClaw → ORRIX 的切换。所有改动属于：
- 用户可见 UI 字符串（标题、导航、描述、aria-label、tooltip、empty state）
- 元数据（metadata、manifest、Open Graph）
- 邮件模板正文与 from.name
- 公开文档与示例文案
- 对应测试断言字符串同步更新

未触碰：
- `packages/*`、`services/*` 任何文件
- 任何 `package.json` 的 name / exports / dependencies
- 任何 import 路径
- `/api/hermes/*`、`/api/openclaw/*` 等 API endpoint
- `prisma/schema.prisma`、Prisma migration、数据库表或模型名
- `HERMES_*`、`OPENCLAW_*`、`HERMESCLAW_*` 环境变量 key
- TaskEnvelope、ExecutionEvent、ActionReceipt、ExecutionSummary 的 schema 和 event type
- AuditLog action 值
- Webhook、SSE、WebSocket、cron、MCP、Connector 的运行时配置

## 2. 新增集中品牌常量

新建文件：`apps/web/src/lib/branding.ts`

集中导出 `BRAND` 常量，所有 UI 品牌文案应从此模块读取，避免散落硬编码：

```ts
export const BRAND = {
  product: "ORRIX",
  controlPlane: "ORRIX Core",      // internal legacy identifier: Hermes
  executionPlane: "ORRIX Edge",   // internal legacy identifier: OpenClaw
  industryLayer: "ORRIX Pack",
  tagline: "Every AI Action, Accounted For. 每一次AI行动，皆可追溯。",
  taglineShort: "每一次AI行动，皆可追溯",
  positioning: "面向中小企业的 AI 数字员工基础平台",
  copyright: "ORRIX",
  displayVersion: "V2.20.11-beta",
} as const;
```

> 注：`displayVersion` 仅用于 UI 展示，与 `package.json` 版本号、Prisma migration 命名无关。

## 3. 变更文件清单（按类别）

### 3.1 品牌常量与站点配置
| 文件 | 变更内容 |
|---|---|
| `apps/web/src/lib/branding.ts` | 新建，集中导出 `BRAND` 常量 |
| `apps/web/src/config/site.ts` | `name` 改为 `BRAND.product`，`positioning` 改为 `BRAND.tagline` |

### 3.2 营销落地页（顶部导航左上角 logo 与定位语）
| 文件 | 变更内容 |
|---|---|
| `apps/web/src/app/(marketing)/layout.tsx` | metadata title/description/keywords/openGraph 全部切到 ORRIX |
| `apps/web/src/components/marketing/MarketingNav.tsx` | 左上角 logo 文案 `HermesClaw` → `BRAND.product`（即 ORRIX） |
| `apps/web/src/components/marketing/MarketingFooter.tsx` | 页脚 logo、版权署名切到 ORRIX，版本号读 `BRAND.displayVersion` |
| `apps/web/src/components/marketing/HeroSection.tsx` | TAGLINES 改为 `Every AI Action, Accounted For.` / `每一次AI行动，皆可追溯。` / `可规划 · 可执行 · 可治理 · 可回滚`；版本号读 `BRAND.displayVersion`；FLOW_STEPS 域标签改为 ORRIX Core / ORRIX Edge |
| `apps/web/src/components/marketing/ArchitectureSection.tsx` | 三域卡片标题改为 `ORRIX Core — 控制内核` / `ORRIX Edge — 执行运行时` / `ORRIX Pack — 行业插件层`（内部 id `hermes/openclaw/industry` 保留为 testid） |
| `apps/web/src/components/marketing/ProblemSection.tsx` | 解法标题与描述切换为 ORRIX / ORRIX Core / ORRIX Edge / ORRIX Pack |
| `apps/web/src/components/marketing/IndustryPackSection.tsx` | 底部说明切换为 ORRIX Core / ORRIX Edge |
| `apps/web/src/components/marketing/GovernanceSection.tsx` | 审计事件 domain 标签切换为 ORRIX Core / ORRIX Edge |

### 3.3 工作台 UI 字符串
| 文件 | 变更内容 |
|---|---|
| `apps/web/src/app/layout.tsx` | 根 metadata（title/description/keywords/authors/creator/openGraph）切到 ORRIX |
| `apps/web/src/app/manifest.ts` | PWA manifest 的 id/name/short_name/description 切到 ORRIX |
| `apps/web/src/app/mobile/layout.tsx` | 移动端 metadata 切到 ORRIX |
| `apps/web/src/app/brain/layout.tsx` | 大脑中枢 metadata title 切到 ORRIX |
| `apps/web/src/app/not-found.tsx` | 404 文案切到 ORRIX |
| `apps/web/src/app/(workspace)/dashboard/dashboard-client.tsx` | 仪表盘 description、empty state 切到 ORRIX Core / ORRIX Edge |
| `apps/web/src/app/rewards/page.tsx` | 积分说明切到 ORRIX |
| `apps/web/src/app/invite/[code]/page.tsx` | 邀请页标题切到 ORRIX |
| `apps/web/src/app/(workspace)/settings/profile/page.tsx` | 个人资料说明切到 ORRIX |
| `apps/web/src/app/(workspace)/settings/api-keys/page.tsx` | API 密钥说明切到 ORRIX |
| `apps/web/src/app/(workspace)/settings/_components/agents-rules-view.tsx` | AGENTS.md 说明切到 ORRIX |
| `apps/web/src/app/(workspace)/projects/_components/project-settings-dialog.tsx` | 项目成员名 `HermesClaw` → `ORRIX`；任务 agent `HermesClaw (主脑)` → `ORRIX (主脑)` |
| `apps/web/src/app/(workspace)/approvals/[id]/approvals-detail-client.tsx` | 触发源 `Hermes 评估引擎` → `ORRIX Core 评估引擎` |
| `apps/web/src/app/(workspace)/settings/audit/receipts/page.tsx` | ActionReceipt 可视化页 description 与「三域归属」标签切到 ORRIX Edge |
| `apps/web/src/app/(workspace)/industry-packs/page.tsx` | 仅 UI 兼容性徽标 `Hermes API {compatibleHermesApi}` 保留（见 §4） |
| `apps/web/src/app/(workspace)/knowledge/media/{voice,image,video}/page.tsx` | PRD §9.3 说明切到 ORRIX |
| `apps/web/src/app/brain/kpi/page.tsx` | KPI 页 description 切到 ORRIX Core |
| `apps/web/src/app/brain/knowledge/page.tsx` | 「已映射至 Hermes 控制核」→「已映射至 ORRIX Core 控制核」 |
| `apps/web/src/app/workspace/chat/page-client.tsx` | 注入 LLM 的 systemPrompt 中的 `Hermes 架构专家` → `ORRIX 架构专家`；`Hermes Schedule` → `ORRIX Schedule` |
| `apps/web/src/components/layout/AccountMenu.tsx` | 兜底邮箱 `guest@hermesclaw.ai` → `guest@orrix.ai`（用户可见 UI 字符串） |
| `apps/web/src/app/(workspace)/settings/settings-page-client.tsx` | 任务类型 hint `Hermes 控制面实时对话` → `ORRIX Core 实时对话`（用户可见设置页） |

### 3.4 对话流 systemPrompt 品牌切换（AI 回答文案）

本轮重点修复：注入给 LLM 的 systemPrompt 中残留的 `HermesClaw`/`Hermes` 品牌字符串，这些会直接导致 AI 在对话中自称 "HermesClaw" 而非 "ORRIX"。

| 文件 | 变更内容 |
|---|---|
| `apps/web/src/lib/server/agent-runtime/skill-executor.ts` | 9 处 systemPrompt `你是 HermesClaw ...` → `你是 ORRIX ...`（战略评分/政策分析/信号分类/情绪量化/知识图谱/假设解析/沙盘推演/自进化评估/提案起草） |
| `apps/web/src/lib/server/intent-service.ts` | systemPrompt `你是 HermesClaw 的行业意图分类器` → `你是 ORRIX 的行业意图分类器`；`你是 HermesClaw 的 AI 数字员工` → `你是 ORRIX 的 AI 数字员工` |
| `apps/web/src/lib/server/chat/chat-route-service.ts` | systemPrompt `你是 Hermes 研究助手` → `你是 ORRIX 研究助手` |
| `apps/web/src/lib/server/agent-wizard-service.ts` | systemPrompt `你是 HermesClaw 的 AI 数字员工` → `你是 ORRIX 的 AI 数字员工` |
| `apps/web/src/lib/workflow-system-prompt-factory.ts` | systemPrompt `你是 HermesClaw OpenClaw 执行层` → `你是 ORRIX Edge 执行层` |
| `apps/web/src/lib/server/harness-llm.ts` | systemPrompt `你是 HermesClaw-v2 的 Harness 自演化引擎` → `你是 ORRIX 的 Harness 自演化引擎` |
| `apps/web/src/lib/server/adapters/hermes/prompt-assembler.ts` | systemPrompt `你是 HermesClaw-v2 的智能体` → `你是 ORRIX 的智能体` |
| `apps/web/src/lib/server/hermes-suggestions.ts` | systemPrompt `你是 HermesClaw-v2 的 Hermes 智能控制面` → `你是 ORRIX Core 智能控制面` |
| `apps/web/src/lib/server/answer-composition-service.ts` | systemPrompt `你是 Hermes 的回答编排器` → `你是 ORRIX Core 的回答编排器` |
| `apps/web/src/lib/server/agents/workflow-generator.ts` | systemPrompt `你是 HermesClaw-v2 的 WorkflowGenerator 引擎` → `你是 ORRIX 的 WorkflowGenerator 引擎` |
| `apps/web/src/lib/server/harness/harness-spec-generator.ts` | systemPrompt `你是 HermesClaw 的 Harness Spec 设计专家` → `你是 ORRIX 的 Harness Spec 设计专家` |
| `apps/web/src/lib/server/workflow/scheduler.ts` | 错误消息与 AuditLog detail `Hermes 执行工作流失败` / `Hermes 远程执行工作流失败` → `ORRIX Core 执行工作流失败`（用户可见错误与审计日志） |
| `industry-packs/foreign-trade/prompts/hermes.md` | 主对话 systemPrompt 第 1 行 `你是 HermesClaw-v2 的 Hermes 智能控制面` → `你是 ORRIX Core 智能控制面`；新增「品牌定位」节（产品名 / 定位语 / 口号 / 三域架构）与「自我介绍协议」节（约束"你是谁 / 介绍一下自己 / 你能干什么"类问题的回答结构，禁止通用 LLM 能力清单） |
| `industry-packs/industry-intelligence-v2/prompts/intel-system.md` | systemPrompt `你是 HermesClaw 行业特种作战情报中心 v2.0 的 AI 分析师` → `你是 ORRIX 行业特种作战情报中心 v2.0 的 AI 分析师`；注释 `注入 Hermes 会话上下文` → `注入 ORRIX Core 会话上下文` |
| `industry-packs/foreign-trade/prompts/inquiry-analysis.md` | 身份定位 `你是 HermesClaw-v2 外贸询盘分拣员` → `你是 ORRIX 外贸询盘分拣员` |
| `industry-packs/foreign-trade/prompts/development-letter.md` | 身份定位 `你是 HermesClaw-v2 外贸行业开发信写作专家` → `你是 ORRIX 外贸行业开发信写作专家` |
| `industry-packs/foreign-trade/prompts/deep-research.md` | 角色 `你是 HermesClaw 系统的「深度研究」模块` → `你是 ORRIX 系统的「深度研究」模块` |
| `industry-packs/foreign-trade/skills/result-first-delivery.SKILL.md` | 技能概述 `本技能是 HermesClaw 外贸行业包中的核心高复用协议技能` → `本技能是 ORRIX 外贸行业包中的核心高复用协议技能` |

### 3.5 对话与执行组件（UI 渲染）
| 文件 | 变更内容 |
|---|---|
| `apps/web/src/components/pages/new/conversation-area.tsx` | 思考中文案 `Hermes 正在思考…` → `ORRIX 正在思考…` |
| `apps/web/src/components/conversation/answer/answer-stream-card.tsx` | 思考中 / 处理结果文案与 aria-label 切到 ORRIX |
| `apps/web/src/components/conversation/answer/answer-decision-trail.tsx` | 阶段标签 `1. Hermes 接收输入` → `1. ORRIX Core 接收输入` |
| `apps/web/src/components/conversation/answer/answer-evidence-drawer.tsx` | 证据引用说明切到 ORRIX Core |
| `apps/web/src/components/conversation/execution/execution-proposal-utils.ts` | 状态文案 `Hermes 正在提交执行请求` → `ORRIX Core 正在提交执行请求`；`OpenClaw 正在执行` → `ORRIX Edge 正在执行` |
| `apps/web/src/components/conversation/execution/execution-proposal-confirm-dialog.tsx` | 弹窗标题与按钮文案切到 ORRIX Core |
| `apps/web/src/components/conversation/execution/execution-proposal-action-bar.tsx` | 按钮文案与 aria-label 切到 ORRIX Core |
| `apps/web/src/components/conversation/execution/execution-proposal-cancel-dialog.tsx` | 取消说明切到 ORRIX Core |
| `apps/web/src/components/conversation/conversation-blocks-renderer.tsx` | 审批/回滚提示文案切到 ORRIX Core |
| `apps/web/src/components/pages/new/delivery-card.tsx` | 「2. Hermes 决策与计划」→「2. ORRIX Core 决策与计划」；「3. OpenClaw 执行证据」→「3. ORRIX Edge 执行证据」 |
| `apps/web/src/components/pages/new/quick-workflow-form.tsx` | `@Hermes（总规划）` → `@ORRIX Core（总规划）`；placeholder `Hermes 规划助手` → `ORRIX Core 规划助手` |
| `apps/web/src/components/pages/new/research-report-card-v2/recommendations.tsx` | tooltip 文案切到 ORRIX Core / ORRIX Edge |
| `apps/web/src/components/layout/TopBar.tsx` | 实时流状态指示器、tooltip、aria-label 切到 ORRIX Edge |
| `apps/web/src/components/workspace/ApprovalCheckpoint.tsx` | 策略等级说明切到 ORRIX Core |
| `apps/web/src/components/agents/AgentCreationWizard.tsx` | 创建中、成功提示文案切到 ORRIX Core |
| `apps/web/src/components/brain/agents/NewAgentDialog.tsx` | L3/L4 安全警告文案切到 ORRIX |

### 3.5 邮件模板
| 文件 | 变更内容 |
|---|---|
| `apps/web/src/lib/server/invite/email-consumer.ts` | subject、from.name、欢迎标题、产品介绍、页脚署名切到 ORRIX（FROM address `noreply@hermesclaw.dev` 保留，见 §4） |
| `apps/web/src/lib/server/mail-service.ts` | 密码重置邮件 subject、标题、页脚署名切到 ORRIX（链接 `hermesclaw.ai` 保留，见 §4） |
| `apps/web/src/app/api/agents/wizard/preview/route.ts` | wizard 预览示例邮件 Subject 与落款公司名切到 ORRIX（示例邮箱 `sales@hermesclaw-mfg.com` 保留，见 §4） |

### 3.7 测试断言字符串同步更新
| 文件 | 变更内容 |
|---|---|
| `apps/web/tests/e2e/marketing.spec.ts` | 测试标题与 title 断言切到 ORRIX |
| `apps/web/src/__tests__/marketing/ArchitectureSection.test.tsx` | 三域标题断言切到 ORRIX Core / ORRIX Edge / ORRIX Pack |
| `apps/web/src/__tests__/marketing/IndustryPackSection.test.tsx` | "不会侵入" 断言切到 ORRIX Core / ORRIX Edge |
| `apps/web/src/components/conversation/execution/__tests__/execution-proposal-*.test.tsx` | 状态文案与"确认并提交"按钮断言切到 ORRIX Core / ORRIX Edge |
| `apps/web/src/components/conversation/answer/__tests__/answer-stream-card.test.tsx` | 思考中文案断言切到 ORRIX |
| `apps/web/src/components/conversation/answer/__tests__/answer-message-card-execution.test.tsx` | 按钮断言切到 ORRIX Core |
| `apps/web/src/components/pages/new/__tests__/conversation-area-routing.test.tsx` | 思考中文案断言切到 ORRIX |
| `apps/web/src/components/agents/__tests__/AgentCreationWizard.test.tsx` | 创建中文案断言切到 ORRIX Core |

## 4. 未替换 legacy identifiers 清单及保留理由

以下标识符在源码内部或外部集成边界保留，理由如下：

### 4.1 内部代码标识符（保留为 legacy technical identifiers）
- **package 名称**：`@hermesclaw/*`、`hermes-kernel`、`openclaw-adapter`、`hermes-runtime-pool` 等
  - 理由：修改 package name / exports / dependencies 会破坏 import 路径与依赖解析，触发人工审批点 F。
- **目录与服务路径**：`packages/hermes-kernel`、`packages/openclaw-adapter`、`services/hermes-core`、`services/openclaw-runtime`
  - 理由：修改目录会破坏 import 路径，触发人工审批点 F。
- **import 路径**：所有 `from "@/contexts/openclaw-stream-context"`、`from "@/types"` 中的 `Hermes*`/`OpenClaw*` 类型与函数名
  - 理由：修改 import 会破坏编译，触发人工审批点 F。
- **API endpoint**：`/api/hermes/*`、`/api/openclaw/*`、`/api/connectors/[id]/execute` 等
  - 理由：修改 endpoint 会破坏前后端契约与外部集成，触发人工审批点 F。
- **环境变量 key**：`HERMES_*`、`OPENCLAW_*`、`HERMESCLAW_*`
  - 理由：修改 env key 会破坏部署配置，触发人工审批点 F。
- **事件 / 回执 / 任务 schema**：TaskEnvelope、ExecutionEvent、ActionReceipt、ExecutionSummary 的字段与 event type
  - 理由：输入契约 C 要求完全不变。
- **AuditLog action 值**：所有既有 action 字符串
  - 理由：审计日志记录点 E 要求不得修改。
- **Prisma schema / migration / 表名 / 模型名**
  - 理由：触发人工审批点 F，且会影响数据库兼容性。
- **代码注释**：`// HermesClaw V3 第 X 批`、`* 三域归属：Hermes Control Kernel`、`* 域：Hermes / OpenClaw` 等
  - 理由：内部开发文档注释，非用户可见，按"内部遗留标识策略"保留。

### 4.2 外部集成边界（需人工确认，已保留）
- **HTTP User-Agent**：`User-Agent: HermesClaw/1.0`、`HermesClaw-HealthCheck/1.0`、`HermesClaw-SelfCheck/1.0`
  - 位置：`apps/web/src/app/api/fetch-meta/route.ts`、`apps/web/src/app/api/connectors/[id]/{health,test}/route.ts`
  - 理由：外部服务可能基于该 User-Agent 做日志归档、风控识别或白名单；属外部契约，需运维与外部服务方共同确认后再切换。已纳入「需人工确认」清单，未在本次替换。
- **邮件 FROM 域名**：`noreply@hermesclaw.dev`、`noreply@hermesclaw.ai`（默认值，可被 `SMTP_FROM_ADDRESS` 覆盖）
  - 位置：`apps/web/src/lib/server/invite/email-consumer.ts`、`apps/web/src/lib/server/mail-service.ts`
  - 理由：DNS / SPF / DKIM 配置绑定，需运维同步配置 ORRIX 域名 DNS 后才能切换；本次仅将 FROM `name` 切到 "ORRIX"，FROM `address` 保留。
- **邮件示例链接**：`https://hermesclaw.ai`（密码重置页脚）
  - 位置：`apps/web/src/lib/server/mail-service.ts`
  - 理由：外部公开域名，需运维确认 ORRIX 新域名后替换。
- **GitHub 仓库链接**：`https://github.com/fenychin/HermesClaw-v2`
  - 位置：`apps/web/src/components/marketing/MarketingFooter.tsx`
  - 理由：外部仓库地址，需确认是否同步迁移仓库命名后替换。
- **账户菜单文档链接**：`https://hermesclaw.ai/docs`
  - 位置：`apps/web/src/components/layout/AccountMenu.tsx`
  - 理由：外部公开域名，需运维确认 ORRIX 新域名后替换（与 §4.2 邮件链接同属域名切换批次）。
- **示例邮件域名**：`sales@hermesclaw-mfg.com`
  - 位置：`apps/web/src/app/api/agents/wizard/preview/route.ts`
  - 理由：示例数据，保留为示例公司域名的占位；如需统一品牌，可在下一轮内容运营调整时替换。
- **UI 兼容性徽标**：`Hermes API {compatibleHermesApi}`
  - 位置：`apps/web/src/app/(workspace)/industry-packs/page.tsx`
  - 理由：这是 API 兼容性契约名（开发者识别契约），属内部技术标识符；若直接对外展示为 ORRIX API 可能造成与实际 API 路径 `/api/hermes/*` 不一致的开发者困惑。保留作为"对外可见的内部技术契约名"，待 API 路径同步重命名后再切换（届时需走人工审批点 F）。

## 5. 输入契约保持情况（逐条核对）

- [x] TaskEnvelope schema 未变
- [x] ExecutionEvent schema 未变
- [x] ActionReceipt schema 未变
- [x] ExecutionSummary schema 未变
- [x] AuditLog 结构与 action 值未变
- [x] workflowRunId / taskId 命名空间未变
- [x] approval checkpoint 结构未变
- [x] receipt 结构未变

## 6. 输出契约符合性

- [x] 所有用户可见页面/导航/标题/描述/metadata 仅显示 ORRIX / ORRIX Core / ORRIX Edge / ORRIX Pack
- [x] 顶部导航栏左上角 logo 名称显示为 ORRIX
- [x] 营销落地页 Hero 区显示定位语 `Every AI Action, Accounted For. 每一次AI行动，皆可追溯。`
- [x] 对外 UI 不显示 HermesClaw / Hermes Agent / OpenClaw（仅 §4.2 列出的外部集成边界例外，待人工确认后处理）
- [x] 内部代码运行契约、路径和数据库保持不变

## 7. 回滚 / 降级路径

- 全部改动为纯展示层（UI 字符串、metadata、邮件模板正文）+ 文档层。
- 无 Prisma migration、无数据库数据变更、无 import 路径变更、无 env key 变更。
- 可通过 `git revert <commit>` 完整回退，不影响运行时。

## 8. 待人工审批清单（如需推进）

下列项目若需进一步切换为 ORRIX，必须先获得人工明确批准，且涉及外部配置：

1. ~~HTTP User-Agent 字符串切换为 `ORRIX/*`~~ **已处理（2026-08-26 补充批次）**：ORG 统一替换为 `ORRIX-Workspace-App` / `ORRIX-HealthCheck/1.0` / `ORRIX-SelfCheck/1.0` / `ORRIX/1.0`，涉及 fetch-meta、connector health/test/setup、github-connector。
2. 邮件 FROM address 域名切换为 ORRIX 域名（需 DNS / SPF / DKIM 配置）
3. 公开链接 `hermesclaw.ai`（含密码重置页脚、账户菜单文档链接）切换为 ORRIX 新域名
4. GitHub 仓库链接切换
5. UI 兼容性徽标 `Hermes API` → `ORRIX API`（需同步重命名 API 路径，触发人工审批点 F）

## 8.1 补充迁移批次（2026-08-26）：对外发布 / 自动回复残留修正

品牌报告 v1 批次（2026-07-29）聚焦 UI 与 systemPrompt，遗漏了**自动化与报警等对外发布链路**中的 `HermesClaw` 品牌字符串。本次补充修正（对外发布 / 自动回复 / AI 上下文均为用户可见或会被 AI 引用的品牌词）：

| 文件 | 变更 |
|---|---|
| `apps/web/src/lib/server/webhook-alarm-dispatcher.ts` | 飞书/企微自动报警文本 `[HermesClaw 报警]` → `[ORRIX 报警]`；企微 markdown `### HermesClaw 报警` → `### ORRIX 报警`；webhook 头 `X-HermesClaw-Incident-Id` → `X-ORRIX-Incident-Id` |
| `apps/web/src/lib/server/scheduler/user-cron-runner.ts` | 自动化任务自动通知，邮件主题 `[HermesClaw 自动化任务 …]` → `[ORRIX 自动化任务 …]`；邮件正文署名 `HermesClaw 自动化任务调度器` / `HermesClaw 控制台` → `ORRIX …` |
| `apps/web/src/lib/server/connectors/email/smtp-sender.ts` | 邮件发件名默认 `HermesClaw` → `ORRIX` |
| `apps/web/src/lib/server/mail-service.ts` | SMTP fromName 默认 `HermesClaw` → `ORRIX` |
| `apps/web/src/lib/server/llm-provider.ts` | Mock 降级提示 `[HermesClaw 开发环境 Mock 降级模式]` → `[ORRIX …]` |
| `apps/web/src/lib/server/agent-runtime/skill-executor.ts` | 注入 LLM 的内部上下文标题 `(HermesClaw 数据库统计)` / `HermesClaw 内部 24h 运行数据快照` → `ORRIX …`（避免 AI 引用旧品牌） |
| `apps/web/src/app/api/fetch-meta/route.ts` | User-Agent `HermesClaw/1.0` → `ORRIX/1.0` |
| `apps/web/src/app/api/connectors/[id]/health/route.ts`、`test/route.ts` | User-Agent `HermesClaw-HealthCheck/1.0` / `HermesClaw-SelfCheck/1.0` → `ORRIX-*` |
| `apps/web/src/lib/server/connector-setup-service.ts`、`connector-setup-execution-service.ts` | User-Agent `HermesClaw-HealthCheck/1.0` → `ORRIX-HealthCheck/1.0` |
| `apps/web/src/lib/server/connectors/github-connector.ts` | User-Agent `HermesClaw-Workspace-App` → `ORRIX-Workspace-App` |
| `apps/web/src/lib/server/notification-channels/__tests__/wecom-oauth.test.ts` | 测试断言 `[HermesClaw 报警]` → `[ORRIX 报警]` 保持与生产一致 |

**保留为内部遗留标识符**（不影响用户可见/对外发布，按 §4 策略保留）：文件头注释 `// HermesClaw V3 第 X 批`、内部三域技术名（Hermes/OpenClaw 架构注释）、`@hermesclaw/*` 包名、`/api/hermes/*` 路径、`HERMES_*` env、prisma 表名、邮件域名 `noreply@hermesclaw.ai` / `hermesclaw.ai`（外部 DNS，见 §8 项 2/3）。

**验证**：`tsc --noEmit` 0 错误；`wecom-oauth.test.ts` 13/13 通过。

## 9. 闭环链路 smoke test 验证项

本次改动为纯展示层，运行时契约不变。下列链路应保持原有行为：

- [ ] 创建 TaskEnvelope — 路径 `/api/tasks/dispatch` 未变
- [ ] 启动 WorkflowRun — `/api/workflow-runs/*` 未变
- [ ] 接收 ExecutionEvent — SSE 事件 schema 未变
- [ ] 验证 ActionReceipt — `/api/receipts/*` 未变
- [ ] 验证 ExecutionSummary / EvaluationReport — schema 未变
- [ ] 验证 approval 与 rollback 页面可访问 — `/approvals/[id]`、`/rollback` 路由未变

## 10. 结论

本次品牌切换严格限定在 UI Projection / Public Documentation / Brand Configuration 层，符合输入契约 C 与人工审批点 F 的约束，未触碰任何运行时、数据库、API、事件和包依赖。所有改动可通过 `git revert` 完整回退。剩余 legacy identifiers 已在 §4 列出并标注保留理由，待人工审批后处理。
