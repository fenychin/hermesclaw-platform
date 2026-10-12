# N4 Case 运行时设计备忘

- **Story**：ORX-N4
- **任务**：Task N4-1（只读产出，单独 commit）
- **上游输入**：[harness-plan-design.md](../n3/harness-plan-design.md)（N3）、[sparse-selector-design.md](../n2/sparse-selector-design.md)（N2）
- **日期**：2026-08-14
- **性质**：N4-2（新表+状态机）/ N4-3（Signal/Timer 接线）/ N4-4（首个长周期 Case）的设计契约，只约束实现，不改代码。

---

## 0. 执行纪律

1. **不引入 Temporal**：以「Case 状态机 + Postgres Checkpoint + 既有 schedules/cron 承载 Timer + Signal 表承载外部事件」实现。
2. **外部写默认不开**：Case 驱动 Epoch 只允许 `sideEffect = none | proposal` 的能力；放行低风险外部写须单独列计划 + 审批门 + Owner 批准。
3. **Case 状态迁移由 ORRIX Core 决策触发**（事件/审批/评估结论），Epoch 执行器禁止自行推进 Case。
4. 幂等优先：Signal 重复投递 / Timer 重复触发 / 审批回调重放必须有幂等键 + 去重。

---

## 1. 实体模型（4 表）

| 表 | 语义 | 关键字段 |
|---|---|---|
| `OrrixCase` | 业务目标容器 | `caseId`、`workspaceId`、`type`、`status`、`idempotencyKey`（唯一）、`currentEpoch`、`createdBy` |
| `OrrixCaseEpoch` | 一轮 Harness 执行 | `epochId`、`caseId`、`epochNo`、`planId`、`status`、`summaryId` |
| `OrrixCaseCheckpoint` | Epoch 边界快照（版本冻结） | `checkpointId`、`caseId`、`epochNo`（唯一 `(caseId, epochNo)`）、`frozenVersions`、`contextSnapshot` |
| `OrrixCaseSignal` | 外部事件（审批/客户回复/Timer/回调） | `signalId`、`caseId`、`type`、`payload`、`idempotencyKey`（唯一）、`receivedAt` |

**关系**：Case 1—N Epoch；Epoch 1—N Checkpoint（每 Epoch 边界一个）；Case 1—N Signal。

---

## 2. 状态机

```
DRAFT → ACTIVE → WAITING_EXTERNAL / WAITING_APPROVAL
        │              ↓（Signal 到达 / 审批通过）
        │         AT_RISK / COMPENSATING
        ▼
COMPLETED / CANCELLED / FAILED
```

| 迁移边 | 触发源 | 守卫 |
|---|---|---|
| DRAFT → ACTIVE | Core 决策（首 Epoch 编译成功） | 至少 1 个能力选择非空 |
| ACTIVE → WAITING_EXTERNAL | Core 决策（Epoch 需外部输入） | 无 |
| ACTIVE → WAITING_APPROVAL | Core 决策（Epoch 含审批门） | 审批门节点存在 |
| WAITING_APPROVAL → ACTIVE | `approval` Signal（approved） | approvalRef 匹配 + 未过期 |
| WAITING_EXTERNAL → ACTIVE | `external` Signal | 幂等键未消费 |
| ACTIVE → AT_RISK | Core 决策（Epoch 收敛 blocked） | 收敛 disposition=blocked |
| AT_RISK → COMPENSATING | Core 决策（需补偿） | 有补偿提案 |
| 任意 → COMPLETED/CANCELLED/FAILED | Core 决策 | COMPLETED：终态收敛 complete；FAILED：不可恢复错误 |

**铁律**：非法迁移抛 `CaseTransitionError`；每次迁移写审计（fail-closed）；迁移前先写当前 Checkpoint。

---

## 3. Epoch 循环

```
Signal 到达 → Core 重评估（Replan）→ N2 resolve → N3 compile/authorize/run
  → EpochResult → Checkpoint → advanceCase（状态迁移决策）
```

- `epoch-runner.ts` 串联 N2+N3，但**只产 EpochResult，不推进 Case**。
- 状态迁移统一由 `case-service.advanceCase` 执行（Core 决策函数）。

---

## 4. 幂等设计

| 路径 | 幂等键 | 去重 |
|---|---|---|
| Signal 重复投递 | `OrrixCaseSignal.idempotencyKey` 唯一 | 命中 → 丢弃 + 审计 |
| Timer 重复触发 | `(caseId, type=timeout, deadline)` | 已处理 → 跳过 |
| 审批回调重放 | `(caseId, approvalRef)` | 已消费 → 跳过 |
| Epoch 重试 | `(caseId, epochNo)` | Checkpoint 存在 → 复用结果 |

---

## 5. 权限与审计

- Case 事件注册进审计注册表（`case.created` / `case.status_changed` / `case.epoch_started` / `case.epoch_completed` / `case.signal_received` / `case.signal_deduped` / `case.checkpoint_written` / `case.degraded`）。
- 每个状态迁移写审计；fail-closed（复用 N1 `fail-closed-audit` 语义，见 ADR-N3-001）。

---

## 6. 持久化决策（UIRR 结论）

| 复用对象 | 复用结论 | 理由 |
|---|---|---|
| WorkflowRun（承载 Case） | ❌ 语义不符，但复用为 Epoch 执行载体 | WorkflowRun 绑定单 workflowId（单次运行），Case 是 1—N Epoch 的业务容器；Case 的 Epoch 内部仍走 WorkflowRun |
| schedules/cron（承载 Timer） | ✅ 复用 | `cron-utils.parseCronExpression` + `user-cron-runner.tickUserCronSchedules` 可承载「到期发现→timeout Signal」；禁止新建调度器 |
| decide 路由（审批回调） | ✅ 复用 + 扩展 | 沿用 N1 执行条件 1：先补既有分支回归测试，再加 `capability.case.approval` 分支 |
| HarnessSnapshot（承载 Checkpoint） | ❌ 语义不符 | HarnessSnapshot 是演进治理快照（canary/rollback），非 Epoch 边界版本冻结快照；Checkpoint 需新表 |

**结论**：4 张新表（OrrixCase/Epoch/Checkpoint/Signal）需自研，L5 复用 cron/decide/WorkflowRun/fail-closed-audit。

---

## 7. 降级路径

`case-runtime.enabled=false` → 回退 N3 单 Epoch 直通（不建 Case，直接 compile/authorize/run），写 `case.degraded` 审计。

---

## 8. 补偿边界

N4 只做「补偿提案」（`COMPENSATING` 状态 + 提案），**不做自动补偿执行**；不可逆动作仍需人工审批。补偿执行是后续独立事项。

---

## 9. 4 表 schema 草案

```prisma
model OrrixCase {
  id             String   @id @default(cuid())
  caseId         String   @unique
  workspaceId    String
  type           String   // e.g. "foreign_trade.inquiry_triage"
  status         String   @default("DRAFT")
  idempotencyKey String   @unique
  currentEpoch   Int      @default(0)
  createdBy      String
  createdAt      DateTime @default(now())
  updatedAt      DateTime @updatedAt
  @@index([workspaceId, status])
  @@map("orrix_cases")
}

model OrrixCaseEpoch {
  id        String   @id @default(cuid())
  epochId   String   @unique
  caseId    String
  epochNo   Int
  planId    String?
  status    String   @default("RUNNING")
  summaryId String?
  createdAt DateTime @default(now())
  @@unique([caseId, epochNo])
  @@map("orrix_case_epochs")
}

model OrrixCaseCheckpoint {
  id              String   @id @default(cuid())
  checkpointId    String   @unique
  caseId          String
  epochNo         Int
  frozenVersions  Json
  contextSnapshot Json
  createdAt       DateTime @default(now())
  @@unique([caseId, epochNo])
  @@map("orrix_case_checkpoints")
}

model OrrixCaseSignal {
  id              String   @id @default(cuid())
  signalId        String   @unique
  caseId          String
  type            String   // approval | external | timeout | callback
  idempotencyKey  String   @unique
  payload         Json
  receivedAt      DateTime @default(now())
  consumedAt      DateTime?
  @@index([caseId, type])
  @@map("orrix_case_signals")
}
```

---

## 10. UIRR 决策表（v3.44 强制）

**任务**：N4 长周期 Case 运行时　**运行域**：Hermes Control Kernel 控制面 + 既有 scheduler/approvals 复用

| 层级 | 候选方案 | 结果 | 理由 |
|---|---|---|---|
| L1 Industry Pack | manifest 扩展 | ❌ | Case 生命周期是运行时，非声明资产 |
| L2 Harness 治理对象 | WorkflowTemplate 改写 | ❌ | 演进治理 ≠ 长周期状态机 |
| L3 OpenClaw 上游 | 直接执行 | ❌ | Case 推进属 Core 决策 |
| L4 Hermes Agent 上游 | — | ❌ | 无长周期 Case 状态机 |
| L5 既有 | cron/scheduler + decide 路由 + WorkflowRun + fail-closed-audit | ✅ 复用 | Timer / 审批回调 / Epoch 执行载体 / 审计 |
| L6 自研 | 4 表 + case-service/epoch-runner/checkpoint-writer/signal-handler/idempotency | ✅ | Case 状态机 + Checkpoint 语义上游无等价物 |

**最终声明**：
- ✅ 复用 `cron-utils`/`user-cron-runner`（Timer）、`decide` 路由（审批回调）、`WorkflowRun`（Epoch 执行载体）、`fail-closed-audit`（审计）
- 🆕 自研 `OrrixCase`/`OrrixCaseEpoch`/`OrrixCaseCheckpoint`/`OrrixCaseSignal` 4 表 + `case-runtime/` 服务层（Case 状态机 + Checkpoint 语义无上游等价物）
- **退出条件**：无（长周期状态机是 Core 控制面固有职责）
