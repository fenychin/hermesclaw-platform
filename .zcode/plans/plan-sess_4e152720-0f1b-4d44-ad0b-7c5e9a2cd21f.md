# 深度研究 & 对话框 & 模型路由 全面优化方案

**UIRR 决策表（§12.7 强制）**：
| 层级 | 结论 |
|---|---|
| 1-2 扩展点/Harness | ❌ 本轮全部为底层稳定性/性能修复，无新业务能力 |
| 3-4 上游接口 | ❌ 各 Provider SDK/fetch 已封装到位 |
| 5 既有封装 | ✅ 复用 `callLlmJson` 回退链、`callAnthropicStructured`、`rateLimit` 的 TRUSTED_PROXY_HOPS 提取、`buildHtmlFromSections`/normalize 契约裁剪层 |
| 6 自研 | 🆕 仅三处必要新增：callLlmJson 共享 deadline、openChatStream signal 贯穿、research-service 有界并发（均为既有封装的能力缺口） |

工作区 4 个未提交文件（LLM 超时不重试 + 图表自适应回退 + 测试）已审查，方向正确，作为 Wave 0 基线提交。

---

## Wave 0 — 基线提交
提交现有改动：`llm-provider.ts`（AbortError 不再同 Provider 重试）、`llm-provider-abort-timeout.test.ts`（新）、`llm-provider-stage-fallback.test.ts`、`preview-stage.tsx` + `chart-render-seam.test.ts`（图表自适应回退）。先跑相关测试确认绿。

## Wave 1 — 模型路由稳定性（用户重点）
文件：`apps/web/src/lib/server/llm-provider.ts`、`answer-composition-service.ts`、`packages/agent-os/src/kernel/handlers/chat-handler.ts`、`chat-route-service.ts`、`report-service.ts`。

1. **修复 anthropic 死候选**（llm-provider.ts:1208-1262 vs :1291-1301）：`dispatchLlmJsonCall` 补 `case "anthropic"` 走既有 `callAnthropicStructured`（若其缺 timeout 则补齐），使仅配 ANTHROPIC key 时 callLlmJson 可用、回退链第 2 槽位不再必抛错。
2. **回退链总预算**：callLlmJson 增加共享 deadline（默认 `timeoutMs × 2`，可由新可选参数 `totalTimeoutMs` 覆盖），主调用与每个回退候选只允许使用剩余预算；到点立即中止并抛中文超时。render-html 最坏时延从 ~600s 收敛到 ~300s。
3. **answer-composition 合规化**（:493-534）：移除违规的应用内 `Promise.race` 超时（§3.5），改为给 `CallLlmJsonOptions` 增加可选 `signal`，`timeoutController.signal` 透传进 `executeLlmCall` → 各 `callXxxJson`（DeepSeek/MiniMax/OpenAICompat 补 signal 支持，abort fetch，不再泄漏底层请求）。
4. **流式链路 signal 贯穿**：`OpenChatStreamOptions` 增加 `signal`；`streamOpenAICompatShared` 的 fetch（:1914）与 Anthropic SDK stream（:2131）传入 signal；chat-handler `createSseResponse`（:1549）接入 `request.signal` + ReadableStream `cancel()`：客户端断开/点停止 → abort 上游 LLM 与工具循环，停止计费。chat-route-service 把 `req.signal` 传入 deps。
5. **report-service.ts:17-23** 自拼 fetch 收敛到 `callLlmText`（或至少加 `AbortSignal.timeout(120_000)`），消除无限挂起点。
6. **render-html 强制 GLM 路由守卫**（render-html/route.ts:180-187）：`RENDER_HTML_MODEL_ID` 经 `resolveProviderForModelStrict` 解析失败时记 warning 并走环境兜底，防 models.ts 改名后静默掉进推理模型导致长输出截断回归。
7. **测试**：扩展 `llm-provider-abort-timeout.test.ts`（anthropic 分发、deadline 中止、signal 透传）；`answer-composition` 相关既有测试同步。

## Wave 2 — 深度研究 HTML：成功率 + 提速（用户重点）
文件：`apps/research-service/main.py`、`render-html/route.ts`、`normalize-llm-response.ts`、`preview-stage.tsx`。

1. **子问题并发化**（main.py:1173-1187，最大提速点）：串行 `for sq in sub_queries` 改为 `asyncio.gather` 有界并发（Semaphore(3)），保留 `GLOBAL_MAX_SOURCES` 收敛闸门与 SSE 事件实时透传；`sub_results` 按子问题原顺序归位。预计整链耗时近似降为最长子问题耗时 + 合成时间。
2. **伪进度条修复**（preview-stage.tsx:79-110）：`HTML_GEN_STAGES` 假 4s 定时推进改为绑定真实请求生命周期（发起→生成→校验→完成/失败）；`requestHtml` 增加 AbortController 前端超时（180s，覆盖回退总预算），超时给明确中文错误，不再无限挂起。
3. **normalize 数据侧 chartType 修复**（normalize-llm-response.ts renderHtml 分支）：heatmap/radar 数据被丢弃时同步把 `chartType` 重置为有数据的类型（bar/donut/timeline），消除渲染侧猜测；`https://example.com` 类兜底假来源不再作为真实来源展示（标记 degraded 或过滤）。
4. **render-html 收尾**：DB 渲染缓存 key 改用截断后的 synthesis（消除缓存语义漂移）；清理死代码（`_legacyExtractStrictJson`、未调用的 `sanitizeHtml`、契约中无调用方的 `detectUnsafeHtml`）与过时头注释（route.ts:7-12）。
5. **测试**：`chart-render-seam.test.ts` 补 normalize 重置用例；normalize 单测补假来源过滤断言。

## Wave 3 — 对话框稳定/安全/性能
文件：`markdown-renderer.tsx`、`conversation-area.tsx`、`chat-route-service.ts`、`chat-handler.ts`（agent-os 包，改后按 §10.1 `pnpm -F` rebuild + 重启 dev）。

1. **渲染性能**：`MarkdownRenderer`（markdown-renderer.tsx:204）加 `React.memo`；`ConversationArea` 消息行提取 memo 组件，流式期间历史消息不再逐帧重解析。
2. **记忆库泄露堵点**（chat-route-service.ts:736）：机密检查 `blocked=true` 时跳过 `writeChatMemory`（泄露内容不入长期记忆），保持审计动作不变。
3. **限流 IP 伪造修复**（chat/route.ts:10）：接入 rate-limit.ts 已有的 `TRUSTED_PROXY_HOPS` 可信代理跳数提取，替代原始 `x-forwarded-for`。
4. **工具循环上下文治理**（chat-handler.ts:1383-1409）：对累计 `role:"tool"` 消息加总长度上限（超限截断最旧工具结果），防 30 轮循环上下文无界增长；`StreamingContentGuard` 检测间隔 200 字符收紧到 80 字符（缩小窗口盲区）。

## 验证与收尾
- 每波跑对应 vitest 套件；全部完成后 `pnpm -r build`（§10.1）+ `pnpm test` 全量回归。
- 每波独立 commit（Wave 1: fix(llm-provider)；Wave 2: perf(research)+fix(research)；Wave 3: perf(chat)+fix(chat-security)），commit message 附 UIRR 结论。
- 涉及 packages/agent-os 与 event-contracts 的导出若无签名变更不需重建；有变更则 rebuild 并提示重启 dev server。
- 不动视觉设计（Warm Editorial 保持），不动 AGENTS.md/SOUL.md 等治理文档。