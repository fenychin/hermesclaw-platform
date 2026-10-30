# 04 - 前端层（Next.js App Router 与 Web UI）

本文覆盖 HermesClaw 单体 Web 应用（`apps/web`）的 Next.js 前端：路由分组地图、组件分层、流式渲染管线、hooks 与状态管理，以及 i18n / 主题 / 错误边界等全局设施。除 API 路由（见 05-api-server.md）与少量服务端页面外，正文描述均以 `apps/web/src` 下源码为唯一依据，全部引用为从本文件出发的相对链接（`docs/code-wiki/` 上溯两级到仓库根）。

本文文件头统计（2026 年当前分支实测）：
- 技术栈：Next.js 16.2.12（App Router）、React 19.2.4、Tailwind CSS v4、TypeScript 5、next-intl 4（无 middleware）、Auth.js v5 beta、TanStack Query 5、Zustand 5（见 [../../apps/web/package.json](../../apps/web/package.json)）。
- 页面数：`src/app` 下共 94 个 `page.tsx`；组件数：`src/components` 下 204 个非测试 `.tsx`。
- UI 基础库：shadcn 风格封装 + `@base-ui/react` 原语（如 [../../apps/web/src/components/ui/popover.tsx](../../apps/web/src/components/ui/popover.tsx) 直接 `import { Popover } from "@base-ui/react/popover"`），样式类名用 CVA + tailwind-merge（`cn`）。

## 1. 入口与全局布局

### 1.1 根布局 `src/app/layout.tsx`

[../../apps/web/src/app/layout.tsx](../../apps/web/src/app/layout.tsx) 是服务端组件根布局，职责如下：

- 全局样式引入：`globals.css`，以及为 Markdown 渲染服务的 `katex/dist/katex.min.css` 与 `highlight.js/styles/github-dark.css`（rehype-katex / rehype-highlight 的样式类依赖它们，注释明确要求在根布局一次性引入，避免在动态 chunk 内二次副作用引入）。
- 内联防闪白脚本：hydrate 前按 localStorage `theme` 给 `<html>` 设 `dark` class；默认深色。
- Provider 层级：`NextIntlClientProvider`（locale/messages）→ `ThemeProvider` → `Providers`。
- Metadata/Viewport：SEO、OG 图、`robots: noindex`（工作台不做 SEO）、`theme-color` 随系统深浅切换。

### 1.2 客户端 Providers `src/app/providers.tsx`

[../../apps/web/src/app/providers.tsx](../../apps/web/src/app/providers.tsx) 组装：

- TanStack Query：`staleTime 60s`、`gcTime 5min`、`refetchOnWindowFocus: false`、仅无数据时 mount refetch。
- Auth.js `SessionProvider`：先轮询 `/api/auth/session` 预热（最长 30s，dev 期间显示“正在预热认证服务...”加载态），再把已同步 session 注入 `SessionProvider.session`，从根上消除冷编译期的 `ClientFetchError`。
- `TooltipProvider`（delay 200）。

### 1.3 错误边界

- [../../apps/web/src/app/error.tsx](../../apps/web/src/app/error.tsx)：应用级（根布局内）错误边界，`useEffect` 调 `reportError(error)` 上报，提供“重试/回到首页”。
- [../../apps/web/src/app/global-error.tsx](../../apps/web/src/app/global-error.tsx)：根布局外兜底（自带 `<html>`/`<body>`），同款 UI。
- [../../apps/web/src/app/not-found.tsx](../../apps/web/src/app/not-found.tsx)、[../../apps/web/src/app/(workspace)/error.tsx](../../apps/web/src/app/(workspace)/error.tsx)。
- 客户端上报实现：[../../apps/web/src/lib/error-reporter.ts](../../apps/web/src/lib/error-reporter.ts)（dev 仅 console；生产 `keepalive` POST 到 `/api/error-report`）。

## 2. 路由分组地图

`src/app` 下共 94 个页面。顶层目录（route group 用括号）为：`(auth)`、`(marketing)`、`(workspace)`、`admin`、`api`、`brain`、`invite`、`mobile`、`reset-password`、`rewards`、`workspace`。各分组页面数：

| 分组 | page.tsx 数 | 说明 |
| --- | --- | --- |
| (auth) | 4 | 登录/注册/忘记密码/引导绑定工作区 |
| (marketing) | 3 | 落地页 + 条款 + 隐私 |
| (workspace) | 58 | 主要业务工作台（含 settings 23 页） |
| brain | 14 | 智慧大脑中枢（含 loading/layout） |
| workspace（顶层 legacy） | 8 | 旧版会话区/运行/研究/智能体页 |
| mobile | 3 | 移动端审批/任务/通知 |
| admin | 1 | 全局管理员反馈台 |
| invite / reset-password / rewards | 各 1 | 公共落地页 |

### 2.1 (auth) 与 (marketing)

[../../apps/web/src/app/(auth)/layout.tsx](../../apps/web/src/app/(auth)/layout.tsx) 提供“左品牌底图 + 右 360px 表单”的双栏布局；页面：`login`、`register`、`forgot-password`、`onboarding`（Onboarding 绑定工作区引导）。`(marketing)` 无独立 layout，含 `(marketing)/page.tsx` 官网落地页与 `terms`/`privacy` 静态页。

### 2.2 (workspace) 主业务工作台（58 页）

[../../apps/web/src/app/(workspace)/layout.tsx](../../apps/web/src/app/(workspace)/layout.tsx) 是服务端守卫布局：校验 session → 校验用户仍存在 → 取成员关系选定工作区（显式排序：非 `"default"` 优先、其次按创建时间倒序；若偏好设置存有 `defaultWorkspaceId` 且仍属于该用户则优先）→ 重定向 `/login` 或 `/onboarding` → 渲染 `<AppShell workspaceId>`。二级/三级代表性页面：

- 仪表与工作台：`dashboard`、`recent`、`approvals`（+`[id]`）、`files`、`knowledge`（含 `media/image|video|voice`）、`knowledge-hub`。
- 项目与协作：`projects`（+`[id]`）、`foreign-trade`（`schedules`、`workflows/[id]`）、`industry-intelligence`、`industry-packs`、`workspace/automations`。
- 增长与内容工厂：`growth`（`projects/+[runId]`、`assets`、`library`、`monitor`）。
- 插件与市场：`plugins`（`admin`、`external/[id]`）。
- 邀约治理（TESTER 域）：`invite-campaigns`（+`[campaignId]`、`applications`）、`invite-onboarding`（`[bindingId]/scenarios/[scenarioId]/evidence`）。
- 设置中心（23 页，[../../apps/web/src/app/(workspace)/settings/layout.tsx](../../apps/web/src/app/(workspace)/settings/layout.tsx) 按分组渲染左导航，i18n key 驱动、支持 adminOnly/ownerOnly 可见性）：
  - 账户与计费：`profile`、`preferences`、`usage`、`billing`、`security`、`api-keys`、`secrets`。
  - 团队与企业：`team`、`system`、`devices`、`audit/receipts`、`mcp-servers`。
  - 运行时与治理：`runtime`、`runtime-approvals`、`incidents`、`harness`、`harness-governance`、`automation`、`capabilities`。
  - 模型与渠道：`models`、`channels`、`im-channels`、`industry-packs`、`agents`。

注释中明确若干页面“文件保留但侧栏隐藏”（工作空间分组、受保护密钥、API 密钥、Supermemory、AGENTS 规则），直接 URL 仍可访问。

### 2.3 workspace 顶层 legacy 分组（8 页）与 (workspace) 并存

仓库同时存在 URL 前缀相同的两套工作台布局（需如实区分）：

- 顶层 [../../apps/web/src/app/workspace/](../../apps/web/src/app/workspace/)（URL 为 `/workspace/*`）：legacy 会话工作台，使用自己的 [../../apps/web/src/app/workspace/layout.tsx](../../apps/web/src/app/workspace/layout.tsx) 与客户端 [../../apps/web/src/app/workspace/workspace-provider.tsx](../../apps/web/src/app/workspace/workspace-provider.tsx)（提供 `WorkspaceContext`：`workspaceId` 注入 + `mode: "session"|"config"`，并同样以 `Sidebar + TopBar + main` 拼装外壳）。代表页面：`workspace/chat`（新对话主入口，[../../apps/web/src/app/workspace/chat/page.tsx](../../apps/web/src/app/workspace/chat/page.tsx) 置 mode 为 session 后渲染 `NewTopicPageClient`）、`workspace/sessions`、`workspace/runs(+[id])`、`workspace/research(+[id])`、`workspace/agents/[id]`、`workspace`（根）。
- [../../apps/web/src/app/(workspace)/layout.tsx](../../apps/web/src/app/(workspace)/layout.tsx)：较新的业务页面分组（`/projects`、`/settings`、`/growth`、`/knowledge`、`/recent`、`/approvals`、`/plugins`、`/files`、`/invite-*`、`/foreign-trade`、`/industry-*` 等），服务端直接把选定的 `workspaceId` 注入 `AppShell`，不再依赖客户端二次查询。

两者视觉外壳几乎一致（Sidebar + TopBar + 右侧滚动区 + WorkspaceOverlays + Toaster），Auth.js session / 用户存在性 / 工作区绑定三重校验也一致；差异在于 legacy 布局多出 `WorkspaceProvider` 的 mode/context 语义与 dev auth bypass（`DEV_BYPASS_AUTH=true` 时注入 DB 中真实 workspace，供 E2E）。

### 2.4 brain / mobile / admin / 公共页

- `brain`：智慧大脑中枢，[../../apps/web/src/app/brain/layout.tsx](../../apps/web/src/app/brain/layout.tsx)（Sidebar + TopBar，metadata“智慧大脑中枢”）。14 页含：`brain`（总览）、`agents(+[id])`、`memory`、`short-memory`、`mid-memory`、`long-memory`、`knowledge`、`skills`、`skill-drafts`、`connectors`、`kpi`、`mcp`、`supermemory`。
- `mobile`：[../../apps/web/src/app/mobile/layout.tsx](../../apps/web/src/app/mobile/layout.tsx) 移动壳；`tasks`、`approvals`、`notifications` 三页。
- `admin`：`admin/feedback`（admin/layout.tsx 服务端管理员兜底）。
- `invite/[code]`、`reset-password`：公开落地页；`rewards`：推荐奖励页。
- 页面骨架组件：各分组自带 `loading.tsx`（dashboard/files/foreign-trade/growth/industry-*/projects/knowledge/brain/workspace/chat 等），`(workspace)` 下多个大模块（dashboard、files、projects、growth、foreign-trade、settings 子目录等）有独立 `layout.tsx` 局部导航。

## 3. 组件分层（src/components，204 个非测试 tsx）

### 3.1 ui 基础件

[../../apps/web/src/components/ui](../../apps/web/src/components/ui)：shadcn 风格、封装 `@base-ui/react` 原语 + CVA variants + Tailwind v4。已核实的清单：`button`、`badge`、`card`、`checkbox`、`dialog`、`dropdown-menu`、`input`、`label`、`popover`、`progress`、`resizable`（react-resizable-panels）、`scroll-area`、`select`、`separator`、`sheet`、`skeleton`、`sonner`（toast）、`table`、`tabs`、`textarea`、`tooltip`、`alert-dialog`，以及业务定制件 `eyebrow`（小标签）、`metric-card`、`status-pill`。全局工具类入口 `cn` 在 [../../apps/web/src/lib/utils.ts](../../apps/web/src/lib/utils.ts)。

### 3.2 layout 布局族（工作台外壳）

[../../apps/web/src/components/layout](../../apps/web/src/components/layout)：

- `app-shell.tsx`：[AppShell](../../apps/web/src/components/layout/app-shell.tsx) —— 新工作台外壳：接收服务端注入 `workspaceId` 同步进 `useUser` store；挂载 `OpenClawStreamProvider`（生产模式共享 `/api/openclaw/events` 单连接）、`useSkillEventBridge`、全局待审批单点轮询；L0/L1 分级预热侧栏数据。
- `sidebar.tsx` / `sidebar-nav-item.tsx` / `sidebar-brain.tsx` / `sidebar-growth.tsx` / `sidebar-recent.tsx`：主侧栏（导航项来自 [../../apps/web/src/config/navigation.ts](../../apps/web/src/config/navigation.ts) 的 mainNav/bottomNav/brainNav，含角色可见性、图标与说明文案）。
- `TopBar.tsx`、`AccountMenu.tsx`、`intel-banner.tsx`（行业舆情横幅，默认隐藏）、`mobile-shell.tsx`、`schedule-status-group.tsx`（最近页定时任务组）。
- `workspace-overlays.tsx`：全局覆盖层 —— `next/dynamic(ssr:false)` 懒加载 `CommandPalette`（cmdk）、`UpgradeToast`、`VersionUpdateBanner`（蓝绿发布“新版本已就绪”）。
- `keyboard-shortcuts.tsx`：全局快捷键。
- 老目录 `components/workspace`：`WorkspaceSidebar.tsx`、`ModelSelectorInline.tsx`、`ApprovalCheckpoint.tsx`、`AgentConfigDrawer.tsx`。

### 3.3 pages/new 新对话区组件族

[../../apps/web/src/components/pages/new](../../apps/web/src/components/pages/new) 承载“新对话”主界面（由 `workspace/chat` 挂载），代表组件职责：

- `conversation-area.tsx`：消息编排中枢 —— 识别消息类型并分发渲染：普通 markdown 文本、`delivery-report`、V1/V2 研究报告 marker（`<!-- RESEARCH_REPORT_V2:... -->`，经 `parseResearchReportV2`/`SearchReportBodySchema` 解析后渲染 [research-report-card-v2](../../apps/web/src/components/pages/new/research-report-card-v2/index.tsx)）、旧版 Markdown 报告兜底、`ResearchReportCard`、`PptGenerationCard`、`DeepResearchLiveCard`（SSE 实时过程）、`TaskExecutionPanel`、`ReasoningChainPanel`、`DeliveryReportCard`，以及第 3 批 Answer Runtime 投影（`AnswerMessageCard`/`AnswerStreamCard`/`AnswerErrorCard`）；另管理自动滚动/滚动锚定与路由跳转。
- `command-box.tsx`：底部输入框（模型选择、发送）；`add-menu-popover.tsx`：左侧“+”添加菜单；`quick-cards.tsx`：快捷指令卡。
- 搜索与证据：`search-entry-bar.tsx`、`search-entry-board.tsx`、`search-popover.tsx`、`search-run-status-bar.tsx`、`search-evidence-drawer.tsx`。
- 任务与执行：`task-dispatch-banner.tsx`、`task-execution-panel.tsx`、`execution-event-stream.tsx`、`execution-depth-toggle.tsx`、`execution-collapser.tsx`、`action-receipt-list.tsx`、`workflow-context-confirm-card.tsx`、`risk-confirm-dialog.tsx`、`delivery-card.tsx`、`delivery-report-card.tsx`。
- 上下文：`project-context-breadcrumb.tsx`、`industry-pack-badge.tsx`、`industry-pack-reminder.tsx`、`suggestion-panel.tsx`、`recent-panel.tsx`、`quick-workflow-form.tsx`。
- V2 报告卡子目录 `research-report-card-v2/`：`index`、`header`、`sections`、`key-findings`、`recommendations`、`compare-table`、`direct-answer`、`charts-section`、`governance-strip`、`governance-drawer`、`sources-drawer`、`ppt-generation-card`。

### 3.4 conversation 族（结构化答案/执行提案）

[../../apps/web/src/components/conversation/answer](../../apps/web/src/components/conversation/answer) 与 [../../apps/web/src/components/conversation/execution](../../apps/web/src/components/conversation/execution)：

- 答案卡族：`answer-message-card.tsx` —— 以 `AnswerViewModel` 为唯一渲染源（注释强调“不从 content 字符串推导治理/证据/状态”），按固定区块序渲染：header+状态徽章 → 执行摘要 → sections → 表格 → 未验证声明 → 证据面板/抽屉 → 质量面板 → 治理条 → 执行提案面板 → 操作条。配套 `answer-summary`、`answer-section(-list)`、`answer-table`（横向宽表）、`answer-evidence-item/panel/drawer`、`answer-decision-trail`（决策轨迹）、`answer-governance-bar`、`answer-quality-panel`、`answer-unverified-claims`、`answer-status-badge`、`answer-error-card`、`answer-copy-button`、`answer-recovery-banner`、`answer-card-error-boundary`、`answer-stream-card.tsx`（流式帧累积渲染）、`answer-card-skeleton`、`answer-empty-evidence-state`。
- 执行提案族（第 4 批 4.3）：`execution-proposal-panel.tsx` 与 `execution-proposal-card`、`action-bar`（dispatch/cancel/rollback）、`confirm-dialog`、`cancel-dialog`、`rollback-panel`、`recovery-banner`、`receipt-summary`、`governance`、`evidence`、`status-badge`、`blocked-state`、`event-timeline`、`step-list`。
- 顶层：`conversation-blocks-renderer.tsx`（`ConversationProjectionRenderer` 投影渲染）、`artifact-preview.tsx`。

### 3.5 其它组件目录

- `common`：`markdown-renderer`、`streamdown-renderer`、`html-preview-sidebar`（见第 4 节）、`thinking-block`（思考折叠卡）、`external-link-guard`、`evidence-badges`、`execution-status-bar`、`page-header`、`skeleton-*`、`empty-state`、`status-badge/agent-status-badge/risk-badge/automation-badge`、`version-update-banner`、`pack-upgrade-modal`、`upgrade-toast` 等。
- `marketing`：落地页 Hero/Problem/Architecture/Governance/IndustryPack/CTA + `MarketingNav/Footer`。
- `pages/brain`：`skills-catalog`、`memory-search-panel`、`memory-revision-panel`；`pages/recent`、`pages/files`（files-page-client）、`pages/industry-intel-topbar`、`panel-1..5`（行业情报大屏板块）、`command-ticker`、`threat-alert-modal` 等。
- `growth`：内容工厂 UI（`pipeline-stepper/workbench`、`factory-steps`、`shot-candidate-grid`、`video-approval-card`、`hot-reference-*`、`outbound-conversation-flow`、`run-status-bar`、`cost-meter`、`compliance-trust`、`chat-creator-dialog`、`growth-nav`）。
- `browser`：`screencast-browser-panel`、`live-browser-panel`、`vnc-browser-panel`；`agents/AgentCreationWizard`；`governance/GovernanceEvidencePanel`；`feedback/feedback-dialog`；`m8/AuditTracePanel`；`industry-packs/ConfirmModal`；`search`：`search-result-card`、`deep-research-progress`。
- 附带说明：[../../apps/web/src/components/command-palette.tsx](../../apps/web/src/components/command-palette.tsx) 由 overlay 懒加载（⌘K 触发）。

## 4. 渲染管线（Markdown / SSE / 流式答案）

### 4.1 StreamdownRenderer（真身是 react-markdown）

[../../apps/web/src/components/common/streamdown-renderer.tsx](../../apps/web/src/components/common/streamdown-renderer.tsx)（文件名沿袭历史，源码注释记录弃用 streamdown 库的决策：2.5.0 代码块换行符丢失 bug）实际基于 `react-markdown` v10 + `remark-gfm` + `remark-math` + `rehype-katex` + `rehype-highlight`：

- 组件级常量 `REMARK_PLUGINS`/`REHYPE_PLUGINS` 提为模块常量，保证 memo 稳定引用（流式每帧重建 props 会使分段缓存失效）。
- 分段渲染（`splitStableSegments`，源自 [../../apps/web/src/lib/streaming-markdown.ts](../../apps/web/src/lib/streaming-markdown.ts)）：稳定段（非末段）内容不再变化 → `StreamdownSegment` 的 `memo` 跳过重解析，每帧成本 O(尾段)；尾段加 `streaming-tail` class 挂载光标动画。
- 内容预处理链：`extractThinkingBlocks`（content 内 `<think>` 兜底提取）→ `stripInternalReasoningHeaders`（见 4.4）→ 流式中 `repairStreamingMarkdown`（闭合暂态语法）/ 完成态 `neutralizeStrayTildes`（防 `7~10°C` 被 GFM 误判删除线，两者幂等）。
- 思考来源优先级：SSE `reasoning` 帧 > content 内提取，最终由 `ThinkingBlock` 折叠渲染。
- 组件定制：代码块 → `CodeBlock`；表格 → `MarkdownTableBlock`（ResizeObserver 检测超宽后出现“可左右滑动”提示）；图片 `loading=lazy` + `referrerPolicy=no-referrer`；外链 → `ExternalLinkGuardModal` 确认；`[来源N]` 式报告引用以 muted 色渲染。
- 上下文 `CodeBlockStreamingContext` 把 `isStreaming` 下发给代码块，实现“流式结束瞬间自动折叠”。

### 4.2 CodeBlock：语言标签 / 下载 / 复制 / HTML 预览（眼睛）/ 超长折叠

代码块交互全部内聚在 [streamdown-renderer.tsx 的 CodeBlock](../../apps/web/src/components/common/streamdown-renderer.tsx)：

- 语言标签：从 `code` 子节点 className 提取 `language-(\S+)`，标题栏左侧显示 `language || "code"`。
- 复制（clipboard）/ 下载（`code.<lang>` 文件，语言缺省 txt）。
- 眼睛预览（2026-09-06 新增）：`language` ∈ {html, htm, xhtml, html+svg, svg, xml} 才渲染 `Eye` 按钮，点击调 `useHtmlPreviewStore.getState().openPreview(codeContent, { title, key })`（key 稳定复用 iframe）。
- 超长折叠（2026-09-06 新增）：`COLLAPSE_LINE_THRESHOLD = 24` 行；`isLongCode` 时生成完成后默认折叠（流式期间保持展开），用户手动展开/折叠后 `userCollapsed` 覆盖自动逻辑；折叠态带底部渐变遮罩与“展开代码”浮层。
- 退役说明：注释记录 V1“报告折叠卡片”已随 Gemini 双栏 studio 下线。

真正的“眼睛”预览浮层在 [../../apps/web/src/components/common/html-preview-sidebar.tsx](../../apps/web/src/components/common/html-preview-sidebar.tsx)：右侧非模态边栏，`sandbox=""`（空特性=禁脚本/弹窗）的 iframe，用 blob URL 渲染（规避 srcDoc 沙箱拒绝连接），支持全屏、下载 `.html`、ESC/X 关闭；状态存于 [../../apps/web/src/stores/html-preview-store.ts](../../apps/web/src/stores/html-preview-store.ts)。

### 4.3 MarkdownRenderer：懒加载包装与降级

[../../apps/web/src/components/common/markdown-renderer.tsx](../../apps/web/src/components/common/markdown-renderer.tsx) 是渲染器的对外入口：

- `next/dynamic(ssr:false)` 加载 `streamdown-renderer`（独立 chunk）。
- 外层 `MarkdownErrorBoundary`：渲染异常不白屏，携带 `content` prop 直接降级纯文本。
- ChunkLoadError 自动重试（最多 3 次，import 带 5s 超时；Turbopack dev 热更后 chunk hash 失效场景），失败提供手动重试按钮，并写 `conversation.render.fallback_used` 审计（dev console.warn）。
- 相关实现注释（“为什么不用 Streamdown”“为什么用 react-markdown”）记录在 streamdown-renderer.tsx 头部注释，修订历史清晰可读。

### 4.4 内容安全：normalize-markdown

[../../apps/web/src/lib/normalize-markdown.ts](../../apps/web/src/lib/normalize-markdown.ts) 已从“自研格式猜测管线”裁撤为纯内容安全职责，仅保留 `stripInternalReasoningHeaders`：按标题位置三区处理 LLM 泄露的内部推理标题（首部区 30% 截断推理小节、尾部区 30% 截断其后内容、中部区视为合法标题原样保留）；只在代码块外匹配，不匹配 “Reasoning/Thinking” 等常见英文词以免误伤。

### 4.5 SSE 与流式答案适配

- [../../apps/web/src/lib/sse-parser.ts](../../apps/web/src/lib/sse-parser.ts)：通用 `parseSSEStream(reader, { onData, onDone, onParseError, doneMarker })`，逐行解析 `data: JSON\n\n`，`data: [DONE]` 收尾，跨 chunk 残行缓冲；可复用于 `/api/chat`、`/api/openclaw/events` 等全部 SSE 端点。
- [../../apps/web/src/lib/client/answer-stream-adapter.ts](../../apps/web/src/lib/client/answer-stream-adapter.ts)：`consumeAnswerStream(response, callbacks, signal)` 消费 `/api/conversations/respond`—— 每帧经 `AnswerStreamEventSchema` Zod 校验，事件类型分派（`onStarted/onStatus/onDelta/onReasoning/onCompleted/onPartial/onFailed/onCancelled/onEvent/onValidationFailed/onDone`），终事件集 `completed/partial/failed/cancelled` 自动结束，支持 `AbortSignal` 取消（客户端断开 → 服务端回 `answer.cancelled`），SSE 中断后可用 requestId 查询快照；文件头注释明确 5 条“禁止”（不得在 adapter 内决定状态/渲染/调 provider/伪造字段）。
- [../../apps/web/src/lib/client/event-bus.ts](../../apps/web/src/lib/client/event-bus.ts)：客户端轻量进程内 pub/sub `clientEventBus`，主题 `<domain>.<verb>`（skill.created/updated/deleted/activated/deactivated/status.changed/reload.requested、skill.binding.changed、agent.updated），供 Zustand store / 组件 / useQuery 间失效广播；skill-store 与 app-shell 的 `useSkillEventBridge` 依赖它自动 refetch。
- 流相关常量：[../../apps/web/src/lib/streaming-constants.ts](../../apps/web/src/lib/streaming-constants.ts)（重连次数/退避/轮询间隔/终态集）。
- 消费端 hook/context：`use-deep-research-stream`、`use-answer-runtime-stream`、`use-execution-proposal-stream`、`use-runtime-instances-sse`、`use-intel-stream`、`contexts/openclaw-stream-context.tsx` 等（见第 5 节）。

## 5. hooks 与状态管理

### 5.1 数据分层约定

[../../apps/web/src/stores/index.ts](../../apps/web/src/stores/index.ts) 注释给出前端状态铁律：服务端数据一律交 TanStack Query；Zustand 只承载 UI / 客户端交互态（[ui-store.ts](../../apps/web/src/stores/ui-store.ts) 头注原文：“Zustand 仅承载 UI / 客户端状态；服务端数据一律交由 TanStack Query 管理”）。旧版三个 store 严格三域（agentConfigStore 只持配置态、sessionStore 只持消息/执行事件、sessionContextStore 只作跨域 agentId 桥），注释明确禁止在前端 store 引入后端安全授权字段。

### 5.2 核心对话状态机 useChat

[../../apps/web/src/hooks/useChat.ts](../../apps/web/src/hooks/useChat.ts)（~1500 行）是“新对话”区的主状态机：

- `Message` 模型：role/content/timestamp + 关联字段 `contentType`（后端 SSE 显式打标，前端不做猜测）、`taskId`、`workflowRunId`、`traceId`、`trace`。
- 职责：封装 `POST /api/chat` 的 SSE 读取（复用共享 `parseSSEStream`）、消息追加、状态管理与中断控制，完成后自动持久化对话（`persistConversation` 带并发锁）；消息 id 由 `genMessageId()` 生成 `msg-${crypto.randomUUID()}`（前缀 + UUID，可回放可对账）。
- 健壮性：SSE 断流指数退避重连（最多 6 次，复用 `useExecutionEvents` 模式），重连耗尽降级 HTTP 轮询工作流状态（轮询 36 次 ≈ 3 分钟超时）；暴露 `reconnectStatus: idle|reconnecting|fallback-polling`。
- 返回值：`messages / setMessages / isStreaming / streamingContent / streamingReasoning / error / sendMessage / stopStreaming / clearMessages / loadConversation / addUserMessage / addAssistantMessage / conversationId / pendingCount / flushPending / currentTrace / reconnectStatus / deniedResources`（deniedResources 为 Context Broker 资源拒绝通知，UI 渲染 banner）。
- deliverable 模式：识别 `/api/chat` 结构化 payload（`DeliverableResponseData`）后把 taskId/workflowRunId/traceId 写回 assistant message；研究报告经 `serializeResearchReportV2` 序列化为 `<!-- RESEARCH_REPORT_V2:... -->` marker 由 conversation-area 解析。

### 5.3 常用业务 hooks（已读源码核实）

- `use-search-run.ts`：联网搜索一次性 run 协调（taskId 由 hook 生成、轮询 `/api/search/status/[id]` 3s/上限 60s、状态机 `SearchRunPhase`、高危门禁由调用方读 `policy.requiresApproval`）。
- `use-tasks.ts`：任务列表/创建/更新 mutation（queryKey `['tasks', workspaceId, filters]`、staleTime 30s、乐观更新）。
- `use-brain-fetch.ts`：受控 fetch 封装（data/loading/error/refetch，竞态清理）。
- `use-workspace.ts`：`/api/workspace/members` 的 TanStack Query 封装，映射成员 DTO → `WorkspaceMember`。
- 其余存在且与上述同族：`use-user`（客户端用户 store，`setWorkspaceId`）、`use-reports`、`use-recent-records`、`use-pending-approvals-polling`（全局审批数单点轮询）、`use-workspace-role`、`use-model-preference`、`use-execution-proposal(+stream)`、`use-answer-execution-proposal`、`use-answer-runtime-stream`、`use-runtime-instances-sse`、`use-tasks`/`use-task-execution`、`use-memory-policy`、`use-content-factory`、`use-foreign-trade-*`、`use-clipboard`、`use-media-query` 等（hooks 目录共 80+ 文件）。

### 5.4 stores 一览（读 index 与源码核实）

| store | 职责（源码头注核实） |
| --- | --- |
| [session-store.ts](../../apps/web/src/stores/session-store.ts) | 纯前端会话消息列表 + SSE 执行事件环形缓冲（上限 300 条，O(1) 去重索引）+ `EventStreamStatus`（disconnected/connecting/connected/reconnecting/fallback-polling/idle）+ isStreaming |
| [agent-store.ts](../../apps/web/src/stores/agent-store.ts) | 智能体列表/筛选/选中态/CRUD（数据源 `/api/agents`；删除需 confirm 二次确认） |
| [agent-config-store.ts](../../apps/web/src/stores/agent-config-store.ts) | 新对话可选智能体模板摘要 + 选中态（只持配置态） |
| [project-store.ts](../../apps/web/src/stores/project-store.ts) | 项目列表/搜索/筛选/选中/创建 |
| [skill-store.ts](../../apps/web/src/stores/skill-store.ts) | 技能库缓存 + 事件桥（订阅 clientEventBus 自动失效）+ 新鲜度时间戳 |
| [session-context-store.ts](../../apps/web/src/stores/session-context-store.ts) | 跨域桥：`initSession(agentId, workspaceId)` 建会话并持 `SessionContext`（只传 agentId 字符串） |
| [trade-store.ts](../../apps/web/src/stores/trade-store.ts) | 外贸模块：询盘/市场情报/报价/Harness 提案列表与筛选（真实 API，已清 mock） |
| [connector-store.ts](../../apps/web/src/stores/connector-store.ts) | 连接器列表 + 连接/断开（PATCH `/api/connectors`） |
| [ui-store.ts](../../apps/web/src/stores/ui-store.ts) | 纯 UI：sidebar 折叠、移动端 overlay、命令面板、通知、话题附件、OpenClaw 执行状态快照 |
| [workflow-execution-store.ts](../../apps/web/src/stores/workflow-execution-store.ts) | 工作流实例执行进度/步骤状态/输入输出（不持久化） |
| [html-preview-store.ts](../../apps/web/src/stores/html-preview-store.ts) | 代码块 HTML 预览浮层状态 |
| [industry-intel-store.ts](../../apps/web/src/stores/industry-intel-store.ts) | 行业情报（存在；供 intelligence 页） |

## 6. i18n / 主题 / 其它全局设施

### 6.1 i18n（next-intl，无 middleware）

- 语言包在 `apps/web/messages/{zh-CN,en-US,zh-HK}.json`（根布局 metadata 默认 zh_CN）。繁体中文为港式 zh-HK（2026-10-21 由台湾腔 zh-TW 迁移，存量 cookie/偏好值由 `normalizeLocale` 兼容归一化）。
- [../../apps/web/src/i18n/locales.ts](../../apps/web/src/i18n/locales.ts)：`LOCALES`/`Locale`/`isLocale`/`normalizeLocale` 纯函数（客户端安全，旧 `zh-TW` 值归一化为 `zh-HK`）。
- [../../apps/web/src/i18n/request.ts](../../apps/web/src/i18n/request.ts)：`getRequestConfig` 从 `lang` cookie 读语言（非法/缺失回退 zh-CN），messages 按 locale 动态 `import()` 避免全量打包。
- [../../apps/web/src/i18n/routing.ts](../../apps/web/src/i18n/routing.ts)：`localePrefix: "never"` —— URL 不带语言段（`/settings/preferences` 而非 `/zh-CN/...`）。
- [../../apps/web/src/i18n/lang-cookie.ts](../../apps/web/src/i18n/lang-cookie.ts)：`setLangCookie` 统一写 cookie（偏好页与账号菜单共用同一入口）。

### 6.2 主题

[../../apps/web/src/components/theme-provider.tsx](../../apps/web/src/components/theme-provider.tsx)：`dark|light|system` 三态；默认深色（未存储/未知一律 dark）；localStorage key `theme` 与根布局防闪白脚本一致；system 模式订阅 `prefers-color-scheme`；setTheme 即写即生效；解析主题变化后同步 `<meta name="theme-color">`（读 body 计算背景色，避免硬编码）。全局 CSS 集中在 `src/app/globals.css`（Tailwind v4 语法 + design token），layout.tsx 另有 katex 与 highlight.js 主题引入（见 1.1）。

### 6.3 其它全局设施

- 模型/导航/站点配置：`src/config/models.ts`（可选模型列表 + 默认模型单一数据源，供 CommandBox `ModelSelectorInline`、`useModelPreference`、`/api/chat` 策略路由共用，字段含 provider/version/feature/modelId/apiModelId/tier/badge/available）、`src/config/navigation.ts`（mainNav/bottomNav/brainNav/recentNav）、`src/config/site.ts`。
- 契约：`src/contracts/index.ts`、`src/types/*`（answer-ui、chat、harness、workflow、trade、memory 等前端 DTO 类型）；客户端 API 封装 [../../apps/web/src/lib/api-client.ts](../../apps/web/src/lib/api-client.ts)。
- 前端其余关键 lib：`api-client`、`client/event-bus`、`client/answer-stream-adapter`、`sse-parser`、`streaming-markdown`、`streaming-constants`、`normalize-markdown`、`extract-thinking-blocks`、`ppt-generation`、`date-utils`、`country-utils`、`branding` 等；客户端仅可引用其中无 `server-only` 的部分（服务端设施见 05-api-server.md）。

## 相关章节

本文是 Code Wiki 的一个分册，全部文件如下：

- README.md（总入口）
- 00-overview（项目全景）
- 01-architecture（架构总览）
- 02-monorepo（Monorepo 与包管理）
- 03-database（数据库 schema 与迁移）
- 04-frontend（本文：前端层）
- 05-api-server（API 与通用服务端设施）
- 06-agents-governance（Agent 与治理）
- 07-chat-search-memory（会话/搜索/记忆）
- 08-connectors-channels（连接器与 IM 渠道）
- 09-growth-packs-plugins（增长/行业包/插件）
- 10-sidecars（边车服务）
- 11-run-deploy（运行与部署）
