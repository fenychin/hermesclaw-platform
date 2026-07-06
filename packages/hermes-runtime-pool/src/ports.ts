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
  leaseMode?: string  // M6 扩展：支持按 leaseMode 过滤（如 sticky/exclusive）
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
   *
   * @param lease - 租约记录
   * @param capabilityKey - M6 扩展：关联的能力键（可选），用于持久化 Store 的
   *   capability-aware 查询（hasActiveExclusiveLease / findActiveStickyLease）。
   *   内存态 Store 忽略此参数。
   */
  saveLease(lease: RuntimeLease, capabilityKey?: string): Promise<void>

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

// ============================================================
// RuntimeApprovalPort（M7 新增，审批前置拦截）
// ============================================================

/**
 * Hermes 侧需要审批的高风险操作类型。
 *
 * 这些操作会触发事前阻塞审批流程：操作参数先创建审批检查点（status=pending），
 * 审批通过后由 executeGrantedAction 真正执行。正常的 createLease / reclaim 等
 * 自动化路径不受影响。
 */
export type HighRiskOperationType =
  | "runtime.cross_tenant_isolation_exception"
  | "runtime.global_quota_increase"
  | "runtime.force_preempt_exclusive_lease"
  | "runtime.manual_terminate_healthy_runtime"

/**
 * RuntimeApprovalPort —— 审批桥接端口。
 *
 * RuntimePoolManager 通过此端口向外部审批系统发起审批请求。
 * 审批系统（如 apps/web 的 runtime-approval-binding.ts）实现此接口，
 * 通过 DI（构造函数注入）接入 RuntimePoolManager。
 *
 * 设计约束（CLAUDE.md §12.1）：
 * - RuntimePoolManager 不依赖 apps/web 的 approval.ts
 * - 审批流程通过此端口解耦
 * - 正常 createLease / 自动 reclaim 路径：若提供 quotaCheck，超额请求进入 pending_approval
 */
export interface RuntimeApprovalPort {
  /**
   * 发起一个审批请求。
   *
   * 调用此方法后，底层 Runtime 操作不会立即执行，而是先创建审批检查点。
   * 调用方必须等待审批通过后，通过 executeGrantedAction(checkpointId) 触发执行。
   *
   * @returns 包含 checkpointId 和 status="pending" 的结果
   */
  requestApproval(params: {
    operationType: string
    workspaceId: string
    requestedBy: string
    payload: Record<string, unknown>
  }): Promise<{ checkpointId: string; status: "pending" }>

  /**
   * RP-06：检查 createLease 是否需要审批门禁。
   *
   * 当 workspace 的并发租约数超过配额时，返回 { needsApproval: true, checkpointId }
   * 触发审批流程，createLease 进入 pending_approval 状态。
   *
   * @returns needsApproval=false 直接放行；needsApproval=true 附带 checkpointId 等待审批
   */
  checkLeaseQuota?(request: RuntimeLeaseRequest): Promise<{
    needsApproval: boolean
    checkpointId?: string
    reason?: string
  }>
}

/**
 * RuntimeApprovalRequestResult —— 高风险操作的审批请求结果。
 *
 * 由四个高风险方法返回。调用方通过 checkpointId 跟踪审批状态，
 * 审批通过后调用 executeGrantedAction(checkpointId) 真正执行底层操作。
 */
export interface RuntimeApprovalRequestResult {
  /** 审批检查点 ID（用于后续查询和决策）。 */
  checkpointId: string
  /** 审批状态（始终为 pending，等待审批人决策）。 */
  status: "pending"
  /** 操作类型。 */
  operationType: HighRiskOperationType
  /** 工作区 ID。 */
  workspaceId: string
  /** 发起者。 */
  requestedBy: string
  /** 发起时间（ISO-8601）。 */
  requestedAt: string
}

/**
 * executeGrantedAction 的返回结果。
 */
export interface ApprovedActionExecutionResult {
  /** 执行是否成功。 */
  success: boolean
  /** 操作类型。 */
  operationType: HighRiskOperationType
  /** 执行结果（成功时）。 */
  result?: Record<string, unknown>
  /** 错误信息（失败时）。 */
  error?: string
  /** 是否已触发补偿。 */
  compensated?: boolean
}
