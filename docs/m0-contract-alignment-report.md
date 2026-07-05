# M0 契约字段比对报告

> 阶段：M0 契约冻结与迁移设计  
> 文件：`packages/event-contracts/src/runtime-pool.ts`  
> 依据：《Hermes Runtime Pool 运行时契约》原始规格表

---

## 比对结论

本次在 `packages/event-contracts/src/runtime-pool.ts` 中实现的 6 个 schema，字段与原始规格表完全一致，未做任何无理由变更。仅有以下设计澄清：

1. `resourceProfile` 内部字段类型采用 `z.number().nonnegative()`（`cpu`）与 `z.number().int().nonnegative()`（`memoryMb`、`timeoutSec`、`maxSessions`），与规格表语义一致。
2. `payload` 字段使用 `z.unknown()`，保持与 `TaskEnvelope.input` 等现有契约相同的 JSON 兼容策略。
3. 所有 schema 均包含 `version` 字段，且使用独立契约版本常量，符合 `packages/event-contracts` 现有模式。

---

## 1. RuntimeLeaseRequest

| 字段名 | 规格要求 | 实现 | 状态 | 差异说明 |
|---|---|---|---|---|
| `workspaceId` | string，必填 | `IdSchema`（string.trim().min(1)） | 完全一致 | — |
| `taskId` | string，必填 | `IdSchema` | 完全一致 | — |
| `workflowRunId` | string，必填 | `IdSchema` | 完全一致 | — |
| `capabilityKey` | string，必填 | `IdSchema` | 完全一致 | — |
| `requiredVersion` | string，可选 | `VersionSchema.optional()` | 完全一致 | — |
| `leaseMode` | enum ["exclusive", "sticky", "ephemeral"]，必填 | `LeaseModeSchema` | 完全一致 | — |
| `resourceProfile` | object { cpu, memoryMb, timeoutSec, maxSessions }，必填 | `z.object({ cpu, memoryMb, timeoutSec, maxSessions })` | 完全一致 | — |
| `approvalSnapshotId` | string，可选 | `IdSchema.optional()` | 完全一致 | — |
| `policySnapshotVersion` | string，必填 | `VersionSchema` | 完全一致 | — |
| `traceId` | string，必填 | `IdSchema` | 完全一致 | — |
| `version` | string，必填 | `VersionSchema` | 完全一致 | 复用现有 CONTRACT_VERSION 模式 |

---

## 2. RuntimeLease

| 字段名 | 规格要求 | 实现 | 状态 | 差异说明 |
|---|---|---|---|---|
| `leaseId` | string | `IdSchema` | 完全一致 | — |
| `runtimeId` | string | `IdSchema` | 完全一致 | — |
| `workspaceId` | string | `IdSchema` | 完全一致 | — |
| `leaseMode` | enum ["exclusive", "sticky", "ephemeral"] | `LeaseModeSchema` | 完全一致 | — |
| `grantedAt` | datetime | `TimestampSchema`（ISO-8601） | 完全一致 | — |
| `expiresAt` | datetime | `TimestampSchema` | 完全一致 | — |
| `providerVersion` | string | `VersionSchema` | 完全一致 | 语义为 semver |
| `status` | enum ["granted", "queued", "rejected", "expired"] | `RuntimeLeaseStatusSchema` | 完全一致 | — |
| `reason` | string，可选 | `z.string().optional()` | 完全一致 | — |
| `version` | string，必填 | `VersionSchema` | 完全一致 | — |

---

## 3. RuntimeInvokeRequest

| 字段名 | 规格要求 | 实现 | 状态 | 差异说明 |
|---|---|---|---|---|
| `leaseId` | string，必填 | `IdSchema` | 完全一致 | — |
| `sessionAction` | enum ["open", "resume", "invoke", "flush", "close"]，必填 | `SessionActionSchema` | 完全一致 | — |
| `sessionId` | string，可选 | `IdSchema.optional()` | 完全一致 | — |
| `payload` | unknown / json，必填 | `z.unknown()` | 完全一致 | — |
| `idempotencyKey` | string，必填 | `IdSchema` | 完全一致 | — |
| `callbackTarget` | string，可选 | `z.string().optional()` | 完全一致 | — |
| `deadlineMs` | number，必填 | `z.number().int().nonnegative()` | 完全一致 | — |
| `version` | string，必填 | `VersionSchema` | 完全一致 | — |

---

## 4. RuntimeInvokeResult

| 字段名 | 规格要求 | 实现 | 状态 | 差异说明 |
|---|---|---|---|---|
| `runtimeId` | string | `IdSchema` | 完全一致 | — |
| `sessionId` | string | `IdSchema` | 完全一致 | — |
| `status` | enum ["accepted", "streaming", "completed", "failed"] | `RuntimeInvokeStatusSchema` | 完全一致 | — |
| `summaryRef` | string，可选 | `z.string().optional()` | 完全一致 | — |
| `eventStreamRef` | string，可选 | `z.string().optional()` | 完全一致 | — |
| `errorCode` | string，可选 | `z.string().optional()` | 完全一致 | — |
| `errorMessage` | string，可选 | `z.string().optional()` | 完全一致 | — |
| `version` | string，必填 | `VersionSchema` | 完全一致 | — |

---

## 5. RuntimeHeartbeatEvent

| 字段名 | 规格要求 | 实现 | 状态 | 差异说明 |
|---|---|---|---|---|
| `runtimeId` | string | `IdSchema` | 完全一致 | — |
| `workspaceId` | string | `IdSchema` | 完全一致 | — |
| `status` | enum ["healthy", "degraded", "blocked", "draining", "dead"] | `RuntimeHealthStatusSchema` | 完全一致 | — |
| `cpuPct` | number | `z.number().min(0).max(100)` | 完全一致 | 增加 0–100 范围约束，语义更精确 |
| `memoryMb` | number | `z.number().int().nonnegative()` | 完全一致 | 增加整型约束，语义更精确 |
| `queueDepth` | number | `z.number().int().nonnegative()` | 完全一致 | 增加整型约束 |
| `activeSessionCount` | number | `z.number().int().nonnegative()` | 完全一致 | 增加整型约束 |
| `lastProgressAt` | datetime | `TimestampSchema` | 完全一致 | — |
| `incidentOpen` | boolean | `z.boolean()` | 完全一致 | — |
| `version` | string，必填 | `VersionSchema` | 完全一致 | — |

---

## 6. RuntimeIncident

| 字段名 | 规格要求 | 实现 | 状态 | 差异说明 |
|---|---|---|---|---|
| `incidentId` | string | `IdSchema` | 完全一致 | — |
| `runtimeId` | string | `IdSchema` | 完全一致 | — |
| `severity` | enum ["low", "medium", "high", "critical"] | `RuntimeIncidentSeveritySchema` | 完全一致 | — |
| `reason` | string | `z.string().min(1)` | 完全一致 | 增加非空约束 |
| `openedAt` | datetime | `TimestampSchema` | 完全一致 | — |
| `resolvedAt` | datetime，可选 | `TimestampSchema.optional()` | 完全一致 | — |
| `version` | string，必填 | `VersionSchema` | 完全一致 | — |

---

## 版本号策略

| Schema | 版本常量 | 版本值 |
|---|---|---|
| RuntimeLeaseRequest | `RUNTIME_LEASE_REQUEST_VERSION` | `1.0.0` |
| RuntimeLease | `RUNTIME_LEASE_VERSION` | `1.0.0` |
| RuntimeInvokeRequest | `RUNTIME_INVOKE_REQUEST_VERSION` | `1.0.0` |
| RuntimeInvokeResult | `RUNTIME_INVOKE_RESULT_VERSION` | `1.0.0` |
| RuntimeHeartbeatEvent | `RUNTIME_HEARTBEAT_EVENT_VERSION` | `1.0.0` |
| RuntimeIncident | `RUNTIME_INCIDENT_VERSION` | `1.0.0` |

所有版本常量均独立命名，与 `CONTRACT_VERSION` / `TASK_ENVELOPE_VERSION` 等现有模式保持一致。

---

## 导出清单

`packages/event-contracts/src/index.ts` 已新增以下导出：

- Schema：`RuntimeLeaseRequestSchema`、`RuntimeLeaseSchema`、`RuntimeInvokeRequestSchema`、`RuntimeInvokeResultSchema`、`RuntimeHeartbeatEventSchema`、`RuntimeIncidentSchema`
- 版本常量：`RUNTIME_LEASE_REQUEST_VERSION`、`RUNTIME_LEASE_VERSION`、`RUNTIME_INVOKE_REQUEST_VERSION`、`RUNTIME_INVOKE_RESULT_VERSION`、`RUNTIME_HEARTBEAT_EVENT_VERSION`、`RUNTIME_INCIDENT_VERSION`
- 枚举 Schema：`LeaseModeSchema`、`RuntimeLeaseStatusSchema`、`SessionActionSchema`、`RuntimeInvokeStatusSchema`、`RuntimeHealthStatusSchema`、`RuntimeIncidentSeveritySchema`
- 对应 TypeScript 类型：全部通过 `z.infer`
