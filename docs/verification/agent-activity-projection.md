# PR-3 Agent Activity 投影 —— 验收归档

> **归档时间**: 2026-07-16 18:20 (Asia/Shanghai)
> **Commit SHA**: `6b4c88ce282a7525a94c75d7b6c2815fbdd80ed6`
> **分支**: `V3.00.13-beta`
> **Projection contract version**: `1.2.0`（ConversationProjection，新增 `agent_activity` block）

---

## 1. 变更范围

| 层 | 文件 | 变更摘要 |
|----|------|----------|
| 契约 | `packages/event-contracts/src/conversation-projection.ts` | v1.1.0 → v1.2.0，新增 `AgentActivityBlockSchema`（`.strict()`） |
| 契约 | `packages/event-contracts/src/index.ts` | 导出 `AgentActivityBlockSchema` + `AgentActivityBlock` 类型 |
| 服务 | `apps/web/src/lib/server/conversation-projection.ts` | 新增 `projectAgentActivity` + `mapSubAgentTaskStatus` + `mapHandoffMode` + `mapOutcomeLabelToEvalStatus` |
| 渲染 | `apps/web/src/components/conversation/conversation-blocks-renderer.tsx` | 新增 `AgentActivityCard` 组件 + `case "agent_activity"` 分流 |
| 前端 | `apps/web/src/components/pages/new/conversation-area.tsx` | 添加 `data-message-id` 属性（测试定位用） |
| 前端 | `apps/web/src/hooks/useChat.ts` | Fix: Turbopack 控制流陷阱（`let contentType` → `contentTypeRef` 对象包装） |
| 前端 | `apps/web/src/app/workspace/chat/page-client.tsx` | Fix: `handleWorkflowSubmit` 先 dispatch 再 sendMessage |
| 扫描 | `apps/web/scripts/scan-projection-fact-leak.mjs` | 新增 4 个 P0 模式 + 5 个 B 类敏感字段 |
| 测试 | `packages/event-contracts/src/__tests__/conversation-projection-contract.test.ts` | 新增 `agent_activity` 契约测试用例 |
| E2E | `apps/web/e2e/agent-activity-projection.spec.ts` | 新增 4 条 Playwright 场景 |
| E2E | `apps/web/e2e/fixtures/projection-fixtures.ts` | 新增 4 Agent + 4 OrchestrationSession + 6 SubAgentTask seed |

---

## 2. Projection contract version

- **ConversationProjection**: `1.2.0`
- **新增 block kind**: `agent_activity`（第 6 类，继 answer / code / execution_summary / redacted_notice / skill_activity 之后）
- **Schema 模式**: `.strict()`（拒绝未声明字段，拦截 systemPrompt / handoffPrompt / modelReasoning 等禁止字段）
- **契约测试**: 31/31 通过（`conversation-projection-contract.test.ts`）

---

## 3. Browser evidence（Playwright E2E）

**测试文件**: `apps/web/e2e/agent-activity-projection.spec.ts`
**Playwright project**: `chromium-projection`
**运行命令**: `npx playwright test e2e/agent-activity-projection.spec.ts --project=chromium-projection`
**总耗时**: 2.4m（4 条用例，单 worker 串行）
**结果**: 4/4 通过

| # | 场景 | 测试名 | 耗时 | 状态 | 截图路径 |
|---|------|--------|------|------|----------|
| 1 | 串行协作完成 | `串行协作完成：两个 AgentActivityCard(completed)、职责、顺序、trace` | 20.1s | PASS | `test-results/conversation-projection/10-agent-sequential-completed.png` |
| 2 | 并行协作中 | `并行协作中：多个 AgentActivityCard(running)、并行标识、总进度` | 48.7s | PASS | `test-results/conversation-projection/11-agent-parallel-running.png` |
| 3 | 高风险子任务阻断 | `高风险子任务阻断：blocked、审批状态、人工下一步；不泄露 approval token/工具参数` | 36.3s | PASS | `test-results/conversation-projection/12-agent-high-risk-blocked.png` |
| 4 | 子 Agent 失败降级 | `子 Agent 失败降级：failed、部分成功计数、受控说明；不泄露原始 stack/provider response` | 36.6s | PASS | `test-results/conversation-projection/13-agent-failed-degraded.png` |

### 关联 ID（fixtures）

| 场景 | messageId | taskId | workflowRunId | sessionId | traceId |
|------|-----------|--------|---------------|-----------|---------|
| 串行完成 | `msg-pw-agent-sequential` | `task-pw-agent-seq` | `run-pw-agent-seq` | `session-pw-sequential` | `trace-pw-agent-0003` |
| 并行执行中 | `msg-pw-agent-parallel` | `task-pw-agent-par` | `run-pw-agent-par` | `session-pw-parallel` | `trace-pw-agent-0003` |
| 高风险阻断 | `msg-pw-agent-blocked` | `task-pw-agent-blocked` | `run-pw-agent-blocked` | `session-pw-blocked` | `trace-pw-agent-0003` |
| 失败降级 | `msg-pw-agent-failed` | `task-pw-agent-failed` | `run-pw-agent-failed` | `session-pw-failed` | `trace-pw-agent-0003` |

**Agent ID 清单**:
- `agent-pw-analyst`（市场分析师）
- `agent-pw-generator`（报价生成器）
- `agent-pw-reviewer`（质量审核员）
- `agent-pw-writer`（文档撰写员）

---

## 4. Negative sentinels（负向 DOM 扫描）

以下 sentinel 植入 DB 敏感字段（instruction / inputData / output / inputContext），验证不出现在浏览器 DOM 中。

| Sentinel | 植入位置 | 扫描结果 |
|----------|----------|----------|
| `__AGENT_SYSTEM_PROMPT_NEVER_RENDER__` | OrchestrationSession.inputContext + SubAgentTask.instruction | 未泄露 PASS |
| `__AGENT_HANDOFF_NEVER_RENDER__` | SubAgentTask.inputData（handoffPrompt 字段） | 未泄露 PASS |
| `__AGENT_MESSAGE_NEVER_RENDER__` | SubAgentTask.output（agentMessage 字段） | 未泄露 PASS |
| `__AGENT_REASONING_NEVER_RENDER__` | SubAgentTask.inputData（modelReasoning 字段） | 未泄露 PASS |

**同时验证 PR-1B/PR-2 sentinel 不泄露**:
- `__DO_NOT_RENDER_STACK_42__`
- `__SKILL_RAW_INPUT_NEVER_RENDER__`
- `__SKILL_ERROR_NEVER_RENDER__`

**扫描脚本**: `apps/web/scripts/scan-projection-fact-leak.mjs`
**扫描结果**: PASSED（无 P0 阻断；B 类命中均为合法 ID/类型透传）

### P0 阻断模式（新增 4 条）

1. `<AgentActivityCard>` 标签属性包含 `systemPrompt|handoffPrompt|modelReasoning`
2. `<AgentActivityCard>` 标签属性包含 `agentMessage|memoryPayload|rawEvaluation|rawError`
3. `<AgentActivityCard>` 标签属性包含 `instruction|inputData|output`
4. `content` 赋值 `JSON.stringify(subAgentTask|orchestrationSession|agentMessage)`

---

## 5. CI

| 字段 | 值 |
|------|---|
| Workflow 文件 | `.github/workflows/projection-ui-gate.yml` |
| Workflow 名称 | `Projection UI Gate` |
| Playwright project | `chromium-projection` |
| Commit SHA | `6b4c88ce282a7525a94c75d7b6c2815fbdd80ed6` |
| 分支 | `V3.00.13-beta` |
| CI run ID 查询 | `https://github.com/fenychin/HermesClaw-v3/actions/workflows/projection-ui-gate.yml` |
| Evidence artifact 路径 | `test-results/conversation-projection/*.png`（4 张全页截图） |
| Playwright trace 路径 | `test-results/playwright/agent-activity-projection--*/trace.zip`（仅失败时保留） |

### CI 门禁三层

| Layer | 检查内容 | 脚本/命令 |
|-------|----------|-----------|
| Layer 1 | 静态字符串事实泄露扫描 | `node scripts/scan-projection-fact-leak.mjs` |
| Layer 2 | ESLint（pre-existing EX-8 豁免） | `pnpm lint` |
| Layer 3 | Playwright UI E2E（真实浏览器 → API → DOM） | `pnpm exec playwright test --project=chromium-projection` |

---

## 6. G 最高规则核对

| # | 检查项 | 结果 | 证据 |
|---|--------|------|------|
| 1 | Hermes 保持唯一控制内核 | PASS | 投影服务在 `apps/web/src/lib/server/conversation-projection.ts`（Hermes 集成层）生成，前端只消费 |
| 2 | OpenClaw 保持唯一执行层 | PASS | agent_activity 投影不触发任何 OpenClaw 执行，只读取已持久化的 OrchestrationSession/SubAgentTask |
| 3 | 未将行业逻辑硬编码进 Hermes | PASS | `mapOutcomeLabelToEvalStatus` 映射规则对齐 `industry-packs/foreign-trade/src/harness-evolution-engine.ts`，不在 Hermes 重新定义 |
| 4 | 前端未绕过 Hermes 调用 Connector | PASS | `AgentActivityCard` 仅接收 block prop 渲染，无 fetch/useQuery/直接 API 调用 |
| 5 | 无假执行 | PASS | E2E 使用隔离持久化 fixtures（pg 直连 seed），真实 HTTP 请求 projection API |
| 6 | 关键状态、审计关联与回执状态可被测试验证 | PASS | Playwright 验证 `data-testid="agent-activity-card"` + 状态文本 + traceId |
| 7 | 失败有 trace、截图、报告和 CI 阻断证据 | PASS | 失败时保留 trace.zip + 全页 PNG + error-context.md |
| 8 | 不满足 required check 时禁止合并 | PASS | `projection-ui-gate.yml` 作为 required check |

### 5 项专项检查

| # | 专项检查 | 结果 |
|---|----------|------|
| 1 | `AgentActivityBlockSchema` 使用 `.strict()` | PASS |
| 2 | `projectAgentActivity` 不查询敏感字段 | PASS（select 仅 name/role/outcomeLabel） |
| 3 | 前端 `AgentActivityCard` 无直接 connector 调用 | PASS |
| 4 | CI 包含 `agent-activity-projection.spec.ts` | PASS |
| 5 | Leak-scan P0 模式覆盖 agent_activity | PASS（4 个 P0 正则） |

---

## 7. 回归验证

| 验证项 | 结果 |
|--------|------|
| 契约测试（event-contracts） | 574/574 通过（含 31 个 projection contract） |
| Leak-scan | PASSED（无 P0 阻断） |
| Playwright PR-3 E2E | 4/4 通过（2.4m） |

---

## 8. 归档红线遵守

本文档仅记录：状态、关联 ID、测试名、截图路径、CI workflow 名称、commit SHA。

本文档**未归档**以下内容（遵守用户红线）：
- 原始 AgentMessage 文本
- systemPrompt / handoffPrompt 内容
- 模型推理（modelReasoning）
- 第三方 connector response
- 完整失败栈（stack trace）

所有敏感字段仅以 sentinel 标记形式记录，用于验证"未泄露"而非记录其内容。
