# N1 Registry 写路径设计备忘

- **Story**：ORX-N1
- **任务**：Task N1-1（只读产出，单独 commit）
- **唯一契约蓝本**：[orrix-capability-contract-v1.md](../contracts/orrix-capability-contract-v1.md)
- **日期**：2026-08-13
- **性质**：本文档是 N1-2（写服务层）/ N1-3（路由族）/ N1-4（首批注册）的**设计契约**，只约束实现，不改代码。

---

## 0. 执行纪律（Owner 钦定，N1-2+ 写代码前固化）

### 0.1 三个执行条件（2026-08-13 Owner 批准全量开工所附）

1. **decide 路由分支：先补回归测试再改代码。**
   为既有 `canary` / `invite` / `resume` 三个分支各补一个行为快照测试并确认通过后，才允许追加 `inputSnapshot.type = "capability.lifecycle.transition"` 分支；`diff` 不得改动既有分支的任何一行。

2. **fail-closed 审计封装仅限 Registry 域使用。**
   `fail-closed-audit.ts` 只被 `registry-service.ts` 调用；禁止用它替换既有 fail-open 封装（`writeAuditLog` / `auditedWrite`）的其他调用方；平台级审计语义统一评估已登记为 **N1-F1**（[TECH_DEBT.md](../verification/TECH_DEBT.md)），N3 开工前复审，不在 N1 范围。

3. **写端点角色门禁 + resolve 只读性。**
   `/api/v2/capabilities` 所有写操作路由强制 admin/owner 角色（身份只认服务端会话，忽略请求体身份）；`resolve` 端点保持只读——`score` / `scoreBreakdown` 恒 `null`，以 spy 测试断言全程零 DB 写、零审计写、零外部调用。

### 0.2 G2 裁决（COEXIST_READONLY）

详见 [capability-registration-diff-report.md](../n0/capability-registration-diff-report.md) §9.5。要点：旧表 `CapabilityVersion` / `CapabilityUsageLog`、旧契约 `capability-registration.ts`、旧路由 `/api/capabilities/*` **只读**；新写路径仅 5 张 `OrrixCapability*` 表；**禁止旧表数据迁移**（N1-4 只注册新表，旧表数据不动）；复审期限 90 天且不晚于 N2 出口。

---

## 1. 写操作清单与幂等设计

写服务层 `apps/web/src/lib/server/capability-registry/registry-service.ts` 暴露 5 个函数，第一参数均为服务端解析的 `GovernanceContext`（`workspaceId` / `actorId` / `policySnapshotVersion`，来自会话，禁止来自请求体）。

| 函数 | 幂等键形态 | 对齐 Prisma 唯一约束 | 幂等语义 |
|---|---|---|---|
| `registerContract` | `workspaceId:contract:capabilityId:contractVersion` | `@@unique([workspaceId, capabilityId, contractVersion])` | 同键已完成 → 返回原 `contractId`，不重复写/审计 |
| `registerImplementation` | `workspaceId:implementation:implementationId:implementationVersion` | `@@unique([workspaceId, implementationId, implementationVersion])` | 同上，返回原 `implementationId` |
| `upsertBinding` | `workspaceId:binding:implementationId:policySnapshotVersion` | `@@unique([workspaceId, implementationId, policySnapshotVersion])` | upsert 语义；同键同内容为 no-op |
| `requestLifecycleTransition` | `workspaceId:lifecycle:implementationId:targetLifecycle` | 无 DB 唯一约束（service 层查重） | 同目标转换的已完成/待决请求 → 返回原 `approvalId` |
| `revokeCapability` | `workspaceId:revoke:implementationId` | 无（目标态即判据） | 已 `revoked` → no-op 返回 |

**幂等实现**：写前按幂等键 `findUnique/findFirst`；命中则返回既有结果（不重复写、不重复审计）；未命中则走完整流水线。生命周期转换的幂等键在 service 层用「最近一次同目标转换记录」判定，避免创建重复审批单。

---

## 2. 审批流接线图

### 2.1 转换分类

| 转换 | 是否立即生效 | 机制 |
|---|---|---|
| `draft→shadow` / `shadow→canary` / `canary→active` | 否（审批通过后生效） | 创建审批单，返回 `{ approvalId }` |
| `任意→revoked` | **是**（立即生效，事后补审） | `revokeCapability`，`reason` 必填 |
| `revoked→draft` | 否（审批） | 要求新 `implementationVersion` + 事故复盘引用必填 |

### 2.2 审批单创建（`requestLifecycleTransition`）

1. `assertLifecycleTransition(from, target)` 校验合法转换（N0 已提供守卫）。
2. 调用 [approval.ts](../../apps/web/src/lib/server/approval.ts) 的 `createApprovalCheckpoint`（复用既有 approvals 基础设施），`inputSnapshot` 固定携带：
   ```ts
   { type: "capability.lifecycle.transition", implementationId, capabilityId, from, to }
   ```
3. 返回 `{ approvalId }`；**状态不变**。

> `triggerReason` 复用 [human-approval-checkpoint.ts](../../packages/event-contracts/src/human-approval-checkpoint.ts) 既有 `ApprovalTriggerReason` 枚举值（**不新增枚举**，`event-contracts` 为 Protected File）。晋升类转换使用 `CANARY_ACTIVATION`（语义最近：灰度/晋升激活）；判别键以 `inputSnapshot.type` 为准，`triggerReason` 仅作风险/类型标签。

### 2.3 审批通过后的状态迁移（decide 路由回调）

- 在 `/api/approvals/[id]/decide/route.ts` **新增一个独立分支**（执行条件 1：先补 canary/invite/resume 三分支行为快照测试，再追加；diff 不改既有分支任何一行）。
- 判别：`inputSnapshot.type === "capability.lifecycle.transition"` 且 `decision === "approved"`。
- 动作：调用 `registry-service.executeLifecycleTransition(implementationId, from, to)` 执行实际状态迁移（写 `OrrixCapabilityImplementation.lifecycle`），迁移本身写审计 `capability.lifecycle.transition_completed`。
- 审批拒绝：状态保持原 lifecycle，写审计 `capability.lifecycle.transition_rejected`。
- 审批过期：`expireStaleCheckpoints` 既有机制处理，状态保持原 lifecycle，写审计。

### 2.4 立即生效路径（`revokeCapability`）

- 直接 `assertLifecycleTransition(from, "revoked")` + 更新 lifecycle + 写审计 `capability.revoked`。
- `reason` 必填；写入后标记「24h 内补审」（写一条审计 `capability.revoked` 附带 `needsPostApproval: true`），补审走事后创建审批单。

---

## 3. 审计双写策略

### 3.1 双写对象与顺序

1. **能力域审计**：写 `OrrixCapabilityAuditEvent`（`payload` 只存 `payloadHash` + 结构化元数据，不存敏感原文）。
2. **平台审计**：写既有 `AuditLog`（复用 `createAuditEntry` 的**预记录**语义，但不依赖其 fail-open 行为）。

### 3.2 失败语义（fail-closed，执行条件 2）

- 三者（DB 写入 + `OrrixCapabilityAuditEvent` + `AuditLog`）置于 **同一 `prisma.$transaction`**，任一失败即整体回滚，service 返回 `AUDIT_WRITE_FAILED`，禁止继续执行注册/转换。
- 封装为 `apps/web/src/lib/server/capability-registry/fail-closed-audit.ts`，**仅被 `registry-service.ts` 调用**；不替换 `writeAuditLog` / `auditedWrite` 的其他调用方（平台级统一见 N1-F1，N3 前复审，不在 N1 范围）。

### 3.3 事务边界

- `registerContract` / `registerImplementation` / `upsertBinding` / `revokeCapability`：`[写 Orrix 表 + 写 OrrixCapabilityAuditEvent + 写 AuditLog]` 单事务。
- `requestLifecycleTransition`：写审批单由既有 `createApprovalCheckpoint` 完成（其内部已写审计）；N1 额外补写一条 `capability.lifecycle.transition_requested` 到 `OrrixCapabilityAuditEvent`（与审批单写入同事务）。

---

## 4. 旧路由处置

对旧路由 `/api/capabilities/*`（`route.ts` / `[id]/route.ts` / `[id]/[version]/route.ts` / `binding-status/route.ts`）**仅追加响应头，不改业务逻辑**（G2 裁决 COEXIST_READONLY）：

```
Deprecation: true
Link: </api/v2/capabilities>; rel="successor-version"
```

最小 diff 方案：在旧路由返回 `Response` 前注入两个头（`new Response` 或 `Response.headers.set`），diff 不得超出头部注入所需的最小行数。行为与 N0 前快照一致（N1-5 测试 #7 快照对比）。

---

## 5. resolve 端点 N1 范围声明

`POST /api/v2/capabilities/resolve` 输入 `capabilityId + caseType`，输出 `CapabilityCandidateSet`（含全部排除者与 `exclusionReasons`）。

**N1 只做确定性资格过滤**（不评分、不排序）：

1. **lifecycle 可选性**：`draft` / `shadow` / `revoked` 不可选（`LIFECYCLE_NOT_SELECTABLE`）；`canary` / `active` 可选（`deprecated` 仅兼容存量 Case，不参与新任务选择）。
2. **workspace 作用域**：`tenant-private` 实现的 `workspaceId` 必须等于 ctx.workspaceId，否则 `WORKSPACE_SCOPE_VIOLATION`。
3. **contract range**：`satisfiesContractRange(contractVersion, contractVersionRange)` 不满足 → `CONTRACT_VERSION_MISMATCH`。
4. **健康状态**：`availability ∈ {unavailable, quarantined}` → `UNHEALTHY`。
5. **熔断状态**：`circuitBreaker.state === "open"` → `CIRCUIT_OPEN`。

**恒为 null**：`score`、`scoreBreakdown`、`selected`（N2 填充）。排序评分属 N2，N1 发现需评分才能回答的语义时记录为 N2 输入，禁止实现。

**只读性**（执行条件 3）：全程零 DB 写、零审计写、零外部调用（N1-5 测试 #6 spy 断言）。

---

## 6. 偏差记录（N1 Prompt 假设 vs 仓库现状，N1-0 已核实）

1. **N0 只交付契约层**：`capability-contract-schema.ts` / `capability-contract-utils.ts` / `capability-registry/repository.ts` 均不存在。处置：校验复用 [capability-contract.ts](../../packages/event-contracts/src/capability-contract.ts) 的 `validateCapabilityContract` / `validateCapabilityImplementation` / `validatePolicyBinding` 手写校验函数（返回 `ValidationResult`，等效 zod）；只读查询由 N1 在 service 层自实现（Prisma 直查 5 张 `OrrixCapability*` 表）。
2. **守卫命名偏差**：N0 无 `assertCapabilityIdFormat`（三段点分命名）与 `assertBindingNotLooserThanContract`（Binding 只能收紧）。处置：这两个守卫由 N1 在 `registry-service.ts` 自实现，不补进契约层（`event-contracts` 为 Protected File）。
3. **审计 fail-open 冲突**：既有 `writeAuditLog` / `createAuditEntry` / `auditedWrite` 均 fail-open，与 N1 fail-closed 要求冲突。处置：自研 `fail-closed-audit.ts`（§3），平台级统一见 N1-F1。
4. **审批回调为 decide 路由内联分支**：处置：`inputSnapshot.type` 判别隔离（§2.3），执行条件 1 约束。
5. **CLAUDE.md 章节编号错位**：N1 Prompt 引用的「第 17/8/9 节」在仓库版 [CLAUDE.md](../../CLAUDE.md)（v3.6）不存在。处置：计划/报告格式按 N1 Prompt 自带 A–G 与 Task N1-6 要求执行。
6. **`seed-ft-skills.ts` 已弃用**：真实能力源为 `seed-skills.ts` + `seed-trade-workflows.ts` + `seed-inquiry-workflow.ts` + `seed-ft-workflows.ts`；能力盘点以 [foreign-trade/manifest.yaml](../../industry-packs/foreign-trade/manifest.yaml)（12 skills + 11 workflows + 12 connectors）为准。
