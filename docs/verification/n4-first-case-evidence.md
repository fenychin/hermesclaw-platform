# N4 首个长周期 Case 证据（foreign_trade.inquiry_triage）

- **日期**：2026-08-14
- **性质**：N4-4 首个长周期 Case 端到端实证（纯认知，无外部写）。
- **执行方式**：`case-runtime` 模块（case-service 状态机 + signal-handler + epoch-runner 串联 N3 + 真实 skill 执行），非 mock 冒充。

---

## 1. Case 类型与目标

- Case 类型：`foreign_trade.inquiry_triage`（询盘分诊，纯认知）
- 能力链：Epoch 1 = `inquiry.normalize` + `customer.profile`；Epoch 2 = `response.compose`
- 跨一次审批等待（人工确认分级）后恢复推进。

---

## 2. 全链路 ID 链（可回溯）

```
taskId  = task-inquiry-triage-1
caseId  = case-inquiry-triage-1
Epoch 1 = planId plan-task-inquiry-triage-1 → authorizationId auth-plan-task-inquiry-triage-1 → executionId exec-case-inquiry-triage-1-1
Epoch 2 = (同上 plan/authorization) → executionId exec-case-inquiry-triage-1-2
```

---

## 3. 状态迁移序列

```
DRAFT
  → activate            → ACTIVE
  → (Epoch 1 执行 + Checkpoint)
  → await_approval      → WAITING_APPROVAL
  → approval Signal(approved) → ACTIVE
  → (Epoch 2 执行 + Checkpoint)
  → complete            → COMPLETED
```

---

## 4. Signal 序列

| Signal | type | idempotencyKey | 分发结果 |
|---|---|---|---|
| sig-approval-1 | approval | `approvalIdempotencyKey(case, acp-inquiry-triage-1)` | `approval_approved`（去重命中前） |

> 重复 Signal 去重已验证（`handleSignal` 命中幂等键返回 `deduped=true`）。

---

## 5. Checkpoint 内容摘要

| Epoch | checkpointId 前缀 | frozenVersions.capabilityVersions | 真实执行 skill |
|---|---|---|---|
| 1 | `ckpt-…` | inquiry.normalize.v1 + customer.profile.v1 | inquiry-grade（询盘深度分析）+ customer-profile |
| 2 | `ckpt-…` | response.compose.v1 | write-development-letter（撰写开发信） |

两 checkpoint 的 checkpointId 内容寻址、互不相同（`(caseId, epochNo)` 唯一）。

---

## 6. 审计事件序列

```
Epoch 1: harness.plan.authorized → harness.node.started ×2 → harness.node.completed ×2
Epoch 2: harness.plan.authorized → harness.node.started ×1 → harness.node.completed ×1
```

累计 `plan.authorized` ×2、`node.completed` ×3（跨 2 个 Epoch）。

---

## 7. 诚实声明（边界）

1. **本实证为「模块级真实执行」**：状态机（advanceCase）、Signal 分发（handleSignal）、Epoch 循环（runEpoch 串联 N3 compile/authorize/execute + 真实 YAML skill 执行）均为真实代码路径，非 mock。
2. **DB 持久化未接线**：4 张 Case 表 migration 已生成（`20260814000000_add_orrix_case_runtime`，仅 CREATE），但 `migrate dev` 因 P1010（本机 PostgreSQL 用户/库不匹配）未 apply。本实证的 Case/Epoch/Checkpoint/Signal 为内存态，真实 DB 写入留待迁移 apply + 编排层持久化接线。
3. **真实 HTTP 接线未接**：decide 路由 `capability.case.approval` 分支、`/api/v2/cases/[id]/signal` 端点、cron tick 属「真实接线」层，本实证以模块级 Signal 序列模拟（等价语义，未走 HTTP）。

---

## 8. 与 N2-F2 的关联

本 Case 的 Epoch 执行仍经 `capability-executor` 的 resolve+load 路径（cost=0、durationMs≈文件读取），未做 LLM 语义执行。N2-F2（评分基于估计值）在本证据后仍有效，偏差分析仍推迟到 LLM 执行接线后。
