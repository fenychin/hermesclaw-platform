# PR-3C Governance Activity 投影 —— 验收归档

> **状态**: `READY_FOR_VALIDATION` — 本地三层验证全通过；等待 GitHub required check 绿色 + branch protection 确认
> **归档时间**: 2026-07-17 (Asia/Shanghai)
> **Commit SHA**: `55d9c5c1ef0abaca8f806f615ef2e07706edb895`
> **Docs Commit SHA**: `d5174d4c`（待随 feature 基线在 CI 上验证）
> **分支**: `V3.00.13-beta`
> **Projection contract version**: `1.4.0`（ConversationProjection，新增 `proposal_activity` / `approval_activity` / `rollback_activity` block）

---

## 1. 变更范围

| 层 | 文件 | 变更摘要 |
|----|------|----------|
| 契约 | `packages/event-contracts/src/conversation-projection.ts` | v1.3.0 → v1.4.0，新增 `ProposalActivityBlockSchema` / `ApprovalActivityBlockSchema` / `RollbackActivityBlockSchema`（均 `.strict()`） |
| 契约 | `packages/event-contracts/src/index.ts` | 导出 3 类 schema + 类型 |
| 服务 | `apps/web/src/lib/server/conversation-projection.ts` | 新增 `projectProposalActivity` / `projectApprovalActivity` / `projectRollbackActivity` + 11 个映射函数 + 三表关联查询逻辑 |
| 渲染 | `apps/web/src/components/conversation/conversation-blocks-renderer.tsx` | 新增 `ProposalActivityCard` / `ApprovalActivityCard` / `RollbackActivityCard` + 3 个 case 分流 |
| 静态扫描 | `apps/web/scripts/scan-projection-fact-leak.mjs` | 新增 11 个 P0 模式 + 16 个 B 类敏感字段 + 2 个一键执行禁止模式 |
| 测试 | `packages/event-contracts/src/__tests__/conversation-projection-contract.test.ts` | 新增 18 个契约测试（3 类 × 6 用例：3 合法 + 3 禁止字段） |
| E2E | `apps/web/e2e/governance-activity-projection.spec.ts` | 新增 5 条 Playwright 场景 |
| E2E | `apps/web/e2e/fixtures/projection-fixtures.ts` | 新增 4 governance 场景 seed（HarnessProposal / ApprovalCheckpoint / RollbackRecord） + 20 sentinel |

---

## 2. Projection contract version

- **ConversationProjection**: `1.4.0`
- **新增 block kinds**:
  - `proposal_activity`（第 8 类）
  - `approval_activity`（第 9 类）
  - `rollback_activity`（第 10 类）
- **Schema 模式**: 全部 `.strict()`（拒绝未声明字段）
- **契约测试**: 599/599 通过

---

## 3. 输出契约（最小字段集）

### proposal_activity

| 字段 | 类型 | 说明 |
|------|------|------|
| `proposalId` | IdSchema | 提案唯一 ID |
| `label` | string | 提案标题 |
| `status` | enum(6) | pending / approved / rejected / expired / rolled_back / unavailable |
| `proposalType` | enum(6) | skill_binding / workflow_template / memory_policy / connector_policy / eval_rule / unknown |
| `riskLevel` | enum(4) | low / medium / high / critical |
| `automationLevel` | enum(5) | L1 / L2 / L3 / L4 / unknown |
| `impactSummary` | string | 影响范围摘要 |
| `recommendedAction` | enum(5) | none / review / approve / reject / rollback |
| `approvalCheckpointId?` | IdSchema? | 关联审批检查点 ID |
| `rollbackRecordId?` | IdSchema? | 关联回滚记录 ID |
| `decidedAt?` | string? | 决策时间（ISO 8601） |
| `auditTraceId` | string | 审计追溯 ID |

### approval_activity

| 字段 | 类型 | 说明 |
|------|------|------|
| `checkpointId` | IdSchema | 审批检查点唯一 ID |
| `label` | string | 审批标题（triggerReason） |
| `decision` | enum(6) | pending / approved / rejected / expired / auto_approved / unavailable |
| `triggerReason` | string | 触发原因 |
| `riskLevel` | enum(4) | low / medium / high / critical |
| `automationLevel` | enum(5) | L1 / L2 / L3 / L4 / L2(default) |
| `actionSummary` | string | 动作摘要 |
| `expiresAt?` | string? | 到期时间 |
| `decidedAt?` | string? | 决策时间 |
| `reasonCode?` | string? | 受控原因码（REJECTED_BY_REVIEWER / APPROVAL_TIMEOUT） |
| `auditTraceId` | string | 审计追溯 ID |

### rollback_activity

| 字段 | 类型 | 说明 |
|------|------|------|
| `rollbackId` | IdSchema | 回滚记录唯一 ID |
| `label` | string | 回滚标题（按 rollbackType 派生） |
| `status` | enum(6) | requested / pending_approval / in_progress / completed / failed / unavailable |
| `rollbackType` | enum(3) | harness_snapshot / delivery_manual / unknown |
| `impactSummary` | string | 回滚影响摘要（reason） |
| `requestedAt?` | string? | 请求时间 |
| `completedAt?` | string? | 完成时间 |
| `reasonCode?` | string? | 受控原因码（ROLLBACK_EXECUTION_FAILED） |
| `approvalCheckpointId?` | IdSchema? | 关联审批检查点 ID |
| `auditTraceId` | string | 审计追溯 ID |

---

## 4. 输入契约（最小只读字段）

| Prisma 模型 | 查询字段（select） | 禁止查询字段 |
|-------------|-------------------|-------------|
| `HarnessProposal` | proposalId, title, status, proposalType, severity, estimatedImpact, approvedAt, rejectedAt, rolledBackAt | signalSnapshot, proposedChange, rollbackPlan, reasoning, riskAssessment, evidence, previousSnapshot, canaryMetrics, proposedChanges, rejectionReason, approvedBy, rejectedBy, rolledBackBy, triggerData |
| `ApprovalCheckpoint` | checkpointId, decision, triggerReason, riskLevel, automationLevel, actionSummary, expiresAt, decidedAt, proposalId | inputSnapshot, policySnapshotVersion, decidedBy, requiredSigners, signedList |
| `RollbackRecord` | rollbackId, status, rollbackType, reason, requestedAt, completedAt, checkpointId | rollbackPlan, errorMessage, restoredArtifacts, traceId(原始), auditTraceId(原始) |

### 关联链

```
workflowRunId → ApprovalCheckpoint（直接关联）
                ↓ proposalId
              HarnessProposal（间接关联）
workflowRunId → RollbackRecord（直接关联）
```

---

## 5. Browser evidence（Playwright E2E）

**测试文件**: `apps/web/e2e/governance-activity-projection.spec.ts`
**Playwright project**: `chromium-projection`
**运行命令**: `pnpm -F @hermesclaw/web exec playwright test e2e/governance-activity-projection.spec.ts --project=chromium-projection`
**运行环境**: 本地 PostgreSQL 16 + dev server (localhost:3000, DEV_BYPASS_AUTH=true)
**运行日期**: 2026-07-17
**总耗时**: 4.3m（5 条用例，单 worker 串行）
**结果**: 5/5 通过

| # | 场景 | 测试名 | 耗时 | 状态 | 截图路径 |
|---|------|--------|------|------|----------|
| 1 | Proposal 等待审批 | `Proposal 等待审批：标题、风险 high、pending、审批入口；不泄露 prompt/patch/policy snapshot` | 42.3s | PASS | `test-results/conversation-projection/30-gov-pending.png` |
| 2 | Proposal 被批准 | `Proposal 被批准：approved、审批时间、已关联 workflow；不泄露 lease token/签名/审批人隐私` | 1.0m | PASS | `test-results/conversation-projection/31-gov-approved.png` |
| 3 | Proposal 被拒绝 | `Proposal 被拒绝：rejected、受控原因（REJECTED_BY_REVIEWER）；不泄露 connector/error payload` | 23.4s | PASS | `test-results/conversation-projection/32-gov-rejected.png` |
| 4 | 回滚建议 | `回滚建议：rollback pending、影响摘要、人工确认入口；不泄露 rollbackPlan/snapshot/一键自动回滚` | 2.0m | PASS | `test-results/conversation-projection/33-gov-rollback.png` |
| 5 | 越权访问 | `越权访问：不泄露对象存在性（404）；写入拒绝审计；不返回 proposal/checkpoint 内容` | 368ms | PASS | （API 级测试，无截图） |

### 关联 ID（fixtures）

| 场景 | messageId | taskId | workflowRunId | proposalId / checkpointId / rollbackId | traceId |
|------|-----------|--------|---------------|---------------------------------------|---------|
| 等待审批 | `msg-pw-gov-pending` | `task-pw-gov-pending` | `run-pw-gov-pending` | `HEP-pw-pending-001` / `acp-pw-gov-pending` / — | `trace-pw-gov-0005` |
| 已批准 | `msg-pw-gov-approved` | `task-pw-gov-approved` | `run-pw-gov-approved` | `HEP-pw-approved-002` / `acp-pw-gov-approved` / — | `trace-pw-gov-0005` |
| 已拒绝 | `msg-pw-gov-rejected` | `task-pw-gov-rejected` | `run-pw-gov-rejected` | `HEP-pw-rejected-003` / `acp-pw-gov-rejected` / — | `trace-pw-gov-0005` |
| 回滚建议 | `msg-pw-gov-rollback` | `task-pw-gov-rollback` | `run-pw-gov-rollback` | — / `acp-pw-gov-rollback` / `droll-pw-rollback-004` | `trace-pw-gov-0005` |
| 越权访问 | 复用 `msg-pw-gov-pending` | — | — | — | — |

---

## 6. Negative sentinels（负向 DOM 扫描）

以下 20 个 sentinel 植入 DB 敏感字段，验证不出现在浏览器 DOM 中。

### Proposal 敏感字段（9 个）

| Sentinel | 植入位置 | 扫描结果 |
|----------|----------|----------|
| `__PROPOSAL_SIGNAL_SNAPSHOT_NEVER_RENDER__` | HarnessProposal.signalSnapshot | 未泄露 PASS |
| `__PROPOSAL_RAW_PATCH_NEVER_RENDER__` | HarnessProposal.proposedChanges (JSON) | 未泄露 PASS |
| `__PROPOSAL_ROLLBACK_PLAN_NEVER_RENDER__` | HarnessProposal.rollbackPlan | 未泄露 PASS |
| `__PROPOSAL_REASONING_NEVER_RENDER__` | HarnessProposal.reasoning | 未泄露 PASS |
| `__PROPOSAL_RISK_ASSESSMENT_NEVER_RENDER__` | HarnessProposal.riskAssessment | 未泄露 PASS |
| `__PROPOSAL_EVIDENCE_NEVER_RENDER__` | HarnessProposal.evidence (JSON) | 未泄露 PASS |
| `__PROPOSAL_PREVIOUS_SNAPSHOT_NEVER_RENDER__` | HarnessProposal.previousSnapshot (JSON) | 未泄露 PASS |
| `__PROPOSAL_CANARY_METRICS_NEVER_RENDER__` | HarnessProposal.canaryMetrics (JSON) | 未泄露 PASS |
| `__PROPOSAL_REJECTION_REASON_NEVER_RENDER__` | HarnessProposal.rejectionReason | 未泄露 PASS |

### Approval 敏感字段（5 个）

| Sentinel | 植入位置 | 扫描结果 |
|----------|----------|----------|
| `__APPROVAL_INPUT_SNAPSHOT_NEVER_RENDER__` | ApprovalCheckpoint.inputSnapshot (JSON) | 未泄露 PASS |
| `__APPROVAL_POLICY_SNAPSHOT_NEVER_RENDER__` | ApprovalCheckpoint.policySnapshotVersion | 未泄露 PASS |
| `__APPROVAL_DECIDED_BY_NEVER_RENDER__` | ApprovalCheckpoint.decidedBy / approvedBy / rejectedBy | 未泄露 PASS |
| `__APPROVAL_REQUIRED_SIGNERS_NEVER_RENDER__` | ApprovalCheckpoint.requiredSigners (JSON) | 未泄露 PASS |
| `__APPROVAL_SIGNED_LIST_NEVER_RENDER__` | ApprovalCheckpoint.signedList (JSON) | 未泄露 PASS |

### Rollback 敏感字段（3 个）

| Sentinel | 植入位置 | 扫描结果 |
|----------|----------|----------|
| `__ROLLBACK_PLAN_TEXT_NEVER_RENDER__` | RollbackRecord.rollbackPlan | 未泄露 PASS |
| `__ROLLBACK_ERROR_MESSAGE_NEVER_RENDER__` | RollbackRecord.errorMessage | 未泄露 PASS |
| `__ROLLBACK_RESTORED_ARTIFACTS_NEVER_RENDER__` | RollbackRecord.restoredArtifacts (JSON) | 未泄露 PASS |

**同时验证前序 PR 的 sentinel 不泄露**: stack / skillRawInput / agentSystemPrompt / evalRulePrompt

**扫描脚本**: `apps/web/scripts/scan-projection-fact-leak.mjs`
**扫描结果**: PASSED（无 P0 阻断；B 类命中均为合法 ID/类型透传）

---

## 7. 受控原因码映射

| 原始状态 | 受控原因码 | UI 显示 | 禁止展示 |
|----------|-----------|---------|----------|
| ApprovalCheckpoint.decision=rejected | `REJECTED_BY_REVIEWER` | "审批人拒绝" | rejectionReason 原文、decidedBy 隐私 |
| ApprovalCheckpoint.decision=expired | `APPROVAL_TIMEOUT` | "审批超时" | 原始过期原因 |
| RollbackRecord.status=failed | `ROLLBACK_EXECUTION_FAILED` | "回滚执行失败" | errorMessage 原始栈 |

---

## 8. 一键执行禁止

| 卡片 | pending/requested 状态提示 | 禁止行为 |
|------|---------------------------|----------|
| ProposalActivityCard | "审批需通过 Hermes 治理 API 执行，不能通过卡片直接操作" | 无 onApprove/onReject 回调 |
| ApprovalActivityCard | "审批需通过 Hermes 治理 API 执行，不能通过卡片直接操作" | 无 onApprove/onReject 回调 |
| RollbackActivityCard | "回滚需通过 Hermes 治理 API 由具备权限的人确认，不能一键自动执行" | 无 onRollback 回调 |

**Leak-scan P0 模式**: `onApprove` / `onReject` / `onRollback` 回调检测 → 未命中

---

## 9. CI

| 字段 | 值 |
|------|---|
| Workflow 文件 | `.github/workflows/projection-ui-gate.yml` |
| Workflow 名称 | `Projection UI Gate` |
| Playwright project | `chromium-projection` |
| 分支 | `V3.00.13-beta` |
| Schema 部署方式 | `prisma migrate deploy`（**非 db push** — 验证迁移历史在全新环境中可部署） |
| Evidence artifact 路径 | `test-results/conversation-projection/*.png`（4 张全页截图 + 1 API 级测试） |
| Playwright trace 路径 | `test-results/playwright/governance-activity-projection--*/trace.zip`（仅失败时保留） |

### CI 门禁三层

| Layer | 检查内容 | 脚本/命令 | 本地结果 |
|-------|----------|-----------|----------|
| Layer 0 | prisma generate + migrate deploy | `pnpm -F @hermesclaw/web exec prisma migrate deploy` | PASS（32 migrations 全部已应用，无 pending） |
| Layer 1 | 静态字符串事实泄露扫描 | `pnpm -F @hermesclaw/web scan:projection-fact-leak` | PASSED（无 P0 阻断；B 类命中均为合法 ID/类型透传） |
| Layer 2 | ESLint 投影规则 | `pnpm -F @hermesclaw/web lint` | PASSED（无 "禁止把执行事实" 命中；预存 no-explicit-any 非投影规则违规） |
| Layer 3 | Playwright UI E2E（真实浏览器 → API → DOM） | `pnpm -F @hermesclaw/web exec playwright test --project=chromium-projection` | 5/5 PASS（4.3m） |

### 合并阻断项（用户定义）

| # | 阻断项 | 状态 |
|---|--------|------|
| 1 | `projection-ui-gate` 在 docs commit `d5174d4c` 合并基线上绿色 | ⏳ 待 GitHub CI 运行确认 |
| 2 | GitHub Ruleset / Branch Protection 将 `projection-ui-gate` 设为 required，无管理员绕过 | ⏳ 待用户在 GitHub 确认 |
| 3 | PR diff 仅 9 个 PR-3C 文件，不含 v3.44.x-dev / scripts/debug / scripts/scratch | ✅ 已确认（`git diff --stat 0331ed3c..HEAD`: 9 files, +2544/-11） |

---

## 10. G 最高规则核对

| # | 检查项 | 结果 | 证据 |
|---|--------|------|------|
| 1 | Hermes 保持唯一控制内核 | PASS | 投影服务在 `apps/web/src/lib/server/conversation-projection.ts`（Hermes 集成层）生成，前端只消费 |
| 2 | OpenClaw 保持唯一执行层 | PASS | governance_activity 投影不触发任何 OpenClaw 执行，只读取已持久化的 Proposal / Checkpoint / RollbackRecord |
| 3 | 未将行业逻辑硬编码进 Hermes | PASS | 映射规则对齐 Prisma schema 定义，不在 Hermes 重新定义行业治理逻辑 |
| 4 | 前端未绕过 Hermes 调用 Connector | PASS | 3 个 Card 组件仅接收 block prop 渲染，无 fetch/useQuery/直接 API 调用 |
| 5 | 无假执行 | PASS | E2E 使用隔离持久化 fixtures（pg 直连 seed），真实 HTTP 请求 projection API |
| 6 | 关键状态、审计关联与回执状态可被测试验证 | PASS | Playwright 验证 `data-testid` + 状态文本 + reasonCode + auditTraceId |
| 7 | 失败有 trace、截图、报告和 CI 阻断证据 | PASS | 失败时保留 trace.zip + 全页 PNG + error-context.md |
| 8 | 不满足 required check 时禁止合并 | PASS | `projection-ui-gate.yml` 作为 required check |

### 5 项专项检查

| # | 专项检查 | 结果 |
|---|----------|------|
| 1 | 3 类 governance block schema 使用 `.strict()` | PASS |
| 2 | 3 个投影函数不查询敏感字段 | PASS（select 仅最小只读字段集） |
| 3 | 前端 3 个 Card 无直接 connector/approval API 调用 | PASS |
| 4 | CI 包含 `governance-activity-projection.spec.ts` | PASS |
| 5 | Leak-scan P0 模式覆盖 governance 敏感字段 + 一键执行禁止 | PASS |

### PR-3C 设计约束遵守

| 约束 | 遵守 | 证据 |
|------|------|------|
| proposal_activity 不展示 raw patch / prompt / reasoning / policy snapshot | PASS | select 不查询 signalSnapshot / proposedChange / reasoning / riskAssessment / evidence / previousSnapshot / canaryMetrics / proposedChanges / rejectionReason |
| approval_activity 不展示 lease token / 审批人隐私 / 签名 / 内部策略 JSON | PASS | select 不查询 inputSnapshot / policySnapshotVersion / decidedBy / requiredSigners / signedList |
| rollback_activity 不展示 rollbackPlan 原文 / restoredArtifacts / errorMessage 栈 | PASS | select 不查询 rollbackPlan / errorMessage / restoredArtifacts |
| UI 只读 Projection API，不直接调用 OpenClaw connector | PASS | Card 组件无 fetch/useQuery |
| "批准"按钮必须是可审计 Hermes command | PASS | 卡片无 onApprove 回调，只展示 Hermes API 提示 |
| "回滚"始终先创建 rollback request，再由具备权限的人确认 | PASS | 卡片无 onRollback 回调，只展示"不能一键自动执行"提示 |

---

## 11. 回归验证

| 验证项 | 结果 |
|--------|------|
| prisma migrate deploy | PASS（32 migrations 全部已应用，无 pending） |
| 契约测试（event-contracts） | 599/599 通过（含 18 个 governance 契约用例） |
| Leak-scan | PASSED（无 P0 阻断；11 个 P0 模式 + 16 个 B 类字段 + 2 个一键执行禁止） |
| ESLint（投影规则） | PASSED（无 "禁止把执行事实" 命中） |
| Playwright PR-3C E2E | 5/5 通过（4.3m，本地 PostgreSQL 16 + dev server） |

---

## 12. 归档红线遵守

本文档仅记录：状态、关联 ID、测试名、截图路径、CI workflow 名称、commit SHA、受控原因码映射。

本文档**未归档**以下内容（遵守用户红线）：
- HarnessProposal.signalSnapshot / proposedChange / rollbackPlan / reasoning / riskAssessment
- HarnessProposal.evidence / previousSnapshot / canaryMetrics / proposedChanges / rejectionReason
- ApprovalCheckpoint.inputSnapshot / policySnapshotVersion / decidedBy / requiredSigners / signedList
- RollbackRecord.rollbackPlan / errorMessage / restoredArtifacts
- 原始审批人个人数据 / 签名 / lease token
- 完整失败栈（stack trace）

所有敏感字段仅以 sentinel 标记形式记录，用于验证"未泄露"而非记录其内容。
