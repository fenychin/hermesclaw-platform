/**
 * @hermesclaw/hermes-runtime-pool — 统一导出
 *
 * Hermes Runtime Pool 负责 Runtime 实例的租约全生命周期管理。
 * 本阶段（M2 MVP）为纯内存态实现，M5/M6/M9 阶段逐步替换为真实实现。
 *
 * 架构边界（CLAUDE.md §12.1）：
 * - 此包只处理 runtime 生命周期管理
 * - 禁止 import Hermes 认知层业务逻辑
 * - 禁止直接调用 OpenClaw Adapter
 */

// 抽象端口
export type {
  RuntimeProvisionerPort,
  LeaseStorePort,
  AuditLogWriter,
  ResourceProfile,
  RuntimeInstanceHandle,
  LeaseFilter,
  AuditEntry,
  RuntimeBindingSnapshot,
  RuntimeApprovalPort,
  HighRiskOperationType,
  RuntimeApprovalRequestResult,
  ApprovedActionExecutionResult,
} from "./ports"

// 实现类
export { InMemoryMockProvisioner } from "./mock-provisioner"
export type { MockProvisionerOptions } from "./mock-provisioner"
export { InMemoryLeaseStore } from "./in-memory-lease-store"
export { HeartbeatMonitor } from "./heartbeat-monitor"
export type { HeartbeatRecord, HeartbeatMonitorOptions } from "./heartbeat-monitor"
export { RuntimePoolManager } from "./runtime-pool-manager"
export type { RuntimePoolManagerOptions } from "./runtime-pool-manager"

// M5 新增：真实 ProcessProvisioner
export { ProcessProvisioner } from "./process-provisioner"
export type { ProcessProvisionerOptions, SecretsProvider } from "./process-provisioner"

// M9 新增：Runtime Incident 监控与 Fallback 路由
export {
  RuntimeIncidentMonitor,
  IncidentClassification,
  AlarmChannel,
  FallbackStrategy,
  decideFallback,
  decideAlarm,
} from "./runtime-incident-monitor"
export type {
  IncidentRepositoryPort,
  AlarmDispatcherPort,
  FallbackDecisionInput,
  FallbackDecision,
  CreateIncidentInput,
  UpdateIncidentInput,
} from "./runtime-incident-monitor"

// M9 新增：独立 Fallback Provider Router（任务 3 验收）
export {
  routeFallback,
  buildIncidentFromFallback,
  buildApprovalPayloadFromFallback,
} from "./fallback-provider-router"
export type {
  ProviderCandidate,
  FallbackRouterInput,
  FallbackRouterOutput,
  FallbackExecutionResult,
  RuntimeIncident,
} from "./fallback-provider-router"

