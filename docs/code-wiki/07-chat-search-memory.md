# 07 - 对话、搜索/深度研究、记忆与定时任务

本文覆盖 HermesClaw 用户交互侧四个相互咬合的域：对话服务端管线（/api/chat）、联网搜索与深度研究报告（/api/search、/api/research）、记忆体系（Memory 分层与政策）、用户级定时任务与系统 cron。这四个域共享同一套底座：路由薄壳（apps/web/src/app/api）、服务下沉（apps/web/src/lib/server）、执行内核在 packages/agent-os（@orrix/agent-os）的 kernel / adapter / event-contracts 子模块，事件与回执经 AuditLog/ExecutionEvent/ActionReceipt 以 taskId + workflowRunId + traceId 三层关联键贯穿。按本仓库惯例，本分册只叙述职责归属，不展开已在其他分册覆盖的内容（治理定时器见 06 章，连接器与投递见 08 章）。

主要代码位置：[apps/web/src/lib/server](../../apps/web/src/lib/server)（chat/、search/、research/、scheduler/、memory/ 子目录与顶层文件）。数据库模型见 [prisma/schema.prisma](../../prisma/schema.prisma)：Memory L485、MemoryRevision L520、MemoryAccessLog L541、KnowledgeGap L561、SearchTask L2759、SearchActionReceipt L2819、SearchEvidenceRecord L2851、SearchCacheEntry L2892、SearchReport L3021、HermesCognitiveSession L3086、OpenClawDeliverySession L3144、WorkflowSession L3209、UserSchedule L3274、ScheduleExecution L3327、ResearchRenderCache L4662、CronContinuitySnapshot L4838、CronHandoffRecord L4876。事件契约类型来自 `@orrix/agent-os/event-contracts`（本仓库 packages/agent-os/src/event-contracts）。

> 说明：本仓库根目录部分 md（README 等）描述的旧包名 hermes-kernel / 旧目录与真实代码不一致，正文一律以实际文件与 `@orrix/agent-os` 包为准；个别注释沿用旧名（如 dispatch-core 头注释写 @hermesclaw/hermes-kernel），代码实际从 @orrix/agent-os/kernel 导入。

## 对话服务端管线

### 1-1 POST /api/chat 请求门卫

[route.ts](../../apps/web/src/app/api/chat/route.ts) 是刻意保持的薄门卫，只做五件事（文件头注释明确"route.ts 薄门卫重构"的迁移依据）：取真实客户端 IP（`getClientIp` 按 TRUSTED_PROXY_HOPS 从可信代理侧取值，防 x-forwarded-for 伪造）→ 限流（20 次/60s，超限 429）→ 体积硬限（`MAX_CHAT_BODY_BYTES = 25MB`，同时校验 Content-Length 与实读文本长度，防多模态 base64 撑爆内存，413）→ `validateBody` 过 `ChatMessageSchema`（Zod，异常 400）→ `buildWorkspaceContext(req)` 得到 WorkspaceContext → 调用 `handleChatPost(body, ctx, { signal: req.signal })` 并透传 AbortSignal（客户端断开即中止上游 LLM 流与工具循环，停止计费）。

业务全部在 [chat/chat-route-service.ts](../../apps/web/src/lib/server/chat/chat-route-service.ts) 的 `handleChatPost` 中，按以下顺序推进：

1. **双速路由判定（B 阶段，0ms 规则）**：`routeDualSpeed(userQuery, p.frontendPrimary)` 判定 fast/slow lane。L1 显式触发 = 前端 mode=deep_mode；L2 关键词命中（研究/报告/知识库/证据类）只返回信号，是否自动触发由环境变量 `SLOW_LANE_L2_AUTO_ENABLED` 放量（默认关闭）。默认 fast lane 直接直答，误判成本不对称是设计依据（快道误入慢道拖慢一切）。
2. **research.deliverable 异步短路**：当请求携带 taskId/workflowRunId（`isExplicitDispatch`）且 `classifyChatIntent` 判定 `deliverable + actionType=research.deliverable` 时，fire-and-forget 启动 `runResearchOrchestrator`（动态 import [workflow/research-orchestrator.ts](../../apps/web/src/lib/server/workflow/research-orchestrator.ts)）：先落占位 WorkflowRun（workflowId=research.workflow.v1），随后异步跑 8 节点研究编排，结束时把占位 run 更新为 completed/failed、把产出 SearchReport 重关联到占位 run、向事件总线 emit `run.completed` / `run.failed`（runtimeId=research-orchestrator），接口立即返回 202（kind=deliverable）。
3. **通用 deliverable 派发**：非研究交付意图走 `dispatchTaskFromChat`（[task-dispatch-service.ts](../../apps/web/src/lib/server/task-dispatch-service.ts)，TaskEnvelope 契约见 @orrix/agent-os/event-contracts）。安全要点：不再透传客户端 confirm，风险定级/审批由服务端裁决，需要人审时返回 ApprovalCheckpoint 信息，pending_approval 202 / blocked 409。派发失败写 `chat.dispatch.failed` 审计并按 `TaskDispatchError` 映射 HTTP 错误。
4. **外部上下文注入（快道）**：`injectExternalContext`（[chat-connector-service.ts](../../apps/web/src/lib/server/chat-connector-service.ts)）把 Web 搜索/连接器检索结果追加为 systemContextAppend（慢道不重复注入，由慢道三源融合统一处理）。
5. **慢道管线（C+D 阶段）**：slow lane 时 `runSlowLanePipeline`（[chat/slow-lane-pipeline.ts](../../apps/web/src/lib/server/chat/slow-lane-pipeline.ts)）调用 `executeKnowledgeRetrieval`（harness-bridge）做知识库检索，再对 KB + Web + 项目文件三源做确定性融合（零 LLM），冲突经 [chat/evidence-fusion.ts](../../apps/web/src/lib/server/chat/evidence-fusion.ts) 的 `detectConflicts`/`fuseEvidenceSources` 显式标注；空库/ACL 拒绝/降级时短路回快道（证据块为 null），证据块以 system prompt 追加方式注入（不污染 user message）。
6. **外部技能/技能注入**：`ensureVendoredSkillsForWorkspace` 把仓库内置技能幂等物化为 EXTERNAL 技能；P2 常驻目录注入已装外部技能清单（轻量 name+description，≤50 条）；P1 用户勾选 pluginSkillIds 时注入完整 SKILL.md（workspace 归属 + status=active 校验，失败静默降级）。
7. **认知会话与记忆**：`bindCognitiveSession`（[chat-cognitive-service.ts](../../apps/web/src/lib/server/chat-cognitive-service.ts)，C1+C4）创建/幂等绑定 HermesCognitiveSession + WorkflowSession；`retrieveMemoryContext`（[chat-memory-service.ts](../../apps/web/src/lib/server/chat-memory-service.ts)，C2）按 MemoryPolicy 检索记忆并回填 `HermesCognitiveSession.memoryRefs`。
8. **项目上下文机密防护**：若带 projectId，先做 P0 归属校验（id+workspaceId+deletedAt，跨工作区访问写 `chat.project.access_denied` 高危审计并 404），再经 `buildCapsuleForChat` → Context Broker（[context-security/broker/context-broker.ts](../../apps/web/src/lib/server/context-security/broker/context-broker.ts)）走受限上下文胶囊（capsule）注入，RESTRICTED 内容不进 LLM；注入动作写 `project.context.injected` 审计。熔断时由 `isContextInjectionBlocked` 兜底。
9. **SSE 输出**：最终委托 `createSseResponse`（@orrix/agent-os/kernel 导出，实现在 packages/agent-os/src/kernel/handlers/chat-handler.ts）输出流式回答，注入 openStream（包装 onDelta 测首 token 延迟、`withLlmUsageContext` 用量归因、maxTokens 8192）、loadPrompt（industry prompt + systemContextAppend）、loadGovernance、selectModel、createTrace/addTraceStep、writeLog（强制补 workspaceId）、loadLogsSummary、detectContentType、onStreamDelta（流式机密守卫）、consumeCapsule、invokeBrowserTool（browserNavigate/Screenshot/ExtractText/Click/InputText/ListInputs/ListClickables；search_platform 工具预转 navigate URL 映射表）、invokePluginTool（install_github_plugin 两段式：预览→确认→安装）、onComplete；流终止常量 `SSE_DONE = "data: [DONE]\n\n"`。流内事件协议见 @orrix/agent-os/event-contracts/answer-stream.ts（answer.started → answer.status → answer.delta* → answer.completed/partial/failed/cancelled，discriminatedUnion by type），SSE 实现细节与增量结构以 chat-handler 为准（本分册不展开）。
10. **onComplete 收尾**（多层输出护栏 + 记忆 + 回执）：`checkConfidentialLeak`（confidential-output-filter，命中写 `dialog.confidential.leak.blocked` 高危审计，且该输出**跳过**记忆写入防回泄）；`evaluateOutput`（context-security/output-dlp-gate，DLP 违规写 `llm.output.dlp.violation`）；`guardOutput` 兜底；`validateLlmMarkdownOutput` 校验 Markdown 结构。随后提取自动化 JSON（[chat/automation-extractor.ts](../../apps/web/src/lib/server/chat/automation-extractor.ts)：`extractAutomationJson` → `isScheduleConfirmation` → `extractAutomationViaLLM`），命中则经 `createScheduleViaOpenClaw`（[adapters/openclaw/cron-adapter.ts](../../apps/web/src/lib/server/adapters/openclaw/cron-adapter.ts)）创建 UserSchedule（默认 enabled=false 待用户确认，模板自动匹配 automation-templates）；写 ExecutionEvent(chat.completed, 含 firstTokenMs/totalMs)；`writeChatMemory`（C3，写 type=short/source=chat）；finalizeTrace + saveReasoningTrace；`completeCognitiveSession`。

### 1-2 意图分类

[intent-service.ts](../../apps/web/src/lib/server/intent-service.ts) 提供规则型分类器 `classifyChatIntent(content, { workspaceAutomationLevel })`（零 LLM 零延迟），返回 `IntentDecision{ decision: "answer" | "deliverable", actionType, riskLevel, rationale }`：

- `DELIVERABLE_PATTERNS`（代码修改/文件生成/研究/外部动作/数据写入/部署类关键词）命中判 deliverable 并派生 actionType；纯问答未命中 → answer（不建任务）。
- `HIGH_RISK_DELIVERABLE_PATTERN`（发送/删除/付款/转账/部署等）把 deliverable 的 riskLevel 上调。
- schedule.create 的"讨论/确认"两阶段识别（`SCHEDULE_DISCUSSION_PATTERN`）强制走 answer 路径，避免"创建定时任务"被误判为 deliverable 导致 LLM 从未被调用；由 onComplete 里 extractAutomationJson + createScheduleViaOpenClaw 完成建表。v3.00.18.04-beta 起固化。

### 1-3 会话、对话持久化与客户端兜底

| 文件 | 职责 | 关键导出 |
| --- | --- | --- |
| [chat-cognitive-service.ts](../../apps/web/src/lib/server/chat-cognitive-service.ts) | HermesCognitiveSession/WorkflowSession 绑定与收尾（幂等，同 taskId+workflowRunId 复用已有） | `bindCognitiveSession`、`completeCognitiveSession` |
| [chat-memory-service.ts](../../apps/web/src/lib/server/chat-memory-service.ts) | Chat 记忆读写编排：推理前按策略 topK 检索注入 systemPrompt（LLM 可见、用户不可见），失败不阻断 chat；推理后写 type=short 记忆 | `retrieveMemoryContext`、`writeChatMemory`、`backfillMemoryRefs` |
| [chat/chat-route-service.ts](../../apps/web/src/lib/server/chat/chat-route-service.ts) | /api/chat 业务主编排（上文 1-1） | `handleChatPost` |
| [chat/dual-speed-router.ts](../../apps/web/src/lib/server/chat/dual-speed-router.ts) | 双速路由判定（L1 显式 deep_mode / L2 关键词信号 / 默认 fast） | `routeDualSpeed`、`isL2AutoEnabled`、`DualSpeedDecision` |
| [chat/slow-lane-pipeline.ts](../../apps/web/src/lib/server/chat/slow-lane-pipeline.ts) | 慢道：KB 检索 → 三源证据融合 → system prompt 证据注入 | `runSlowLanePipeline`、`SlowLanePipelineResult` |
| [chat/evidence-fusion.ts](../../apps/web/src/lib/server/chat/evidence-fusion.ts) | 确定性证据融合与冲突检测（否定词/数字单位归一） | `fuseEvidenceSources`、`detectConflicts`、`formatConflictBlock` |
| [chat/automation-extractor.ts](../../apps/web/src/lib/server/chat/automation-extractor.ts) | 从 LLM 输出提取 [SCHEDULE_JSON] 自动化块 | `extractAutomationJson`、`extractAutomationViaLLM`、`isScheduleConfirmation` |
| [pending-conversations.ts](../../apps/web/src/lib/server/pending-conversations.ts) | 客户端本地兜底队列（localStorage，上限 50 条 FIFO；网络/权限恢复后 flush 回放） | `PendingConversation`（接口定义，模块本质前端专用，见 04 章） |
| [confidential-prompt.ts](../../apps/web/src/lib/server/confidential-prompt.ts) / [confidential-output-filter.ts](../../apps/web/src/lib/server/confidential-output-filter.ts) | 机密指令注入与输出检测 | `buildConfidentialGuardInstruction`、`checkConfidentialLeak`、`StreamingContentGuard` |

依赖说明：会话/记忆/意图的跨域承载在 Hermes Control Kernel 域；真正的工具循环（browser tools 等）由 chat-handler 消费，其执行器入口在 packages/agent-os（kernel/handlers/chat-handler.ts 与 kernel/handlers/*），浏览器/连接器执行面归属 08 章；本分册不展开。审计、推理轨迹、执行事件写入可复用 [reasoning-trace.ts](../../apps/web/src/lib/server/reasoning-trace.ts)（ReasoningTrace 表 schema L297）与 ExecutionEvent/ExecutionSummary 链路（06 章 F 组）。

## 搜索与深度研究

搜索域存在两条并行的产品路径，历史沿革复杂，先给路线图再给实现：

- **路径 A：联网搜索任务（SearchTask 执行模型）** —— 前端搜索栏/对话 research.deliverable → POST /api/search/dispatch（或收敛版 /api/search/runs）→ `dispatchSearchCore` 落 SearchTask 并异步 `executeSearchTask`（L0 静态快路径 / L1 playwright-stealth / L2 patchright / L3 人工接管四级引擎）→ 每步写 SearchActionReceipt、聚合 SearchEvidenceRecord → 前端 GET /api/search/status/[id]、/api/search/runs/[id] 轮询 → 证据供报告/回答引用。深度研究聚合综合在 [search/deep-research-engine.ts](../../apps/web/src/lib/server/search/deep-research-engine.ts)（自研引擎，预算驱动 ResearchBudget + 证据驱动停止；2026-07 Phase R 后该自研引擎不再是主路径，主路径改走 Python 子服务，见路径 B，但代码仍保留可用）。
- **路径 B：深度研究（GPT-Researcher 代理 + 四阶段）** —— 前端 deep_research 会话 → GET SSE 由 Python 子服务 apps/research-service（FastAPI :8100）承载 planner→execution→aggregator，apps/web 只做透明代理：clarify（阶段 1 澄清题）→ plan（阶段 2 方案大纲）→ stream（阶段 3，SSE 断线续传）→ render-html（阶段 4，HTML 报告，在 Node 侧生成）。同时 /api/research/start 提供"正式报告工作流"（8 节点 orchestrator 持久化 SearchReport V2）。

### 2-1 路由与服务文件清单

API 路由（apps/web/src/app/api 下，均已核实存在）：

| 路由 | 职责 |
| --- | --- |
| /api/search/dispatch | 派发联网搜索任务（mode 五意图枚举 + traceId 必填 + idempotencyKey），委托 _lib/dispatch-core.ts |
| /api/search/runs | MVP 收敛入口（depthMode=standard/enhanced），与 dispatch 等价共用 dispatch-core |
| /api/search/status/[id] | 轮询单个 SearchTask 执行状态 |
| /api/search/runs/[id] | 查询 run 详情 |
| /api/search/runs/[id]/handoff、/api/search/handoff/[id]/resolve | L3 人工接管（captcha-handoff）的发起与回灌解决 |
| /api/search/quick | 轻量关键词搜索，直调 multiSearch 聚合引擎（≤5 引擎，maxDuration 330） |
| /api/search/internal | 内部搜索聚合（供 Python research-service 凭 CRON_SECRET 复用） |
| /api/search/deep-research | 深度研究入口：noProxyDispatcher 直连 RESEARCH_SERVICE_URL/research（透传 Python，Phase R 决议） |
| /api/search/research/clarify、plan | 阶段 1/2：LLM 澄清题与方案大纲（Hermes 路由薄壳 + 审计，不持久化） |
| /api/search/research/stream | 阶段 3：把前端 EventSource GET 代理到 Python /research/stream SSE（空闲 90s 超时回收 + Last-Event-ID 断线续传，run_key 续传不重跑） |
| /api/search/research/render-html | 阶段 4：异步 Job 版 HTML 报告生成（POST 启动 Job 即返 running+cacheKey / GET ?key= 短轮询） |
| /api/search/health、/api/search/cost-stats | 搜索健康与成本统计（search-cost-tracker） |
| /api/search/reports、/api/search/reports/[id] | SearchReport V1/V2 列表与详情 |
| /api/research/start、/api/research/status | 正式报告工作流启动与状态（research-orchestrator） |

服务文件（apps/web/src/lib/server 与根 lib）：

| 文件 | 职责 | 关键导出 |
| --- | --- | --- |
| search/execute-search-task.ts | dispatch 落库后异步执行：安装三引擎 → BrowserRuntime 执行 → 每 receipt 落库 / evidencePack upsert / 状态回写 | `executeSearchTask`、`ExecuteSearchTaskInput` |
| search/deep-research-engine.ts | 自研深度研究引擎：预算驱动多轮"搜索→阅读→再搜索→综合"，multiSearch 优先、Tavily 保底、DuckDuckGo 兜底；LLM 不可用返回 degraded evidence 不伪造 | `executeDeepResearch`、`DeepResearchResult` |
| search/multi-search-engine.ts | 多引擎聚合搜索（Google/Bing/DuckDuckGo/Tavily 等，最多 5 引擎） | `multiSearch`、`formatMultiSearchResult` |
| search/search-cache.ts | 抓取/查询缓存（配合 SearchCacheEntry 表） | `search-cache` 系列 |
| search/external-search-policy.ts、outbound-query-sanitizer.ts | 外搜策略与出站查询清洗 | 策略/消毒函数 |
| search/topic-classifier.ts、temporal-query-detector.ts | 主题分类与时效查询检测 | `classifyTopic` 等 |
| search/social-connector.ts、social-media-fetcher.ts、authoritative-news-fetcher.ts、primary-sources.ts | 社媒/权威新闻/一手来源抓取（indexed-snippet 合规约束，不绕过 CAPTCHA） | 各 fetch 器 |
| search/chat-search-bridge.ts | 对话与搜索桥接（Chat 引用搜索结果） | 桥接函数 |
| search/captcha-handoff-impl.ts、search/browser-fetch.ts、exa-mcp-client.ts、tinyfish-client.ts、connector-data-source.ts | 接管实现/浏览器抓取/Exa MCP/TinyFish 客户端/连接器数据源 | 各自实现 |
| search/research-projection-builder.ts | SearchReport V2 研究投影构建 | `buildResearchProjection` 类 |
| search-cost-tracker.ts | 搜索成本统计（供 /api/search/cost-stats） | `SearchCostTracker` |
| research/render-html-job.ts | 阶段 4 后台 Job：调用 callLlmJson（180s/240s 预算）生成 HTML，结果持久化 ResearchRenderCache，进程内 Job 注册表去重，瞬时故障同配置重试一次 | `startRenderHtmlJob`、`pollRenderHtmlJob` |
| research/prompts.ts、json-extractor.ts、normalize-llm-response.ts、sanitize-llm-warnings.ts、build-html-from-sections.ts | 研究 LLM prompt 与响应净化、HTML 组装 | 各函数 |
| workflow/research-orchestrator.ts | PR-3 正式研究主编排：ResearchRequestInput → TaskEnvelope → WorkflowRun + 8 节点 → OpenClaw 执行收集 receipt/EvidencePack（计算 receiptCompleteness: complete/partial/missing）→ 持久化 SearchReport V2 / EvaluationReport / ExecutionSummary；L3/L4 建 ApprovalCheckpoint | `runResearchOrchestrator` |
| workflow/research-report-persist.ts、research-llm.ts、evaluation-report-store.ts | 报告持久化、研究 LLM 调用、评估报告存储 | 各存储/调用 |
| evidence-helpers.ts | 证据采集助手（Agent/WorkflowRun/Connector/运行健康证据） | `getAgentEvidence`、`getWorkflowRunEvidence` 等 |
| report-service.ts | 报告查询服务（/api/reports 家族共用） | 报告服务函数 |
| research-profile-governance.ts、research-profile-pack-source.ts | 研究报告 profile 治理（PR-4：复用 HarnessProposal 状态机 + previousSnapshot JSON 存 active profile，proposalType=research-report-profile 等）与 pack 源 | 治理/源函数 |
| vision-recognition-service.ts | 视觉识别服务（图片/OCR 相关调用，适配层） | 视觉服务函数 |
| lib/deep-research-report.ts、lib/strip-research-markers.ts、lib/search-chat-handoff.ts | 深度研究报告组装 / 剥离研究标记 / 搜索↔聊天交接 | 各函数 |
| lib/ppt-generation.ts | PPT 生成（pptx 组装），前端卡片见 components/pages/new/research-report-card-v2/ppt-generation-card.tsx（04 章） | PPT 生成函数 |
| lib/research/render-html-poll.ts | render-html 异步渲染客户端封装（start → 3s 轮询 → Promise，not_found 自动重 POST 自愈） | `startAndPollRenderHtml` 类 |

### 2-2 SearchTask 执行模型（路径 A 核心事实）

数据库模型（prisma/schema.prisma，行号已核实）：

- SearchTask L2759：taskId 业务唯一；intentType 五枚举（direct_url_fetch / company_discovery / official_website_validation / social_footprint_search / industry_research）；executionStatus 状态机 dispatched → static_running/browser_running/fallback_running/handoff_pending → succeeded/failed/cancelled；approvalStatus（pending/approved/rejected/expired/auto-approved）；attempts/lastFailureReason；idempotencyKey 在 workspace 内唯一（@@unique workspace_idempotency_key）；workflowRunId 可空（独立搜索任务可不挂 WorkflowRun，审计经 AuditLog.workflowRunId 追溯）；浏览器 Profile 关联 browserProfileId。
- SearchActionReceipt L2819：每条引擎尝试一个回执；outcome success/failure、sourceUrls JSON、durationMs；SEARCH-V3 补全 accessMode（public-page/indexed-snippet/official-api/human-handoff/unavailable）、engineId（static-fast-path/playwright-stealth/patchright/tavily-index…）、attempt 降级链序号、cacheHit（命中缓存仍生成回执但不重复网络请求）。
- SearchEvidenceRecord L2851：evidencePackId 业务唯一；resultSnippets/sourceUrls JSON；status complete/partial/failed + failureCount；receiptCompleteness 由回执覆盖率自动计算（H2 修复：fail-fast 与降级判定）；profile 元数据（profileId/packId/版本）可查询（H3）。
- SearchCacheEntry L2892：url_fetch / search_query 两类缓存；accessMode 区分；缓存命中仍写回执（cacheHit=true）；不缓存认证私密内容。
- SearchReport L3021：V1（bodyJson 内嵌章节）与 V2（schemaVersion=2.0 + 顶层 workflowRunId/traceId/reportRevision/promptVersion/qualityJson/presentationStatus= draft/published/degraded/withdrawn + previousRevisionId 滚动覆盖）双版共存；taskId/messageId 可空（收藏创建来源）。

执行流：POST dispatch（RBAC MEMBER）→ `dispatchSearchCore`（写审计双记录 createAuditEntry/updateAuditEntry、按 riskLevel 映射 ApprovalCheckpoint、`buildSearchTaskEnvelope` 后发执行）→ `executeSearchTask`（BrowserRuntime 内置高危门禁，approvalStatus=pending 双保险拒绝）→ 逐条 receipt 落库 → EvidenceRecord upsert → 回写 SearchTask 状态。前端 new SearchEntryBar 经 /api/search/runs 收敛；工具循环事件由 M11.2 修复映射 tool.call.progress → run.progress（ExecutionEvent 契约不接受前者）。

### 2-3 深度研究与报告链路（路径 B + /api/research/start）

四阶段（会话级、无长期持久化）与正式工作流（落库 SearchReport V2）并行：

- clarify → plan → stream：前两者由 Hermes 路由薄壳直接调 LLM（callLlmJson，maxDuration=330 容纳 fallback 链；输出先过 ClarifyResponseSchema/PlanResponseSchema 契约校验再返回）。stream 是纯 SSE 代理（不再设 300s 墙钟硬切；空闲 90s 超时 + Python 每 20s ping 心跳保活；Last-Event-ID 断线续传）。
- render-html：根因修复后改为"POST 启动后台 Job + GET 短轮询"（消除中间代理读超时掐连接）；Job 结果持久化 ResearchRenderCache（cacheKey=sha256，TTL 默认 30 天，惰性过期 + cron /api/cron/prune-render-cache 物理清理双层保障）；进程重启后轮询得 not_found → 客户端自动重 POST（服务端 in-flight 去重不双跑）；RENDER_HTML_PROMPT_VERSION 参与 cacheKey（prompt 升级不命中旧缓存）；LLM 输出经 RenderHtmlResponseSchema 契约校验，前端在 iframe sandbox 内渲染（禁 JS）。
- 报告引用与 PPT：研究报告卡（含 PPT 生成卡片）属前端组件（components/pages/new/research-report-card-v2/），渲染服务与 PPT 产物见 04 章；lib/ppt-generation.ts 供后端生成 .pptx。
- 正式报告工作流：POST /api/research/start（RBAC、workspace 隔离、idempotencyKey 防重）→ runResearchOrchestrator：OpenClaw dispatch 真实执行搜索（ExecutionAdapter，OPENCLAW_USE_MOCK 可切 mock）→ 证据从 DB 重载构造 ResearchEvidencePack → 报告/评估落库 → L3/L4 创建 ApprovalCheckpoint → 需要时建 HarnessProposal。Chat 内 research.deliverable 亦走此工作流（见 1-1 第 2 步）。契约与事件流定义在 packages/agent-os/src/event-contracts/search.ts（SEARCH_CONTRACT_VERSION=1.0.0、SearchAccessMode/SearchSourceKind/SearchFrontendPrimarySchema 等）、research-workflow.ts、research-studio.ts、research-report-profile.ts、research-projection.ts，意图路由/预算/工作流规划器在 @orrix/agent-os/kernel/search/（search-intent-router、search-policy、search-workflow-planner、research-budget，kernel 侧 06 章归类）。

## 记忆体系

### 3-1 分层模型（schema 行号已核实）

| 模型 | 行号 | 要点 |
| --- | --- | --- |
| Memory | L485 | type = short(会话级) / mid / long；content + summary；source（chat / user-explicit / …）；confidence 默认 0.8；frozen 冻结；tags JSON；version；status active/archived；可关联 project/taskId/workflowRunId |
| MemoryRevision | L520 | 记忆修订历史（KCL 知识变更日志）：version/content/summary/confidence/editedBy/reason/proposalId |
| MemoryAccessLog | L541 | 记忆访问日志：query/hit/recalledCount/sourceTaskId/sourceStep，供 hit/miss 统计与召回溯源 |
| KnowledgeGap | L561 | 知识缺口：type（missing_sop/missing_fact/missing_rule/stale_knowledge）、status open/filling/filled/dismissed、filledByTaskId |
| HermesCognitiveSession | L3086 | 认知会话：goal/inputContext/memoryRefs(JSON)/policySnapshotVersion/contextSnapshot/status 状态机 |
| OpenClawDeliverySession | L3144 | 投递会话（只存执行通道/设备，不存认知；M4 三表拆分，06/08 章） |
| WorkflowSession | L3209 | 业务封装，串联认知与投递（一个认知会话可关联多个 WorkflowSession） |

记忆读写的事实分层：Memory 表承载 agent/project/org 三级长期记忆；session 级在表内无独立承载（type=short 记录会话级）；第三方案 Supermemory 仅契约 + stub（见 3-4）；MCP 记忆能力经 @orrix/agent-os 契约（memory-capture.ts / memory-search.ts）对外暴露，本仓库不提供独立 MCP server 记忆实现。

### 3-2 服务层文件

| 文件 | 职责 | 关键导出 |
| --- | --- | --- |
| [memory-service.ts](../../apps/web/src/lib/server/memory-service.ts) | MemoryService：CRUD/搜索/访问日志已下沉 @orrix/agent-os/kernel（kernel/memory/crud.ts、search.ts、read.ts、write.ts），本层保留 audit/trace 编排与事务外快照逻辑；mid/long 内容变更必须版本化（shouldVersion 由 kernel 单一真源） | `MemoryService.createMemory/updateMemory/deleteMemory/searchMemory`、`shouldVersion`、`compressMemories`、`mergeDuplicateMemories` |
| [memory-policy-service.ts](../../apps/web/src/lib/server/memory-policy-service.ts) | workspace 级 MemoryPolicy 治理：读取/更新/审批门禁（topK 超 30 需人工审批，`TOPK_APPROVAL_THRESHOLD`；合法范围 1-50 与 SupermemoryRetrieveInputSchema.topK.max=50 对齐） | `getPolicyWithRevisions`、`DEFAULT_MEMORY_POLICY`、`TOPK_*` 常量 |
| [memory-mutations.ts](../../apps/web/src/lib/server/memory-mutations.ts) | 记忆变更操作（审计双写入口） | 变更函数 |
| [chat-memory-service.ts](../../apps/web/src/lib/server/chat-memory-service.ts) | Chat 记忆读写（见 1-3） | `retrieveMemoryContext`、`writeChatMemory` |
| [session-migration-adapter.ts](../../apps/web/src/lib/server/session-migration-adapter.ts) | M4 会话迁移适配（旧 OrchestrationSession 字段映射至三表） | 迁移适配函数 |
| memory/agent-memory-service.ts | Agent 记忆服务（Agent 上下文记忆） | Agent 记忆读写 |
| memory/memory-distill-service.ts | 梦境提炼（cron 驱动，见 3-5） | `MemoryDistillService` |
| memory/skill-forge-service.ts | 把 distill 的 skill-candidate 锻造为 LearnedSkillDraft（审批链入口） | `SkillForgeService` |
| memory/cron-continuity-service.ts | cron 连续性快照服务（见 4-3） | `CronContinuityService` |
| adapters/hermes/supermemory-adapter.ts | Supermemory 第三方适配（见 3-4） | `getSupermemoryStatus`、`ingestToSupermemory`、`retrieveFromSupermemory` |

内核承载：packages/agent-os/src/kernel/memory/（crud/read/search/write/types，P1-6 方案 A 下沉后 apps/web 只保留 audit/trace 编排）；契约在 packages/agent-os/src/event-contracts/memory-capture.ts、memory-search.ts、memory-revision.ts（MemoryRevision KCL 契约）、memory-distill.ts、supermemory.ts。

### 3-3 写入、读取与检索

- 写：Chat 收尾 `writeChatMemory`（type=short/source=chat）；高层级（mid/long）变更经 MemoryService 走 MemoryRevision 版本化；distill 把 short 证据晋升 mid（写修订 KCL 可追溯）；Memory 内容变更与修订同事务原子写入（kernel crud）。
- 读/检索：`MemoryService.searchMemory`（kernel）按 MemoryPolicy 的 retrievalStrategy（hybrid）与 topK 执行；Chat 推理前 `retrieveMemoryContext` 命中即注入 systemPrompt 末尾；MemoryAccessLog 记录 hit/miss。入口熔断：`assertContextInjectionAllowed`（context-security/emergency-circuit-breaker）在记忆检索入口把关（p0-2-6）。
- 记忆泄露堵点（2026-09-01）：confidential leak 命中的 LLM 输出不写入长期记忆库，防止泄露内容后续检索反复回流入对话上下文。

### 3-4 Supermemory 与 MCP

Supermemory 适配（[supermemory-adapter.ts](../../apps/web/src/lib/server/adapters/hermes/supermemory-adapter.ts)）为设计-only stub（M11.2）：`getSupermemoryStatus()` 恒返回 available=false、implementationStage="design-only"；`ingestToSupermemory`/`retrieveFromSupermemory` 返回 degraded + SDK_NOT_INSTALLED；集成方须先 getStatus 再降级本地 MemoryService。升级路径计划在 M12 经 packages/openclaw-adapter/src/supermemory-client.ts 实现 HTTP 调用（该文件当前不存在，待核）。对应状态路由 /api/supermemory/status。MemoryPolicy 的 topK 上限与 SupermemoryRetrieveInputSchema.topK.max 对齐（50），说明契约已预留。

### 3-5 记忆政策与后台提炼

记忆"越用越懂用户"依赖两条每日 cron（都是 GET + CRON_SECRET 鉴权 + 单 workspace 失败隔离 + 响应 ≤50 workspace）：

- memory-consolidation（每日 02:00 UTC，[api/cron/memory-consolidation/route.ts](../../apps/web/src/app/api/cron/memory-consolidation/route.ts)）：激活 `MemoryService.compressMemories`（mid → long 升格，按 workspace+projectId）+ `mergeDuplicateMemories`（long 去重融合）。
- memory-distill（每日 02:30 UTC，[api/cron/memory-distill/route.ts](../../apps/web/src/app/api/cron/memory-distill/route.ts)）：`MemoryDistillService.runDistillForWorkspace` 对滚动 24h 活跃记忆启发式分析（零 LLM），产出 insight/pattern/contradiction/skill-candidate 四类 finding；skill-candidate 联动 SkillForgeService 锻造为 LearnedSkillDraft 进入审批链（审批模式复用 ApprovalCheckpoint，见 06 章）；pattern/insight 证据中的 short 记忆晋升 mid。隐私边界：user-explicit 来源记忆不可被自动裁剪/改写/晋升（可被引用）；restricted 记忆（tags 约定 "sensitivity:restricted"/"sensitivity:sensitive" + 凭据形态正则兜底）直接排除出分析池。

### 3-6 前端与 API 面

- API：/api/memory（CRUD）、/api/memory/search、/api/memory/stats、/api/memory/gaps、/api/memory/[id]（含 /freeze、/revisions）；/api/projects/[id]/memory（项目记忆）。以上 route.ts 均已核实存在。
- 页面：apps/web/src/app/brain/ 下 memory、short-memory、mid-memory、long-memory、supermemory、knowledge、agents（含 [id]）、skills、skill-drafts、mcp、connectors、kpi 子页 + _components/memory-view.tsx 复用组件 + 主 page/layout/loading；顶层 hooks use-brain-fetch.ts。页面明细以 04 章为准。
- 会话记忆引用在 HermesCognitiveSession.memoryRefs 回填（chat 侧），勾稽链路见 1-3。

## 定时与后台任务

### 4-1 用户级定时任务（UserSchedule 执行模型）

模型（schema 已核实）：UserSchedule L3274（cronExpression、targetWorkflowTemplateId、templateId、enabled、lastRunAt/nextRunAt、notifyChannels JSON、brandKeywords——品牌舆情类模板的具体品牌参数）；ScheduleExecution L3327（status 状态机 pending → running → success/failed/skipped、triggerType cron/manual/template、workflowRunId 顶层外键约定、lastHeartbeatAt 心跳：长任务每 30s 续期，tick 检测 running 且超 600s 无心跳 → failed，索引 [status,lastHeartbeatAt] 供僵尸检测）。

路由：/api/schedules（CRUD）、/api/schedules/templates（模板）、/api/schedules/[id]（更新/删除）、/api/schedules/[id]/trigger（手动触发，RBAC MEMBER + 二次确认）、/api/schedules/[id]/executions（执行历史）、/api/schedules/[id]/executions/[executionId]/heartbeat（心跳续期）。

执行器（[scheduler/user-cron-runner.ts](../../apps/web/src/lib/server/scheduler/user-cron-runner.ts)）：每 tick SELECT enabled && (nextRunAt <= now || null) 的排程 → 逐条建 pending 执行 → running + 更新 lastRunAt → 调 workflow runtime（有 targetWorkflowTemplateId 时）或直接记录 → 收口 success/failed + 计算 nextRunAt → 审计 schedule.execution.started/completed/failed。安全护栏：单 tick 上限 `MAX_TASKS_PER_TICK=50`（防雪崩）、单任务 30s 超时、cron 解析失败标记 skipped 不阻塞他任务（cron 解析复用 [scheduler/cron-utils.ts](../../apps/web/src/lib/server/scheduler/cron-utils.ts) 的 `parseCronExpression`/`computeNextRunAt`）。Phase R 决议：自动化任务复用 Python research-service（与会话框 deep-research 同链路，上游超时 env.researchServiceTimeoutMs）。

创建侧：[adapters/openclaw/cron-adapter.ts](../../apps/web/src/lib/server/adapters/openclaw/cron-adapter.ts)（`createScheduleViaOpenClaw`）曾双路径（OpenClaw HTTP A 套 → 本地 Prisma 降级）；2026-09 拆除 A 套 HTTP 传输（真实 Gateway 无 REST API 恒 404），本地 Prisma 成为唯一主路径，函数签名保持兼容；[scheduler/automation-templates.ts](../../apps/web/src/lib/server/scheduler/automation-templates.ts) 提供自动化模板匹配（含输入模板 inputTemplate.topic）。

### 4-2 系统 cron（/api/cron/*）

全部经 `verifyCronSecret`（[cron-auth.ts](../../apps/web/src/lib/server/cron-auth.ts)，CRON_SECRET）鉴权；调度频率见 vercel.json / docker/crontab（11 章）。已核实存在的路由（17 条）：

| route | 频率（注释为准） | 职责 |
| --- | --- | --- |
| user-cron-tick | 每 1 分钟 | 用户级排程巡检（tickUserCronSchedules + scanCaseTimeouts + 可选 MCP 健康巡检，MCP_HEALTH_SCAN_ENABLED 默认关、30 分钟节流） |
| workflow-timeout | 分钟级 | 超时 WorkflowRun 清理 |
| canary-eval | 分钟级 | Canary 健康评估（06 章） |
| capability-health | 小时级 | 能力健康打分（06 章） |
| expire-leases / expire-approvals | 分钟级 | RuntimeLease 过期、ApprovalCheckpoint 过期（06 章） |
| evaluation | 分钟级 | 评估相关（06 章） |
| memory-consolidation | 每日 02:00 UTC | 记忆压缩/合并（3-5） |
| memory-distill | 每日 02:30 UTC | 记忆梦境提炼 + SkillForge（3-5） |
| cron-continuity | 每日 02:45 UTC | 连续性对账（4-3） |
| prune-render-cache | 每日 03:30 UTC 左右 | ResearchRenderCache 过期物理清理 |
| session-dualwrite-check | 每日 | Session 双写一致性校验 |
| tavily-quota-check | 每日 | Tavily 配额巡检 |
| hot-reference-refresh | — | 热门引用刷新 |
| intel-heartbeat | 分钟级 | 情报中心心跳（09 章） |
| invite-email-outbox / invite-onboarding-outbox / invite-sweep-expiry | 日/周 | 邀请邮件与过期清扫（09 章） |

进程内常驻定时器（governance-timers.ts、runtime-incident-scheduler.ts，含心跳调度 startHeartbeatScheduler）属 Agent/治理域，已在 06 章覆盖，此处仅引用；docker 自托管由 cron sidecar（crond/supercronic）同表回调，见 11 章。

### 4-3 Cron 连续性（快照与交接）

背景：cron 曾是漏跑/重跑重灾区（实例重启/超时后依赖隐式内存态）。B4 引入显式快照与交接落库（schema 已核实）：CronContinuitySnapshot L4838（snapshotId ccs- 前缀、state 六态 scheduled/running/paused/completed/failed/handed-off、cronExpression/nextRunAt/checkpointId/contextPayload JSON + 隐私 precheck 消毒、lastReceiptId 交接链指针）；CronHandoffRecord L4876（snapshotId/fromInstanceId/toInstanceId/handoffAt/reason= restart|timeout|migration|manual）。

服务 [memory/cron-continuity-service.ts](../../apps/web/src/lib/server/memory/cron-continuity-service.ts)：快照捕获（契约 parse + 隐私 precheck：内容级承载 key 拒绝 + 凭据形态 [REDACTED] 消毒，fail-closed）→ 六态状态机严格转换（handed-off/completed 终态、同态幂等）→ 交接落库 → 接管续链（新快照 lastReceiptId 指向前驱）。交接（recordHandoff）与接管（takeOver）由实例层事件（重启/超时/迁移/手动）显式触发，禁止 cron 隐式推断。对账 cron /api/cron/cron-continuity 对 UserSchedule 与快照做四向对账：捕获（enabled 无开放态快照）、恢复（paused 快照且排程恢复）、刷新（开放态元数据 keep-alive）、暂停（排程停用/删除）。契约在 packages/agent-os/src/event-contracts/cron-continuity.ts。记忆/cron 域无独立 scheduler 核心进程，统一由上述 tick/巡检补偿器承担（Serverless 超时统一委托给 Cron 巡检补偿器的治理约定）。

## 相关章节

Code Wiki 全库（docs/code-wiki/）：

- [README.md](README.md)
- [00-overview.md](00-overview.md)
- [01-architecture.md](01-architecture.md)
- [02-monorepo.md](02-monorepo.md)
- [03-database.md](03-database.md)
- [04-frontend.md](04-frontend.md)
- [05-api-server.md](05-api-server.md)
- [06-agents-governance.md](06-agents-governance.md)
- [07-chat-search-memory.md](07-chat-search-memory.md)
- [08-connectors-channels.md](08-connectors-channels.md)
- [09-growth-packs-plugins.md](09-growth-packs-plugins.md)
- [10-sidecars.md](10-sidecars.md)
- [11-run-deploy.md](11-run-deploy.md)
