# Changelog

All notable changes to `@hermesclaw/event-contracts` will be documented in this file.

## 1.0.0 — 2026-07-05

### Added

- Runtime Pool 契约族（Runtime Pool Contracts），版本 `1.0.0`（`RUNTIME_POOL_CONTRACT_VERSION`）。
  - `RuntimeLeaseRequest`：向 Runtime Pool 申请运行实例租约的请求契约。
  - `RuntimeLease`：Runtime Pool 对租约申请的响应契约。
  - `RuntimeInvokeRequest`：通过已授予租约调用 Runtime 会话的请求契约。
  - `RuntimeInvokeResult`：Runtime 对会话调用的响应契约。
  - `RuntimeHeartbeatEvent`：Runtime 实例周期性心跳事件契约。
  - `RuntimeIncident`：Runtime 实例异常事件契约。
- 配套枚举 schema：`LeaseModeSchema`、`RuntimeLeaseStatusSchema`、`SessionActionSchema`、`RuntimeInvokeStatusSchema`、`RuntimeHealthStatusSchema`、`RuntimeIncidentSeveritySchema`。
- 不变量校验（zod `.refine()`）：
  - `RuntimeLeaseRequest.resourceProfile` 中 `cpu`、`memoryMb`、`timeoutSec`、`maxSessions` 必须为正数。
  - `RuntimeLease.expiresAt` 必须晚于 `grantedAt`。
  - `RuntimeInvokeRequest.deadlineMs` 必须为正数且不超过 300000ms。
  - `RuntimeIncident.resolvedAt` 存在时必须晚于 `openedAt`。

### Why

服务于 Hermes Runtime Pool 多租户生产化能力，为 M2 阶段实现 `RuntimePoolManager`、Capability-Runtime 绑定、Session 三表迁移提供类型安全的契约基础。

### Related

- M0 契约冻结评审
- `docs/m0-contract-alignment-report.md`
- AGENTS.md §3.6 Hermes Runtime Pool
- 《Capability/Session/Runtime 边界表》
