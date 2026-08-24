# 07 - Hermes 运行时池

Hermes 运行时池是在多租户生产中托管 Hermes Agent进程的标准 shell。它拥有实例生命周期、租约管理、心跳监控和事件响应。

AGENTS §3.6 禁止在主 Web 进程内生成长期存在的 Hermes 子进程。池强制执行该边界。

来源：packages/agent-os/src/runtime-pool。

> 归档说明：该包已并入 @orrix/agent-os 伞包（Phase 5），现为运行时池子模块。

## 模块

```
packages/agent-os/src/runtime-pool/
  index.ts                      Unified exports
  ports.ts                      Abstractions (provisioner, lease store, audit writer, approvals)
  runtime-pool-manager.ts       PoolManager core (62KB)
  in-memory-lease-store.ts      In-memory lease store
  mock-provisioner.ts           In-memory mock runtime provisioner
  process-provisioner.ts        M5+ real OS process provisioner
  heartbeat-monitor.ts          Per-lease heartbeat monitor
  runtime-incident-monitor.ts   Incident classification plus alarm routing
  fallback-provider-router.ts   Fallback provider routing (LLM fallback)
```

## 合约

来源：packages/agent-os/src/event-contracts/runtime-pool.ts。

- RuntimeLeaseRequest 包括workspaceId、taskId、workflowRunId、capabilityKey、leaseMode、resourceProfile，以及可选的approvalSnapshotId 和policySnapshotVersion。
- RuntimeLease包括leaseId、runtimeInstanceId、状态（已授予/已排队/已拒绝/已过期/待审批）、expiresAt、traceId。
- LeaseMode = 独占/粘性/短暂。
- RUNTIME_POOL_CONTRACT_VERSION = 1.0.0（通过 RUNTIME_LEASE_REQUEST_VERSION 跟踪每个合同的版本）。

## 租约模式政策

###独家

一个Workspace，一种能力，一份租约。并发请求被拒绝。

### 粘性

重用相同的仍然有效的粘性租约（workspaceId，capabilityKey）；只需延长expiresAt即可。避免重新创建成本。

### 短暂的

MVP 返回被拒绝的原因是“MVP 不支持短暂模式，使用独占或粘性”。计划用于 M12 第 2 阶段（一次性 5 分钟 TTL 加自动回收加 RuntimeApprovalPort 桥接）。

来源：packages/agent-os/src/runtime-pool/runtime-pool-manager.ts（顶部评论块）。

## 并发策略（MVP）

在 createLease 中使用 AsyncMutex（基于映射）来防止竞争。对于单进程 MVP 来说足够了。 M9生产交换机将其替换为Redis分布式锁。

## 供应商

- InMemoryMockProvisioner - 测试中使用的模拟。
- ProcessProvisioner - 真正的操作系统进程生成器 (M5+)。

ProcessProvisionerOptions 携带机密 (SecretsProvider)、env 和 command。

## 心跳监测器

- HeartbeatMonitor 跟踪每个租约的最后一个心跳时间戳。
- 记录 HeartbeatRecord：leaseId、runtimeInstanceId、lastHeartbeatAt、expiresAt、status。
- 检测停滞的租约并触发驱逐或事件。

## 事件监视器和后备路由器 (M9)

- RuntimeIncidentMonitor 通过 IncidentClassification 对事件进行分类并发出 AlarmChannel 目标（AuditLog 通道始终启用）。
- FallbackStrategy 返回一个决策对象；导出decideFallback 和decideAlarm。
-routeFallback是独立的后备路由器；构建 RuntimeIncident，返回 FallbackExecutionResult。
- 发出的审计事件：runtime.lease.requested、runtime.session.opened、runtime.invoke.started、runtime.invoke.completed、runtime.invoke.failed、runtime.draining、runtime.reclaimed、runtime.incident.opened。

## 审计日志写入器端口

ports.ts 导出 AuditLogWriter 接口。在 apps/web 中的 apps/web/src/lib/server/runtime-pool/prisma-audit-log-writer.ts 中实现。每个 AGENTS §3.5 v3.28 的标准字段：workspaceId、workflowRunId、traceId 必须是审计插入中的顶级键。

## 连接到apps/web

1. 通过 pnpm --filter @orrix/agent-os/runtime-pool build 进行构建。
2. 在apps/web中使用factory.ts构建一个带有Prisma租约存储和审计日志编写器的管理器。
3. 通过bindRuntimeToCapability 将管理器传递到能力注册表，以公开每个功能的运行时租用状态。

## 边界规则

- 不得导入 Hermes 认知逻辑。
- 不得直接调用 OpenClaw 适配器。
- 不得实现会话逻辑（位于会话表中；请参阅架构部分）。
- 不得在池外生成 Hermes 进程；唯一允许的流是 ProcessProvisioner。