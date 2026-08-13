# PR-3B Evaluation Summary 投影 —— 验收归档

> **归档时间**: 2026-07-16 19:40 (Asia/Shanghai)
> **Commit SHA**: `3f877ee0be2418d5689e5892ed4ffbdddbc0be73`
> **分支**: `V3.00.13-beta`
> **Projection contract version**: `1.3.0`（ConversationProjection，新增 `evaluation_summary` block）

---

## 1. 变更范围

| 层 | 文件 | 变更摘要 |
|----|------|----------|
| 契约 | `packages/event-contracts/src/conversation-projection.ts` | v1.2.0 → v1.3.0，新增 `EvaluationSummaryBlockSchema`（`.strict()`） |
| 契约 | `packages/event-contracts/src/index.ts` | 导出 `EvaluationSummaryBlockSchema` + `EvaluationSummaryBlock` 类型 |
| 服务 | `apps/web/src/lib/server/conversation-projection.ts` | 新增 `projectEvaluationSummary` + `mapEvalReportStatus` + `mapStatusToRecommendedAction` + `deriveRuleStats` + `deriveEvidenceCompleteness` |
| 渲染 | `apps/web/src/components/conversation/conversation-blocks-renderer.tsx` | 新增 `EvaluationSummaryCard` 组件 + `case "evaluation_summary"` 分流 |
| 测试 | `packages/event-contracts/src/__tests__/conversation-projection-contract.test.ts` | 新增 `evaluation_summary` 契约测试用例 |
| E2E | `apps/web/e2e/evaluation-summary-projection.spec.ts` | 新增 4 条 Playwright 场景 |
| E2E | `apps/web/e2e/fixtures/projection-fixtures.ts` | 新增 4 EvaluationReport + 4 WorkflowRun seed |

---

## 2. Projection contract version

- **ConversationProjection**: `1.3.0`
- **新增 block kind**: `evaluation_summary`（第 7 类，继 answer / code / execution_summary / redacted_notice / skill_activity / agent_activity 之后）
- **Schema 模式**: `.strict()`（拒绝未声明字段，拦截 rawRuleDefinition / rulePrompt / modelReasoning / rawEvidence / connectorPayload / receiptPayload / agentMessage / errorStack / internalScoreExplanation 等禁止字段）
- **契约测试**: 581/581 通过（含 `evaluation_summary` 契约用例）

---

## 3. Browser evidence（Playwright E2E）

**测试文件**: `apps/web/e2e/evaluation-summary-projection.spec.ts`
**Playwright project**: `chromium-projection`
**运行命令**: `npx playwright test e2e/evaluation-summary-projection.spec.ts --project=chromium-projection`
**总耗时**: 2.6m（4 条用例，单 worker 串行）
**结果**: 4/4 通过

| # | 场景 | 测试名 | 耗时 | 状态 | 截图路径 |
|---|------|--------|------|------|----------|
| 1 | 评价通过 | `评价通过：score、规则统计、complete evidence、无下一动作；不泄露 raw rule / prompt / evidence` | 34.1s | PASS | `test-results/conversation-projection/20-eval-passed.png` |
| 2 | 评价失败需提案 | `评价失败需提案：failed、规则失败计数、propose；不泄露模型推理、原始失败日志` | 52.3s | PASS | `test-results/conversation-projection/21-eval-failed-propose.png` |
| 3 | 证据不完整待人工复核 | `证据不完整待人工复核：needs_review、无证据、review；不显示'可交付'或'执行成功'` | 48.8s | PASS | `test-results/conversation-projection/22-eval-needs-review.png` |
| 4 | 回滚建议 | `回滚建议：rollback 建议与人工控制入口；不泄露自动回滚、receipt payload` | 18.9s | PASS | `test-results/conversation-projection/23-eval-rollback.png` |

### 关联 ID（fixtures）

| 场景 | messageId | taskId | workflowRunId | evaluationReportId | traceId |
|------|-----------|--------|---------------|---------------------|---------|
| 评价通过 | `msg-pw-eval-passed` | `task-pw-eval-passed` | `run-pw-eval-passed` | `eval-pw-passed-001` | `trace-pw-eval-0004` |
| 评价失败需提案 | `msg-pw-eval-failed-propose` | `task-pw-eval-failed` | `run-pw-eval-failed` | `eval-pw-failed-propose-002` | `trace-pw-eval-0004` |
| 证据不完整待复核 | `msg-pw-eval-needs-review` | `task-pw-eval-review` | `run-pw-eval-review` | `eval-pw-needs-review-003` | `trace-pw-eval-0004` |
| 回滚建议 | `msg-pw-eval-rollback` | `task-pw-eval-rollback` | `run-pw-eval-rollback` | `eval-pw-rollback-004` | `trace-pw-eval-0004` |

---

## 4. Negative sentinels（负向 DOM 扫描）

以下 sentinel 植入 DB 敏感字段（summaryMd / analysis / issues[].detail），验证不出现在浏览器 DOM 中。

| Sentinel | 植入位置 | 扫描结果 |
|----------|----------|----------|
| `__EVAL_RULE_PROMPT_NEVER_RENDER__` | EvaluationReport.summaryMd | 未泄露 PASS |
| `__EVAL_RAW_EVIDENCE_NEVER_RENDER__` | EvaluationReport.analysis（evidencePack 引用） | 未泄露 PASS |
| `__EVAL_REASONING_NEVER_RENDER__` | EvaluationReport.issues[].detail | 未泄露 PASS |

**同时验证 PR-1B/PR-2/PR-3 sentinel 不泄露**:
- `__DO_NOT_RENDER_STACK_42__`
- `__SKILL_RAW_INPUT_NEVER_RENDER__`
- `__AGENT_SYSTEM_PROMPT_NEVER_RENDER__`
- `__AGENT_REASONING_NEVER_RENDER__`

**扫描脚本**: `apps/web/scripts/scan-projection-fact-leak.mjs`
**扫描结果**: PASSED（无 P0 阻断；B 类命中均为合法 ID/类型透传）

---

## 5. CI

| 字段 | 值 |
|------|---|
| Workflow 文件 | `.github/workflows/projection-ui-gate.yml` |
| Workflow 名称 | `Projection UI Gate` |
| Playwright project | `chromium-projection` |
| Commit SHA | `3f877ee0be2418d5689e5892ed4ffbdddbc0be73` |
| 分支 | `V3.00.13-beta` |
| CI run ID 查询 | `https://github.com/fenychin/HermesClaw-v3/actions/workflows/projection-ui-gate.yml` |
| Evidence artifact 路径 | `test-results/conversation-projection/*.png`（4 张全页截图） |
| Playwright trace 路径 | `test-results/playwright/evaluation-summary-projection--*/trace.zip`（仅失败时保留） |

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
| 2 | OpenClaw 保持唯一执行层 | PASS | evaluation_summary 投影不触发任何 OpenClaw 执行，只读取已持久化的 EvaluationReport |
| 3 | 未将行业逻辑硬编码进 Hermes | PASS | `mapEvalReportStatus` / `mapStatusToRecommendedAction` 映射规则对齐 Prisma schema 定义，不在 Hermes 重新定义行业 EvalRuleSet |
| 4 | 前端未绕过 Hermes 调用 Connector | PASS | `EvaluationSummaryCard` 仅接收 block prop 渲染，无 fetch/useQuery/直接 API 调用 |
| 5 | 无假执行 | PASS | E2E 使用隔离持久化 fixtures（pg 直连 seed），真实 HTTP 请求 projection API |
| 6 | 关键状态、审计关联与回执状态可被测试验证 | PASS | Playwright 验证 `data-testid="evaluation-summary-card"` + 状态文本 + score + rules + auditTraceId |
| 7 | 失败有 trace、截图、报告和 CI 阻断证据 | PASS | 失败时保留 trace.zip + 全页 PNG + error-context.md |
| 8 | 不满足 required check 时禁止合并 | PASS | `projection-ui-gate.yml` 作为 required check |

### 5 项专项检查

| # | 专项检查 | 结果 |
|---|----------|------|
| 1 | `EvaluationSummaryBlockSchema` 使用 `.strict()` | PASS |
| 2 | `projectEvaluationSummary` 不查询敏感字段 | PASS（select 仅 reportId/taskId/score/status/issues/evidencePackId） |
| 3 | 前端 `EvaluationSummaryCard` 无直接 connector 调用 | PASS |
| 4 | CI 包含 `evaluation-summary-projection.spec.ts` | PASS |
| 5 | Leak-scan P0 模式覆盖 evaluation_summary | PASS |

### PR-3B 规范 §E 审计与审批语义

| recommendedAction | 语义 | UI 行为 |
|-------------------|------|---------|
| `none` | 评估通过，无需额外动作 | 仅显示评估结果 |
| `review` | 需人工复核 | 显示复核建议，不自动执行 |
| `propose` | 需提出修正提案 | 显示提案建议，不自动执行 |
| `approve` | 需审批（高风险） | 显示审批建议，必须由人类通过 ApprovalCheckpoint 决定 |
| `rollback` | 建议回滚 | 显示回滚建议，不能由 UI 自动执行 |

**关键约束**: `evidenceCompleteness != "complete"` 时，评价标记 `needs_review`，不能表示"可安全交付"。

---

## 7. 回归验证

| 验证项 | 结果 |
|--------|------|
| 契约测试（event-contracts） | 581/581 通过（含 evaluation_summary 契约用例） |
| Leak-scan | PASSED（无 P0 阻断） |
| Playwright PR-3B E2E | 4/4 通过（2.6m） |

---

## 8. 归档红线遵守

本文档仅记录：状态、关联 ID、测试名、截图路径、CI workflow 名称、commit SHA。

本文档**未归档**以下内容（遵守用户红线）：
- 原始 EvaluationReport.summaryMd（LLM 生成的报告原文）
- analysis（provider/model 等分析元数据）
- issues[].detail（问题详情）
- rawRuleDefinition / rulePrompt
- modelReasoning
- rawEvidence / connectorPayload / receiptPayload
- agentMessage
- errorStack
- internalScoreExplanation
- 完整失败栈（stack trace）

所有敏感字段仅以 sentinel 标记形式记录，用于验证"未泄露"而非记录其内容。
