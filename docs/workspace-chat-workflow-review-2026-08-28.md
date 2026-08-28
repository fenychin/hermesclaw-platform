# Workspace Chat 工作流程与架构审查报告

日期：2026-08-28  
范围：`https://os.acadai.cn/workspace/chat` 的【新对话】页面、对话框编排、深度研究、工具/插件/浏览器执行与交付物预览链路。  
性质：只读审查；本报告不改业务代码、不触发部署。

## 1. 结论摘要

当前页面不是单一“对话即工作流”系统，而是四套能力叠加后的过渡态：旧 `/api/chat` 流式对话、新 `/api/conversations/respond` 结构化回答、独立 `/api/search/deep-research` 长任务、以及 `ConversationProjection` 的 typed blocks 渲染。架构目标是正确的，但主页面仍在按 feature flag 分流，且部分上下文只在旧路径生效，导致用户感知到的能力不稳定。

截图中的“正在执行深度研究…/研究主题…”确实是残留缺陷，不是临时状态。前端把该说明生成为 assistant 消息并立即写入数据库，研究完成后再追加一份完整报告；没有任何机制将中间消息升级、替换或标记为已消费。因此每次深度研究都会留下一段静态说明。

第二类系统性问题是“证据与结论契约不足”。系统已有 `AnswerViewModel`、evidence、quality、governance 等结构，但主页面仍存在大量 Markdown 字符串路径；深度研究结果直接以后置 Markdown 注入对话，普通回答也没有强制“每个关键结论绑定可验证来源”的 schema。结果优先的布局存在，但不能保证所有回答贯彻“结论 → 证据 → 影响 → 下一步”的口径。

插件、浏览器、产物预览的底层能力已有雏形，但尚未收敛为统一执行与交付通道。外部插件目前主要被注册为 SkillRegistry 中的提示词能力；动态浏览器依赖右侧面板显式开启；Artifact 服务支持受控预览，但只有在消息带 `workflowRunId` 并有 `ArtifactRecord` 时才会投影到对话。用户自然语言要求生成 HTML、PPT、网页等即时效果时，当前主链路没有稳定地“意图识别 → 执行器 → ArtifactRecord → 右栏即时预览”的闭环。

## 2. 证据边界

| 事项 | 状态 | 说明 |
| --- | --- | --- |
| 深度研究残留说明 | 确认 | 截图与源码一致：进度说明被持久化为 assistant 消息，最终报告另起新消息。 |
| 结构化回答与旧回答并存 | 确认 | `page-client.tsx` 按 `useAnswerRuntimePath` 分流。 |
| 新回答路径丢失部分输入上下文 | 确认 | `handleSend` 走 Answer Runtime 时未传 `pluginSkillIds`、浏览器会话、图片等旧路径能力参数。 |
| 外部插件是提示词型 Skill | 确认 | 安装器不执行插件代码，主要把精选数据或 GitHub README 转成 `SKILL.md`。 |
| GitHub URL 安装失败根因 | 未定 | 源码存在 GitHub 网络、README 抓取、两段确认、旧/新路径分流等多个可能点；无法在本环境访问目标站点复现。 |
| HTML/PPT 即时预览缺失 | 确认为产品链路缺口 | 受控 Artifact 预览存在，但主对话缺少统一生成与投影入口；PPT 无原生 previewKind。 |
| 目标线上页面运行时验证 | 受阻 | 受控浏览器访问 `https://os.acadai.cn/workspace/chat` 返回 `net::ERR_CONNECTION_CLOSED`，本报告未抓取线上请求。 |

## 3. 当前架构

```mermaid
flowchart TD
  UI[Chat Page Client] --> Route{发送分流}

  Route -->|useAnswerRuntimePath=true| Answer[/api/conversations/respond/]
  Route -->|普通旧路径| Dispatch[/api/tasks/dispatch/]
  Route -->|普通搜索| SearchDispatch[/api/search/dispatch/]
  Route -->|深度研究| DeepResearch[/api/search/deep-research/]

  Answer --> Orchestrator[Conversation Orchestrator]
  Orchestrator --> AnswerVM[AnswerViewModel SSE]
  AnswerVM --> AnswerCard[AnswerMessageCard]

  Dispatch --> Chat[/api/chat/]
  SearchDispatch --> Status[/api/search/status/] --> Evidence[快速结果/URL 拼接]
  Evidence --> Chat
  Chat --> LegacyStream[Markdown 流式输出]

  DeepResearch --> Python[Python Research Service]
  Python --> Synthesis[完整 Markdown]
  Synthesis --> AddMsg[addAssistantMessage 追加消息]

  Chat --> Tools{工具循环}
  Tools -->|浏览器会话开启| Browser[browser tools + 右栏面板]
  Tools -->|GitHub URL| PluginTool[install_github_plugin]
  PluginTool --> Skill[(SkillRegistry)]

  LegacyStream --> Projection[ConversationProjection]
  Projection --> Blocks[typed blocks]
  Blocks --> ArtifactCard[ArtifactCard]
  ArtifactCard --> Preview[/api/artifacts/:id/preview/]
```

## 4. 深度研究状态机与缺陷

```mermaid
stateDiagram-v2
  [*] --> UserQuery
  UserQuery --> PersistProgress: 生成 progressMessage
  PersistProgress --> Running: progressMessage 写入 UI + DB
  Running --> Failed: 网络失败 / 330s 超时
  Running --> Completed: Python 返回 synthesis
  Failed --> PersistError
  PersistError --> [*]
  Completed --> AppendReport: 再追加 assistant 消息
  AppendReport --> [*]
```

### 4.1 根因

`apps/web/src/app/workspace/chat/page-client.tsx` 中，`handleUpgradeToDeepResearch` 先构造 `progressMessage`，再调用 `answerRuntime.addAssistantMessage(progressMessage, query)` 或旧路径 `addAssistantMessage`。该函数不仅更新 React state，还会把 user 与 assistant 消息写入 `ConversationMessage` 表。研究完成后，函数再次生成 `fullReport`，并调用同一个 `addAssistantMessage(truncatedReport)`。因此中间说明不是临时组件状态，而是永久消息。

### 4.2 影响面

同一问题存在于旧 `useChat.addAssistantMessage` 与新 `useConversationAnswerRuntime.addAssistantMessage` 两条路径。项目空间 `project-chat.tsx` 也复制了类似深度研究流程，后续重构不能只修主页面一处。

### 4.3 修复建议

短期修复应引入 `MessageKind = "activity"` 或 `contentType = "task_progress"`，让进度说明只渲染为可折叠任务卡，不作为 assistant 正式回答持久化；或持久化为消息后保留 `taskRunId`，终态时把该消息状态改为 `superseded`，前端默认隐藏。深度研究应有自己的 `ResearchRun` 记录，保存 phase、cost、source count、错误、Artifact ID；前端只消费 `ResearchRun` 状态，不再用 Markdown 说明承担状态机。

## 5. 回答逻辑与证据链

### 5.1 现状

新 Answer Runtime 的 `AnswerMessageCard` 顺序是：标题、执行摘要、正文 sections、表格、未验证声明、证据、质量、治理、执行提案。这个顺序优于普通 Markdown，但仍有两个问题：

1. `executiveSummary` 与 `sections` 是独立字符串集合，schema 不要求每个关键结论绑定 evidence id。
2. 长回答中证据面板位于正文之后，用户需要滚到底部才能核对依据。
3. 深度研究完全绕开 `AnswerViewModel`，直接拼接长 Markdown；来源列表通常在报告尾部。

### 5.2 目标契约

所有“分析型回答”应统一到 `AnswerViewModel` 或增强版 `ResearchAnswer`：

```mermaid
flowchart LR
  Query[用户问题] --> Claim[结论 Claim]
  Claim --> Evidence[EvidenceBinding]
  Evidence --> Confidence[置信度/限制条件]
  Confidence --> Action[建议动作]
  Action --> Render[主气泡: 结论与影响]
  Render --> Side[证据抽屉/右栏来源]
```

建议 schema 至少要求：

- 每个主要结论携带 `claimId`、`statement`、`evidenceIds`、`confidence`、`limitations`。
- 每个 evidence 携带 `sourceType`、`uri`、`retrievedAt`、`excerptHash`、`verificationStatus`。
- 未验证声明必须渲染为显式标签，不能混入结论。
- 深度研究完成时产出同一结构，另附完整报告 Artifact。

## 6. 插件、智能体、搜索与浏览器链路

### 6.1 插件安装

当前存在三个入口：

1. 插件市场：精选插件安装为 `SkillRegistry` 中的 `EXTERNAL` Skill。
2. 输入框 `+` 菜单：选择已安装插件，把 `pluginSkillIds` 传给旧 `/api/chat`，服务端注入完整 `SKILL.md`。
3. 对话内 GitHub URL：`install_github_plugin` 工具先 preview 再 confirm，安装为提示词 Skill。

主要缺口：

- 新 Answer Runtime 的 `handleSend` 分支不传 `pluginSkillIds`，用户显式挂载的插件在新路径中会被静默忽略。
- 搜索路径组装 `sendMessage` 参数时也没有传插件挂载参数。
- GitHub 直通通道只抓 README，不是运行时插件；对“安装即可执行”的期望必然落差。
- 精选与社区插件信任分级存在，但缺少统一安装单、权限清单、安装结果卡与自动挂载。
- GitHub 抓取依赖 `raw.githubusercontent.com` 与 `api.github.com`，在国内网络或未认证限流场景下容易失败。

建议把插件安装从 LLM 工具调用升级为显式 UI 意图流：

```mermaid
sequenceDiagram
  User->>Chat: 发送 GitHub URL + 安装意图
  Chat->>Intent Router: 结构化意图识别
  Intent Router->>Install Service: preview(repoUrl)
  Install Service-->>UI: 安装单 + 权限 + 信任等级
  User->>UI: 确认安装
  UI->>Install Service: install(idempotencyKey)
  Install Service-->>UI: installed(skillId)
  UI-->>Chat: 自动挂载插件 + 成功卡
```

### 6.2 智能与工具执行

旧 `/api/chat` 有最多 30 轮工具循环，支持浏览器导航、截图、文本抽取、点击、输入、列表扫描和 GitHub 插件安装。这是当前最完整的执行面。但该执行面没有迁移到 Answer Runtime，也没有统一的 ToolCall UI 契约；用户只能在流式文本、toast、浏览器面板之间拼凑状态。

建议建立统一 `ConversationTaskEnvelope`：

- `taskId`、`conversationId`、`messageId`
- `intent`
- `requiredCapabilities`
- `attachments`
- `mountedSkills`
- `liveBrowserSessionId`
- `riskLevel`
- `automationLevel`
- `idempotencyKey`

普通问答、搜索、深度研究、插件安装、代码产物生成都应从同一 envelope 派生，避免某个入口新增能力后其他入口丢失。

### 6.3 动态浏览器

右侧浏览器面板已有会话 store、截图轮询、人工接管、URL 导航和工具调用。问题在于它不是所有回答的默认证据采集器：只有用户显式开启会话且请求走旧 `/api/chat` 时，模型才能使用 browser tools。若 Answer Runtime 开启，普通 `handleSend` 不透传 `liveBrowserSessionId`，浏览器闭环会中断。

建议增加 `browserPolicy`：

| 模式 | 行为 |
| --- | --- |
| off | 不启动浏览器，不访问外部页面。 |
| on-demand | 模型声明需要实时页面证据后，UI 征求用户确认。 |
| always | 已开启会话时自动附加，工具事件进对话时间线。 |
| human | 人工操作优先，AI 暂停。 |

## 7. 代码执行与右侧即时预览

### 7.1 现状

系统已有较完整的受控 Artifact 安全模型：`ArtifactRecord` 要求创建事件、回执、hash 验证后才可 ready；预览通过一次性 grant；HTML 使用 sandbox iframe 和 CSP；CSV 转表格；图片/PDF 受控展示。ConversationProjection 只在消息存在 `workflowRunId` 时查询 `ArtifactRecord` 并输出 ArtifactBlock。

但主对话缺少“产物意图”入口。用户说“生成网页 / HTML / PPT / 演示稿”时，系统不会稳定创建一个 ExecutionRun 或 ArtifactRun，也不会保证把代码、HTML 字节、PPTX 字节注册为 Artifact。结果就是模型经常只返回代码文本，右侧没有即时效果。

### 7.2 目标闭环

```mermaid
flowchart TD
  Intent[用户要求网页/HTML/PPT] --> Planner[Artifact Intent Router]
  Planner --> Plan{产物类型}
  Plan -->|HTML| HtmlBuilder[HTML 生成器]
  Plan -->|网页应用| SandboxBuilder[代码生成 + 构建器]
  Plan -->|PPT| DeckBuilder[PPTX 生成器]
  Plan -->|图表| ChartBuilder[图表渲染器]

  HtmlBuilder --> Validate[语法/安全/尺寸校验]
  SandboxBuilder --> Validate
  DeckBuilder --> Validate
  ChartBuilder --> Validate

  Validate --> Artifact[(ArtifactRecord + Receipt)]
  Artifact --> Projection[ConversationProjection]
  Projection --> RightPanel[右栏即时预览]
  RightPanel --> Summary[主气泡只给结论/使用说明/失败原因]
```

建议阶段：

1. HTML 预览：最小闭环，服务端写入 HTML Artifact，右栏 sandbox iframe 即时渲染。
2. 静态站/单页应用：构建产物 zip + 预览入口，允许只展示入口页和构建摘要。
3. PPTX/DOCX/XLSX：先支持下载卡与受控缩略图；PPT 网页化预览可后续用渲染服务。
4. 交互式代码执行：独立 Worker 池、资源限额、网络默认拒绝、写操作审批，不直接在 Next.js 主进程执行。

安全红线：

- HTML 一律服务端落盘为 Artifact，客户端 sandbox 渲染，不 `dangerouslySetInnerHTML`。
- 脚本能力默认关闭；需要交互时使用专用沙箱域名与严格 CSP。
- 长任务返回 `artifactId` 与状态，不把完整过程塞进主气泡。
- Artifact 失败必须有用户语言的原因码与重试动作。

## 8. 数据一致性与可靠性

当前主要风险不是缺少数据库模型，而是同一用户意图会被拆到不同持久化模型：

| 链路 | 状态真相 | 主要风险 |
| --- | --- | --- |
| 旧对话 | `ConversationMessage` + 前端 state | Markdown 混入执行事实，刷新与流式中断恢复依赖前端补偿。 |
| Answer Runtime | `AnswerViewModel` SSE + 快照 | 若快照失败，主 UI 与持久化可能不一致。 |
| 深度研究 | 前端 fetch + assistant 消息 | 无服务端任务状态；刷新无法续跑；进度消息污染正式消息。 |
| 搜索移交 | `SearchTask` + `/api/chat` | evidence 以字符串拼入 content，来源与结论弱关联。 |
| Artifact | `ArtifactRecord` + receipt + grant | 安全设计好，但主链路没有稳定创建入口。 |

建议新增统一 `ConversationRun` 或复用 `WorkflowRun`，让每个用户请求都有服务端任务 ID、状态、phase、error、cost、artifactIds、evidenceIds。前端消息只保留投影，不承担状态机真相。

## 9. 测试缺口

已确认存在的测试包括：

- 深度研究 API 成功、参数校验、超时、服务异常等 e2e。
- 外部插件 GitHub URL 解析、README 抓取、安装幂等等单元测试。
- Artifact 契约、存储写入、投影、预览等测试。
- Answer Runtime 路由与 SSE hook 测试。

缺少的关键测试：

1. 深度研究 UI：进度消息不得残留、终态必须替换/隐藏进度、失败态可重试。
2. 新旧路径能力对齐：`pluginSkillIds`、图片、浏览器会话、连接器、agent 上下文在两条路径结果一致。
3. 回答结构：关键结论必须含 evidence 或显式未验证标记。
4. Artifact 主链路：自然语言请求 HTML/PPT 后必须产生 ready ArtifactBlock 与预览动作。
5. 刷新与断线：Answer Runtime、深度研究、Artifact 生成在刷新或网络中断后能恢复终态。

## 10. 分阶段执行计划

### 第 0 期：止血与可验证修复，1-2 天

1. 深度研究进度消息改为独立 `activity` 渲染，不再显示为 assistant 回答；已存在的历史数据可按 `content` 前缀做迁移或只对新请求生效。
2. 为 `handleUpgradeToDeepResearch` 增加端到端 UI 测试：进度出现、完成隐藏、失败可重试。
3. 暂时在新 Answer Runtime 未补齐能力前，关闭受影响功能或显式提示降级；不要静默丢失 `pluginSkillIds`、浏览器会话、图片上下文。
4. GitHub 插件失败返回结构化原因码：`UNSUPPORTED_URL`、`NETWORK_BLOCKED`、`RATE_LIMITED`、`NOT_FOUND`、`PRIVATE_REPO`、`RISK_BLOCKED`，并提供“重试 / 打开插件市场”动作。

验收标准：重复执行深度研究 20 次，最终消息前没有残留的进度 assistant 消息；插件 URL 安装失败时用户能看到精确原因。

### 第 1 期：统一请求状态与回答契约，1 周

1. 引入 `ConversationRun` 服务端状态机：`queued -> planning -> executing -> composing -> completed/failed/cancelled`。
2. 深度研究、搜索、插件安装、Artifact 生成统一挂到该 run，不再以 assistant Markdown 承担状态。
3. 把 Answer Runtime 的请求 schema 扩展为 `ConversationTaskEnvelope`，补齐插件、浏览器、附件、连接器、agent、风险与幂等字段。
4. 逐步把深度研究结果转换成结构化 `ResearchAnswer`，主气泡显示结论与下一步，完整报告进入 Artifact 或证据抽屉。
5. 建立前端状态事件协议：`run.started`、`tool.started`、`tool.completed`、`artifact.created`、`run.completed`、`run.failed`。

验收标准：任意请求刷新后可看到服务端状态；同一 `idempotencyKey` 不重复执行；主气泡中执行过程以时间线或活动卡出现，不再是长文本。

### 第 2 期：交付物与右栏即时效果，2-3 周

1. 实现 Artifact Intent Router，识别 HTML、静态网页、PPT、DOCX、XLSX、图表、报告。
2. 第一批支持 HTML Artifact：生成 -> 校验 -> 存储 -> ready -> 右栏 sandbox 预览 -> 主气泡总结。
3. 第二批支持 PPTX/DOCX/XLSX 下载卡、元数据、缩略图与失败重试。
4. 将 ArtifactBlock 投影从“必须有 workflowRunId”放宽为“必须有 ConversationRunId + ArtifactRecord + Receipt”，但保持 ready 门禁不放松。
5. 右栏预览与主对话共享同一 artifactId；用户点击结论卡即定位右栏效果。

验收标准：用户请求 HTML 后 10 秒内出现右栏预览或明确失败原因；PPT 请求生成可下载 Artifact；关闭页面再进入仍能打开同一 Artifact。

### 第 3 期：工具执行与质量评估闭环，3-4 周

1. 将 browser tools、plugin tools、search tools 迁移到统一 Tool Runtime；每个调用产生 ExecutionEvent 与 ActionReceipt。
2. 动态浏览器支持自动按需启动与人工确认；工具事件显示在右侧执行时间线。
3. 插件安装后自动出现在本轮挂载列表，并记录 capability、权限、来源、信任等级。
4. Answer Evaluator 检查：结论是否有证据、证据是否可访问、失败是否说明下一步、Artifact 是否成功预览。
5. 建立线上可观测指标：任务完成率、工具成功率、Artifact ready 率、预览成功率、证据覆盖率、首结果时间。

验收标准：搜索、浏览器、插件、Artifact 的失败都能归因到 capability 级别；评估器能拦截无证据且未标未验证的关键结论。

## 11. 优先级建议

| 优先级 | 问题 | 原因 |
| --- | --- | --- |
| P0 | 深度研究进度残留 | 每次触发必现，直接污染正式回答。 |
| P0 | Answer Runtime 丢失挂载上下文 | 造成功能静默失败，比报错更难排查。 |
| P1 | 服务端 ConversationRun 缺失 | 刷新、续跑、幂等、审计和成本归因都受影响。 |
| P1 | Artifact 主链路未接入自然语言意图 | 右栏即时效果无法稳定交付。 |
| P1 | 插件安装体验与能力声明不一致 | URL 安装被用户理解为可执行插件，实际主要是提示词能力。 |
| P2 | 证据绑定 schema 不足 | 回答结构已有基础，但无法自动保证结论与来源强关联。 |
| P2 | 工具事件 UI 分散 | 浏览器、搜索、插件状态缺少统一执行时间线。 |

## 12. 最终建议

不要继续在 `page-client.tsx` 中按路径打补丁。当前页面已经承担了路由、意图分流、模型选择、插件、浏览器、搜索、深度研究、文件、Agent 和渲染路径等过多职责。短期修 P0 后，应把 `handleSend`、`handleSearchSend`、`handleUpgradeToDeepResearch` 收敛为一个 `ConversationRunController`：前端只提交意图与上下文，服务端返回 run 状态、证据、工具事件和产物。这样后续新增任何格式或工具，都不会再出现“旧路径能做、新路径丢失”的裂缝。

