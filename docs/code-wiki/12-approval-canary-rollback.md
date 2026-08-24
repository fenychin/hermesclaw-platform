# 12 - 审批、Canary（灰度）和回滚生命周期

HermesClaw 的治理循环由三个耦合服务构建：审批、Canary（灰度）和回滚。它们共同实现了 AGENTS §4.3 生命周期（`draft`、Canary（灰度）、`active`、`deprecated`、回滚）。

> 归档说明：本文档的常量来源引用符合 @orrix/agent-os 伞包新架构——`@hermesclaw/hermes-kernel` 的 `DEFAULT_CANARY_THRESHOLDS` 已并入 `@orrix/agent-os/kernel`（import 说明符 `@hermesclaw/hermes-kernel` → `@orrix/agent-os/kernel`）。

资料来源：

apps/web/src/lib/server/approval.ts (28KB)。
apps/web/src/lib/server/canary.ts (19KB)。
apps/web/src/lib/server/harness-snapshot.ts (17KB)。
apps/web/src/lib/server/rollback.ts (31KB)。
apps/web/src/lib/server/harness-proposal-service.ts (10KB)。
apps/web/src/lib/server/manual-rollback-service.ts (7KB)。
apps/web/src/lib/server/harness-proposal-rollback-service.ts (3KB)。

## 审批服务

顶级常量（不得内联）：

PROPOSAL_APPROVAL_EXPIRY_MS = 72 * 60 * 60 * 1000（提案在 72 小时后过期）。
HIGH_RISK_ACTION_APPROVAL_EXPIRY_MS = 24 * 60 * 60 * 1000（高风险操作在 24 小时后过期）。
RISK_LEVEL_MAP 将 RiskLevel 映射到 AuditRiskLevel。

错误类型：

ApprovalNotFoundError、ApprovalAlreadyDecidedError、ApprovalExpiredError、UnauthorizedSignerError、ApprovalConfirmationRequiredError（L3二次确认）。

公开函数：

createApprovalCheckpoint(...) - 创建一个待处理的检查点。
decideApprovalCheckpoint(...) - 记录决策（通过/拒绝）并写入审计。
expireOverdueCheckpoints(...) - 后台清理任务。
verifyApprovalLeaseToken(leaseToken) - 如果leaseToken 指定了尚未过期的已ApprovalCheckpoint，则返回 true。

两阶段审计：

createAuditEntry（预记录，状态=待处理）。
updateAuditEntry（决策后，状态=成功或失败）。
审批状态必须与审计状态匹配（每个检查点一个决策）。

高风险租约检查：

对于高风险/批量操作，leaseToken 是已审批的 ApprovalCheckpoint 的 `acp-...` id。执行Connector调用`verifyApprovalLeaseToken`，然后才发出approval.verified 审计。

## Harness快照

快照类型：Canary（灰度）前/`active`前/手动/计划。
快照状态：`active`/取代/回滚。

快照捕获：agentConfig JSON、workflowTemplates JSON、skillBindings JSON、connectorBindings JSON、memoryPolicy、policySnapshotVersion。这些字段存储为 Prisma Json 列。

调用 recordProposalSnapshot(proposalId)：

1. 审批通过后，Canary（灰度）启动前。
2. 手动激活前。
3. 定期进行计划快照。

RestoreFromSnapshot(snapshotId) 重新应用快照。

## Canary（灰度）服务

阈值仅来自@orrix/agent-os/kernel DEFAULT_CANARY_THRESHOLDS：

CANARY_PROMOTE_SUCCESS_RATE_THRESHOLD = DEFAULT_CANARY_THRESHOLDS.promotionSuccessRate。
CANARY_PROMOTE_ERROR_RATE_THRESHOLD = DEFAULT_CANARY_THRESHOLDS.promotionErrorRate。
CANARY_ROLLBACK_ERROR_RATE_THRESHOLD = DEFAULT_CANARY_THRESHOLDS.abortErrorRate。
DEFAULT_OBSERVATION_WINDOW_MS = DEFAULT_CANARY_THRESHOLDS.observationWindowMs。
默认流量百分比 = 10。

根据 AGENTS §4.4.1：错误率 < 5% 且成功率 > 90% 时允许晋级；`errorRate > 20%` 时触发 Early Abort。`CanaryStatus` 包括 `running`、`promoting`、`promoted`、`rolling_back`、`rolled_back`、`failed`。

公开函数：

startCanary({proposalId,agentId,snapshotId})。
recordObservation(canaryId,metrics) - 由 /api/cron/canary-eval 调用。
promoteCanary(canaryId, actor) - 更新灰度状态，并将 HarnessProposal 切换为 `active`。
rollbackCanary(canaryId, reason, actor) - 更新灰度状态并触发回滚流程。

## 回滚服务

顶级常量：ROLLBACK_TIMEOUT_MS = 5 * 60 * 1000。

触发器：

1. 自动：Canary（灰度）评估检测到错误率>阈值。
2. 手动：admin POST /api/rollbacks 或 POST /api/rollbacks/[id]/retry。

手动 API 存在`critical` 风险，需要 checkConfirmValue(confirm === true)。

原子性：

所有回滚工作都在单个 Prisma 事务中运行：

1. 从快照恢复Agent 状态。
2. 将Canary（灰度）期间创建的工作流/技能/Connector 记录标记为已`deprecated`。
3. 清除Canary（灰度）期技能和Connector绑定（双向usedByAgents 修剪）。

幂等性：

已经完成的回滚会立即短路。

审计事件：

`harness.rollback.completed`、`harness.rollback.failed`。

## 生命周期订单摘要

```
draft -> pending -> approved -> canary -> active
                              \-> rolled-back -> rolled-back (terminal)
                              \-> rejected
                              \-> draft (rewrite)
```

所有转换均以workspaceId、workflowRunId、traceId 作为顶级字段写入AuditLog。
