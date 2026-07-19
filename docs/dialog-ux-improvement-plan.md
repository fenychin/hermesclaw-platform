# 对话框 UX 改进 Plan

> 协议：`docs/ai-task-protocol.md`
> 版本：v0.2
> 日期：2026-07-19
> 来源：用户在 Phase 4 验收后提出的 4 个新增对话框 UX 问题
> 状态：**Phase UX-1/2 已完成，待验收；UX-3/4 待执行**

## 1. 背景与目标

用户在人工测试 Phase 1-4 修复时，提出对话框在「输入后的等待反馈」「任务执行/推理过程展示」「执行详情/推理链路错误提示」「外部链接点击反馈」四个维度的 UX 问题。本 Plan 旨在：

- 减少用户等待焦虑（输入后立即显示 LLM 思考提示）
- 降低视觉混乱（任务执行与推理过程默认折叠为极简入口）
- 消除错误误导（修复「执行详情暂不可用」「Trace not found」）
- 提供明确反馈（外部链接点击前/后验证可达性）

## 2. 问题清单

| 编号 | 问题 | 当前表现 | 期望表现 |
|---|---|---|---|
| UX-1 | 输入后窗口静态，用户以为卡死 | `AnswerStreamCard` 仅显示「Hermes 正在处理」+ 阶段文案（planning/composing/validating/evaluating），无明显「思考中」动态提示 | 输入后立即显示动态思考提示；参考内容/思考过程折叠在主答案下方，不挤占主对话 |
| UX-2 | 任务执行条/推理过程条视觉混乱 | `TaskExecutionPanel`、`ReasoningChainPanel` 以带 border/背景/进度条的「条框」形式存在，即使折叠也占视觉空间 | 默认折叠为极简入口（一行标题+箭头），无 border/背景/进度条；需要时再展开 |
| UX-3 | 「执行详情暂不可用」「推理链路加载失败：Trace not found」 | `ConversationProjectionRenderer` 在 projection 查询失败时显示黄色「执行详情暂不可用」；`ReasoningChainPanel` 拉 `/api/reasoning-traces/[traceId]` 返回 404 | 仅在真正服务端错误时显示降级提示；正常流程下 trace 应被持久化并可查询 |
| UX-4 | 外部链接是「假连接」，点击无结果反馈 | Markdown/研究报告/证据中的外部链接直接 `<a target="_blank">` 或已有弹窗但无可达性验证；用户点击内网/无效 URL 后浏览器空白/超时 | 点击外部链接先弹验证窗，确认/验证后再打开；不可达链接给出明确反馈 |

## 3. 边界与影响分析

### 3.1 是否触碰协议中必须停止的边界

| 边界类型 | UX-1 | UX-2 | UX-3 | UX-4 | 备注 |
|---|---|---|---|---|---|
| 新增 UI 组件 | ✅ 是 | ✅ 是 | ❌ 否（修改现有） | ✅ 是（新增链接验证弹窗/Hook） | 问题1/2/4 都涉及 UI 调整，按协议需用户批准 |
| API 路由改动 | ❌ 否 | ❌ 否 | ⚠️ 可能 | ⚠️ 可能 | UX-3 可能需要服务端持久化 trace；UX-4 若做服务端可达性验证需新增 API |
| schema/prisma 改动 | ❌ 否 | ❌ 否 | ❌ 否（现有 `reasoningTrace` 表） | ❌ 否 | — |
| Hermes/OpenClaw 边界 | ❌ 否 | ❌ 否 | ⚠️ 可能（chat route 持久化 trace） | ❌ 否 | UX-3 需确认 `chat/route.ts` 是否把 trace 写入 DB |
| Industry Pack | ❌ 否 | ❌ 否 | ❌ 否 | ❌ 否 | — |

### 3.2 涉及的文件

**UX-1 / UX-2（UI 折叠与思考提示）**：
- `apps/web/src/components/conversation/answer/answer-stream-card.tsx` — 增加流式思考提示
- `apps/web/src/components/pages/new/conversation-area.tsx` — 调整流式/完成后 `TaskExecutionPanel`、`ReasoningChainPanel` 的渲染位置与默认折叠
- `apps/web/src/components/pages/new/task-execution-panel.tsx` — 极简折叠入口样式
- `apps/web/src/components/pages/new/reasoning-chain-panel.tsx` — 极简折叠入口样式

**UX-3（Trace 错误）**：
- `apps/web/src/components/conversation/conversation-blocks-renderer.tsx` — `FallbackNotice` 触发条件
- `apps/web/src/components/pages/new/reasoning-chain-panel.tsx` — 404 错误降级文案
- `apps/web/src/hooks/use-task-execution.ts` — `useReasoningChain` 错误处理
- `apps/web/src/app/api/reasoning-traces/[traceId]/route.ts` — 可能需确认 trace 查询逻辑
- `apps/web/src/app/api/chat/route.ts` — 可能需补充 trace 持久化逻辑
- `apps/web/src/lib/server/reasoning-trace.ts` — 可能需补充 finalize + persist 调用

**UX-4（外部链接验证）**：
- 新增 `apps/web/src/components/common/external-link-guard.tsx`（或复用现有 Dialog）
- 新增 `apps/web/src/hooks/use-link-verification.ts`（前端协议检查）
- 可能新增 `apps/web/src/app/api/link-check/route.ts`（服务端 HEAD 代理验证）
- `apps/web/src/components/common/streamdown-renderer.tsx` / `markdown-renderer.tsx` — 拦截 Markdown 链接点击
- `apps/web/src/components/pages/new/research-report-card.tsx` — 来源链接替换
- `apps/web/src/components/pages/new/research-report-card-v2/sources-drawer.tsx` — 来源链接替换
- `apps/web/src/components/search/search-result-card.tsx` — 搜索来源链接替换
- `apps/web/src/components/conversation/answer/answer-evidence-item.tsx` — 证据 URI 替换

## 4. 修复方案

### UX-1：输入后立即显示 LLM 思考提示

当前 `AnswerStreamCard` 已显示阶段文案（planning/composing/validating/evaluating），但用户感知为「静态」。改进：

1. 在 `AnswerStreamCard` 顶部增加动态闪烁的「思考中…」徽标 + 当前阶段高亮
2. 阶段文案改为更拟人化的「正在分析你的需求…」「正在检索参考…」「正在组织回答…」
3. 流式过程中，参考内容与思考过程不直接展开在主答案下方，而是等完成后以折叠入口形式沉淀

### UX-2：任务执行与推理过程默认极简折叠

当前 `TaskExecutionPanel` 和 `ReasoningChainPanel` 即使折叠也带有 `rounded-xl border`、背景色、进度条。改进：

1. 默认折叠状态改为纯文本行：`<Brain size={3} /> 查看 AI 推理过程 · 3 步` + 右侧 chevron
2. 移除 border/背景/进度条，仅在下划虚线或 hover 时提示可点击
3. 展开后内部保留现有分组/列表，但容器本身不带「条框」外观
4. 流式过程中若数据为空，不显示面板（避免「0/0 步已完成」空条框）

### UX-3：修复「执行详情暂不可用」与「Trace not found」

需要分两步诊断：

1. **前端误判**：`conversation-blocks-renderer.tsx` 的 `ProjectionLoader` 已处理 `isNotFound` 静默渲染，但需确认所有触发路径是否仍正确
2. **后端未持久化**：`ReasoningChainPanel` 的 traceId 来自 SSE `liveTrace` 或消息 metadata。若完成后该 traceId 未写入 `prisma.reasoningTrace`，则 `/api/reasoning-traces/[traceId]` 返回 404
   - 需在 `chat/route.ts`（旧路径）和 `agent-wizard-service.ts` / `research-orchestrator.ts` 等完成时调用 trace 持久化
   - 若后端确认 trace 不应持久化，则 `ReasoningChainPanel` 不应在完成后尝试从 `/api/reasoning-traces` 拉取，而只使用 `liveTrace` / workflowRun 状态

### UX-4：外部链接验证后再显示/打开

两种方案：

**方案 A：前端轻量验证（推荐先做）**
- 弹窗显示链接，前端仅做协议/域名黑名单检查（拒绝 `javascript:` / `data:` / `file:`）
- 点击「打开」后在新标签页打开，但弹窗增加提示「如页面无法访问，请检查网络或联系管理员」
- 优点：无后端改动，无 CORS 问题
- 缺点：无法真正验证链接可达性

**方案 B：服务端可达性验证**
- 新增 `POST /api/link-check`，服务端通过 Node `fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(5000) })` 代理验证
- 弹窗显示验证状态：检查中 / 可达 / 不可达
- 只有可达时才启用「打开」按钮
- 优点：真实反馈
- 缺点：新增 API，涉及 SSRF 防护（需用现有 `ssrf-guard`），延迟 1-5 秒

## 5. 验收标准

- [ ] 输入问题后 500ms 内出现动态「思考中」提示
- [ ] 主答案区域只显示用户关心的最终答案/流式正文
- [ ] 任务执行与推理过程默认显示为一行折叠入口，无 border/背景/进度条
- [ ] 普通 LLM 问答（无 workflowRun/trace）不显示任务执行/推理过程空条框
- [ ] 「执行详情暂不可用」只在 projection API 真正报错时出现（非 404 / 非未启用）
- [ ] 深度研究/快捷工作流完成后，「查看 AI 推理过程」能正常展开，无「Trace not found」
- [ ] 外部链接点击出现验证弹窗，无效/危险协议被拦截并提示
- [ ] TypeScript 0 增量错误；相关测试通过

## 6. 执行节奏

- **Phase UX-1/2**：完成 UI 折叠与思考提示（仅前端）
- **Phase UX-3**：诊断并修复 trace 持久化/查询（可能涉及后端）
- **Phase UX-4**：实现外部链接验证弹窗（前端；若选方案 B 则加后端）
- **Phase UX-5**：运行 typecheck / lint / test，输出验收报告

每 Phase 完成后暂停等待验收。

## 7. 需要用户决策

1. **UX-3 是否允许修改 `chat/route.ts` 等后端文件以持久化 trace？**（涉及 Hermes 边界）— 已获批：允许修改后端
2. **UX-4 选择方案 A（前端轻量）还是方案 B（服务端可达性验证）？**（涉及新增 API）— 已选择：方案 A
3. 是否接受先执行 UX-1/2（纯 UI），UX-3/4 待进一步诊断后分 Phase 执行？— 已获批：按 Phase 执行

## 8. 变更记录

### v0.1 → v0.2（2026-07-19）Phase UX-1/2 完成

- **UX-1 输入后动态思考提示**
  - `answer-card-utils.ts`：`getPhaseLabel` 文案更拟人化（"正在分析你的需求…"/"正在组织回答…"/"正在校验内容…"/"正在评估回答质量…"）
  - `answer-stream-card.tsx`：Header 增加脉冲 Sparkles 徽标 + "Hermes 正在思考…" 文案；当前阶段用蓝色高亮徽章展示
  - `conversation-area.tsx`：旧路径流式输出无正文时显示动态思考提示（脉冲徽标 + "Hermes 正在思考…"）
- **UX-2 任务执行/推理过程极简折叠**
  - `task-execution-panel.tsx`：移除 `rounded-xl border bg-muted/30` 条框外观；header 改为纯文本行；移除进度条；流式空数据返回 `null`
  - `reasoning-chain-panel.tsx`：移除条框外观；header 改为纯文本行；删除 `StreamingSkeleton` 骨架卡片；流式空数据返回 `null`
- **测试**：更新 4 个测试文件，新增 4 个用例（流式空数据不渲染面板 ×2、流式极简入口、旧路径思考提示已在 UI 测试覆盖），共 43 个用例全部通过
- **质量**：修改文件 ESLint 0 问题；TypeScript 增量错误 0（全量错误为 pre-existing，未触碰）

## 9. Phase UX-1/2 验收结果

- [x] 输入问题后 500ms 内出现动态「思考中」提示
- [x] 主答案区域只显示用户关心的最终答案/流式正文
- [x] 任务执行与推理过程默认显示为一行折叠入口，无 border/背景/进度条
- [x] 普通 LLM 问答（无 workflowRun/trace）不显示任务执行/推理过程空条框
- [ ] 「执行详情暂不可用」只在 projection API 真正报错时出现（非 404 / 非未启用）→ Phase UX-3
- [ ] 深度研究/快捷工作流完成后，「查看 AI 推理过程」能正常展开，无「Trace not found」→ Phase UX-3
- [ ] 外部链接点击出现验证弹窗，无效/危险协议被拦截并提示 → Phase UX-4
- [x] TypeScript 0 增量错误；相关测试通过
