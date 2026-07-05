/**
 * Hermes Runtime Pool — 抽象端口定义
 *
 * 本文件定义 Runtime Pool 子域的全部外部依赖接口。本阶段（M2 MVP）所有接口
 * 均提供内存态实现（InMemoryMockProvisioner / InMemoryLeaseStore），但接口
 * 设计上不绑定任何存储/调度实现细节，确保后续可替换为真实实现：
 *
 * - M5：真实 RuntimeProvisioner（容器/进程管理）
 * - M6：真实 LeaseStore（Prisma 持久化 + Prisma Accelerate 缓存）
 * - M9：分布式锁替换当前内存态异步锁
 *
 * 设计约束（CLAUDE.md §12.1）：
 * - 此包只处理 runtime 生命周期管理，禁止 import Hermes 认知层业务逻辑
 * - 禁止在本阶段接入真实 Hermes Agent 进程或容器
 *
 * 契约来源（M1 产出，packages/event-contracts/src/runtime-pool.ts）：
 * - RuntimeLeaseRequest / RuntimeLease / RuntimeInvokeRequest / RuntimeInvokeResult
 * - RuntimeHeartbeatEvent / RuntimeIncident
 */

import type {
  RuntimeLeaseRequest,
  RuntimeLease,
  RuntimeInvokeRequest,
  RuntimeInvokeResult,
  RuntimeHeartbeatEvent,
  RuntimeIncident,
} from "@hermesclaw/event-contracts"

// ============================================================
// 资源画像（从 RuntimeLeaseRequest.resourceProfile 提取独立类型）
// ============================================================

/** 资源画像 —— 描述一个 Runtime 实例所需的计算资源。 */
export interface ResourceProfile {
  /** CPU 核心数（可为小数）。 */
  cpu: number
  /** 内存配额（MB）。 */
  memoryMb: number
  /** 超时秒数。 */
  timeoutSec: number
  /** 该实例最大并发会话数。 */
  maxSessions: number
  /**
   * M5 扩展：关联的工作区 ID（可选，用于真实进程/容器隔离）。
   * 仅 ProcessProvisioner 使用，MockProvisioner 忽略此字段。
   * 非 M1-M4 固化字段，M5 阶段新增，不影响已有契约兼容性。
   */
  workspaceId?: string
  /**
   * M5 扩展：关联的能力键（可选，用于日志与监控）。
   * 仅 ProcessProvisioner 使用，MockProvisioner 忽略此字段。
   */
  capabilityKey?: string
}

// ============================================================
// RuntimeProvisionerPort
// ============================================================

/** Provision 返回的 Runtime 实例句柄。 */
export interface RuntimeInstanceHandle {
  /** 分配的唯一 runtime 标识。 */
  runtimeId: string
  /** 不透明句柄（MVP 阶段为占位值，M5 替换为容器/进程引用）。 */
  handle: unknown
}

/**
 * RuntimeProvisionerPort —— Runtime 实例供应器抽象接口。
 *
 * 负责创建、销毁和健康检查 Runtime 实例。本阶段仅提供 InMemoryMockProvisioner
 * 占位实现（模拟 provision 耗时与偶发失败），M5 阶段替换为真实的容器/进程管理器。
 */
export interface RuntimeProvisionerPort {
  /**
   * 根据资源画像创建一个新的 Runtime 实例。
   *
   * @param spec - 所需资源规格
   * @returns 包含 runtimeId 和不透明句柄的实例引用
   * @throws 若 provision 失败（如资源不足或模拟故障）
   */
  provision(spec: ResourceProfile): Promise<RuntimeInstanceHandle>

  /**
   * 终止一个 Runtime 实例，释放其占用的所有资源。
   *
   * @param runtimeId - 要终止的实例 ID
   */
  terminate(runtimeId: string): Promise<void>

  /**
   * 检查指定 Runtime 实例的健康状态。
   *
   * @param runtimeId - 要检查的实例 ID
   * @returns true 表示健康，false 表示不健康/不可达
   */
  healthCheck(runtimeId: string): Promise<boolean>
}

// ============================================================
// LeaseStorePort
// ============================================================

/** 租约查询过滤条件。 */
export interface LeaseFilter {
  workspaceId?: string
  runtimeId?: string
  capabilityKey?: string
  status?: string
}

/**
 * LeaseStorePort —— 租约存储抽象接口。
 *
 * 负责 RuntimeLease 的 CRUD 与查询。本阶段提供 InMemoryLeaseStore（Map 实现），
 * M6 阶段替换为 Prisma 持久化实现。
 *
 * 接口设计保证了未来切换到 Prisma 时调用方零改动（只需替换 DI 注入的实现类）。
 */
export interface LeaseStorePort {
  /**
   * 保存一条租约记录（新建或更新）。
   * 幂等性：若 leaseId 已存在则覆盖更新。
   */
  saveLease(lease: RuntimeLease): Promise<void>

  /** 按 leaseId 获取单条租约。 */
  getLease(leaseId: string): Promise<RuntimeLease | undefined>

  /**
   * 按过滤条件列出活跃租约。
   * 仅返回 status 为 "granted" 或 "queued" 的租约（即未过期/未回收的租约）。
   */
  listActiveLeases(filter: LeaseFilter): Promise<RuntimeLease[]>

  /**
   * 按 workspaceId 列出该 workspace 下所有活跃租约。
   * 便捷方法，等价于 listActiveLeases({ workspaceId })。
   */
  listActiveLeasesByWorkspace(workspaceId: string): Promise<RuntimeLease[]>

  /**
   * 更新租约状态（如 granted → expired，queued → rejected 等）。
   * 若租约不存在则静默忽略。
   */
  updateLeaseStatus(leaseId: string, status: string, reason?: string): Promise<void>

  /** 删除一条租约记录。 */
  deleteLease(leaseId: string): Promise<void>

  /**
   * 检查指定 workspace 是否已存在某 capability 的活跃独占租约。
   * 用于 exclusive 模式的互斥判断。
   */
  hasActiveExclusiveLease(workspaceId: string, capabilityKey: string): Promise<boolean>

  /**
   * 查找指定 workspace + capabilityKey 的活跃 sticky 租约（未过期）。
   * 返回 undefined 表示不存在可复用租约。
   */
  findActiveStickyLease(workspaceId: string, capabilityKey: string): Promise<RuntimeLease | undefined>

  /**
   * 获取某 runtime 下的所有活跃租约 ID 列表。
   * 用于判断 reclaim 时是否需要 terminate 实例。
   */
  listLeaseIdsByRuntime(runtimeId: string): Promise<string[]>
}

// ============================================================
// AuditLogWriter（预留接口，本阶段不接入真实实现）
// ============================================================

/** 审计日志输入（与 apps/web 的 AuditInput 对齐但此处不依赖 Prisma）。 */
export interface AuditEntry {
  actor: string
  action: string
  targetType: string
  targetId: string
  detail?: string
  riskLevel?: "low" | "medium" | "high" | "critical"
  workspaceId: string
}

/**
 * AuditLogWriter —— 审计日志写入接口。
 *
 * M2 阶段仅定义接口和预留调用点，不接入真实 AuditLog 实现（无 Prisma 依赖）。
 * 默认提供的 NoopAuditLogWriter 将日志输出到 console，测试中可替换为内存收集器。
 *
 * M6 阶段替换为真实 Prisma writeAuditLog 实现。
 */
export interface AuditLogWriter {
  write(entry: AuditEntry): Promise<void>
}

// ============================================================
// RuntimeBindingSnapshot（M3 新增，CapabilityBinding 只读查询返回类型）
// ============================================================

/** Runtime 绑定快照 —— 描述一个 capability 当前绑定的 runtime 实例的状态。 */
export interface RuntimeBindingSnapshot {
  /** 绑定的 runtime 实例 ID。 */
  runtimeId: string
  /** 所属工作区。 */
  workspaceId: string
  /** Runtime 实例的健康状态。 */
  runtimeHealthStatus: "healthy" | "degraded" | "unavailable" | "unknown"
  /** 当前活跃的租约数量。 */
  activeLeaseCount: number
  /** 最近一次心跳时间，若从未上报则为 null。 */
  lastHeartbeatAt: Date | null
  /** 是否处于优雅排空中。 */
  isDraining: boolean
}
