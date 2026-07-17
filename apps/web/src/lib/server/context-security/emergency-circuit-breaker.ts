/**
 * 紧急上下文熔断器（P0 上下文安全边界 · 第一批紧急止血）
 *
 * 作用：在检测到敏感数据泄露事件、或安全组件不可用时，全局关闭所有上下文注入路径，
 *       使 LLM 仅能接收用户当前轮的明文消息，进入"零项目上下文"安全降级模式。
 *
 * 触发条件（任一成立即熔断）：
 *  - DLP 高置信度命中密钥/凭据/系统配置
 *  - capsule 签名失效/过期/tenant 不匹配
 *  - 缺少 workflowRunId/traceId/授权决策/OpenClaw 回执
 *  - 输出过滤器异常/策略引擎不可用/审计写入失败
 *  - 第三方模型端点的零留存保证无法验证
 *  - 手动触发（管理员 P0 演练）
 *
 * 熔断后行为（Fail Closed）：
 *  - 关闭项目空间自动注入
 *  - 关闭系统配置注入
 *  - 关闭调试上下文
 *  - 关闭全量文件摘要
 *  - 关闭会话记忆回填
 *  - 关闭 URL/深度研究/搜索隐式抓取
 *  - 关闭 AGENTS.md 治理条款注入
 *  - 关闭日志摘要条件注入
 *
 * 上线前动作 1：多实例一致性
 *  - 熔断器状态通过 CircuitBreakerBackend 持久化到 DB（多实例共享）
 *  - 内存状态作为短 TTL 缓存（5s），减少 DB 读取压力
 *  - 无 backend 注入时退化为纯内存模式（测试用）
 *
 * 三域归属：Hermes Control Kernel（策略与治理层）
 */
import { logger } from "@/lib/logger";
// p0-2-7：9 类审计事件落地 + 上线前动作 2：熔断恢复审计
import { auditContextInjectionBlocked, auditContextInjectionRestored } from "./audit-recorder";

/** 熔断原因码 */
export type CircuitBreakerReason =
  | "DLP_HIGH_CONFIDENCE_LEAK"
  | "CAPULE_SIGNATURE_INVALID"
  | "MISSING_GOVERNANCE_FIELDS"
  | "OUTPUT_FILTER_UNAVAILABLE"
  | "POLICY_ENGINE_UNAVAILABLE"
  | "AUDIT_WRITE_FAILED"
  | "ZERO_RETENTION_UNVERIFIABLE"
  | "MANUAL_P0_DRILL"
  | "RESTRICTED_DATA_DETECTED";

/** 熔断状态 */
interface CircuitBreakerState {
  /** 是否已熔断（true = 所有上下文注入路径关闭） */
  tripped: boolean;
  /** 熔断原因 */
  reason?: CircuitBreakerReason;
  /** 熔断时间戳 */
  trippedAt?: string;
  /** 熔断操作者（手动触发时填写） */
  trippedBy?: string;
  /** 关联的事件 ID（用于审计追溯） */
  incidentId?: string;
  /** 解除熔断的审批 checkpoint ID */
  resetApprovalCheckpointId?: string;
  /** 解除操作者 */
  resetBy?: string;
}

// ============================================================
// 上线前动作 1：CircuitBreakerBackend 接口（多实例一致性）
// ============================================================

/**
 * 熔断器后端接口 — 由 apps/web 启动时注入 Prisma 实现。
 *
 * 生产环境多实例部署时，所有实例共享同一 DB 状态，
 * 任一实例触发熔断后，其他实例在 TTL 缓存过期后（最多 5s）读取到新状态。
 */
export interface CircuitBreakerBackend {
  /** 读取熔断状态（从 DB） */
  readState(): Promise<CircuitBreakerState>;
  /** 触发熔断（条件 UPDATE：仅在未熔断时写入） */
  trip(
    reason: CircuitBreakerReason,
    actor: string,
    incidentId?: string,
  ): Promise<{ ok: boolean; alreadyTripped?: boolean }>;
  /** 解除熔断（条件 UPDATE：仅在已熔断且审批通过时写入） */
  reset(
    approvalCheckpointId: string,
    actor: string,
  ): Promise<{ ok: boolean; reason?: string }>;
}

/** 内存缓存 TTL（毫秒）— 过期后从 DB 重新读取 */
const CACHE_TTL_MS = 5000;

/**
 * C4 修复：DB 不可用 grace period（毫秒）。
 *
 * 多实例一致性场景下，若 DB 读取失败：
 *  - 在 grace period 内（默认 30s）：保持当前内存状态，给 DB 恢复时间
 *  - 超过 grace period：强制 Fail Closed（tripped=true），停止所有上下文注入
 *
 * 这避免了"实例 A 在 DB 中熔断 → 实例 B DB 读取超时 → 实例 B 内存仍为
 * tripped=false → 继续向 LLM 注入上下文 → 绕过熔断"的安全漏洞。
 *
 * grace period 取值：太短会导致 DB 抖动误熔断，太长会延长安全降级延迟；
 * 30s 平衡了 DB 短暂抖动恢复窗口与安全风险敞口。
 */
const DB_FAILURE_GRACE_PERIOD_MS = 30_000;

let state: CircuitBreakerState = {
  tripped: false,
};

/** 注入的 DB 后端（生产环境使用，未注入时为 null） */
let backend: CircuitBreakerBackend | null = null;

/** 内存缓存上次从 DB 同步的时间戳 */
let lastSyncAt = 0;

/**
 * C4 修复：DB 读取失败的累计计时。
 *
 * - `dbFailureStartedAt === null`：当前未发生 DB 读取失败
 * - `dbFailureStartedAt === <timestamp>`：DB 读取失败中，从该时刻开始计时
 *
 * 当 DB 读取成功时重置为 null；超过 grace period 时强制 Fail Closed。
 */
let dbFailureStartedAt: number | null = null;

/**
 * 读取环境变量 HERMES_CONTEXT_BREAKER_DEFAULT_TRIPPED 的初始值。
 * 用于 P0 演练或紧急止血场景下，部署时即默认熔断。
 */
function readInitialTripped(): boolean {
  const flag = process.env.HERMES_CONTEXT_BREAKER_DEFAULT_TRIPPED;
  return flag === "true" || flag === "1";
}

if (readInitialTripped()) {
  state = {
    tripped: true,
    reason: "MANUAL_P0_DRILL",
    trippedAt: new Date().toISOString(),
    trippedBy: "env:HERMES_CONTEXT_BREAKER_DEFAULT_TRIPPED",
  };
  logger.warn("[ContextCircuitBreaker] 启动时即处于熔断状态（env 默认值）", {
    reason: state.reason,
    trippedAt: state.trippedAt,
  });
}

/**
 * 注册熔断器 DB 后端（由 apps/web 启动时注入 Prisma 实现）。
 *
 * 注入后，熔断器状态将通过 DB 共享，多实例一致。
 * 未注入时（如测试），退化为纯内存模式。
 */
export function registerCircuitBreakerBackend(
  dbBackend: CircuitBreakerBackend,
): void {
  backend = dbBackend;
  lastSyncAt = 0; // 强制下次读取时从 DB 同步
  logger.info("[ContextCircuitBreaker] DB 后端已注册，多实例一致性已启用");
}

/**
 * 重置后端（仅用于测试）。
 */
export function resetCircuitBreakerBackend(): void {
  backend = null;
  state = { tripped: false };
  lastSyncAt = 0;
  dbFailureStartedAt = null;
}

/**
 * 查询当前熔断状态。
 * 熔断生效时，所有上下文注入路径必须返回空值并跳过注入。
 *
 * 上线前动作 1：若有 backend，先返回内存缓存（TTL 内），
 * 缓存过期则从 DB 同步。无 backend 时返回纯内存状态。
 */
export function isContextInjectionBlocked(): boolean {
  return state.tripped;
}

/**
 * 异步查询熔断状态（带 DB 同步）。
 *
 * 上线前动作 1：若有 backend 且缓存过期，从 DB 读取最新状态。
 * 调用方应在非热路径（如请求开始时）调用此函数。
 * 热路径（如 prompt 拼接）调用同步版 isContextInjectionBlocked()。
 *
 * C4 修复：DB 读取失败时实现真正的 Fail Closed：
 *  - DB 读取成功：重置失败计时器，返回最新状态
 *  - DB 读取失败且 grace period 内：保持当前内存状态（容忍短暂抖动）
 *  - DB 读取失败且超过 grace period：强制 tripped=true，停止所有上下文注入
 *    （避免实例 A 在 DB 中熔断后，实例 B 因 DB 不可用而 Fail Open）
 */
export async function isContextInjectionBlockedAsync(): Promise<boolean> {
  if (!backend) {
    return state.tripped;
  }
  const now = Date.now();
  if (now - lastSyncAt < CACHE_TTL_MS) {
    return state.tripped;
  }
  // 缓存过期，从 DB 同步
  try {
    const dbState = await backend.readState();
    state = dbState;
    lastSyncAt = now;
    // DB 读取成功，重置失败计时器
    dbFailureStartedAt = null;
  } catch (err) {
    // C4 修复：DB 读取失败时的 Fail Closed 决策
    if (dbFailureStartedAt === null) {
      dbFailureStartedAt = now;
      logger.warn(
        "[ContextCircuitBreaker] DB 状态同步失败，进入 grace period（保持当前内存状态）",
        {
          error: err instanceof Error ? err.message : String(err),
          currentTripped: state.tripped,
          gracePeriodMs: DB_FAILURE_GRACE_PERIOD_MS,
        },
      );
    }

    const failureElapsed = now - (dbFailureStartedAt ?? now);
    if (failureElapsed >= DB_FAILURE_GRACE_PERIOD_MS) {
      // 超过 grace period —— 强制 Fail Closed（保守视为已熔断）
      // 这避免了"实例 A 在 DB 中熔断 → 实例 B DB 不可用 → 实例 B 继续注入上下文"的安全漏洞
      logger.error(
        "[ContextCircuitBreaker] DB 故障超过 grace period，强制 Fail Closed",
        {
          error: err instanceof Error ? err.message : String(err),
          failureElapsedMs: failureElapsed,
          gracePeriodMs: DB_FAILURE_GRACE_PERIOD_MS,
          previousTripped: state.tripped,
        },
      );
      if (!state.tripped) {
        const previousTrippedAt = state.trippedAt;
        state = {
          tripped: true,
          reason: "AUDIT_WRITE_FAILED", // 复用审计失败原因码（DB 不可用属同类安全失败）
          trippedAt: new Date().toISOString(),
          trippedBy: "system:db-unavailable-grace-expired",
        };
        // 写审计（同步 fire-and-forget；审计失败也无所谓，因为已强制 tripped）
        auditContextInjectionBlocked({
          traceId: undefined,
          feature: "circuit-breaker",
          reason: "DB_UNAVAILABLE_GRACE_EXPIRED",
          trippedAt: state.trippedAt as string,
          previousTrippedAt,
        });
      }
      return true;
    }
    // grace period 内：保持当前内存状态（容忍 DB 短暂抖动）
    // 若当前已熔断则继续熔断；若当前未熔断则保持未熔断（避免误熔断）
  }
  return state.tripped;
}

/**
 * 查询完整熔断状态（含原因与时间戳，用于审计与前端展示）。
 */
export function getCircuitBreakerState(): Readonly<CircuitBreakerState> {
  return { ...state };
}

/**
 * 触发熔断。一旦触发，只能通过 resetCircuitBreaker 并传入审批 ID 解除。
 *
 * 上线前动作 1：若有 backend，同步写 DB（条件 UPDATE 保证多实例原子性）。
 * 即使 DB 写入失败，内存状态也会立即熔断（Fail Closed）。
 *
 * @param reason  熔断原因码
 * @param actor   触发者（"system" / "admin:<userId>" / "env"）
 * @param incidentId 关联的 LeakIncident ID
 */
export function tripCircuitBreaker(
  reason: CircuitBreakerReason,
  actor: string = "system",
  incidentId?: string,
): void {
  if (state.tripped) {
    logger.warn("[ContextCircuitBreaker] 已处于熔断状态，忽略重复触发", {
      existingReason: state.reason,
      newReason: reason,
    });
    return;
  }
  const previousTrippedAt = state.trippedAt;
  const now = new Date().toISOString();
  state = {
    tripped: true,
    reason,
    trippedAt: now,
    trippedBy: actor,
    incidentId,
  };
  logger.error("[ContextCircuitBreaker] 已触发熔断 — 所有上下文注入路径关闭", {
    reason,
    trippedAt: now,
    trippedBy: actor,
    incidentId,
  });

  // p0-2-7 审计：context.injection.blocked
  auditContextInjectionBlocked({
    feature: "circuit-breaker.trip",
    reason,
    trippedAt: now,
    previousTrippedAt,
  });

  // 上线前动作 1：同步到 DB（异步，不阻塞主链路）
  if (backend) {
    const activeBackend = backend; // 捕获到局部 const 以便闭包内安全引用
    void activeBackend
      .trip(reason, actor, incidentId)
      .then((result) => {
        if (result.alreadyTripped) {
          // DB 中已被其他实例熔断，同步其状态
          void activeBackend.readState().then((dbState) => {
            state = dbState;
            lastSyncAt = Date.now();
          });
        }
      })
      .catch((err) => {
        logger.error("[ContextCircuitBreaker] DB 熔断写入失败（内存已熔断，保持 Fail Closed）", {
          error: err instanceof Error ? err.message : String(err),
        });
        // DB 写入失败但内存已熔断，保持 Fail Closed
        // 其他实例在 TTL 过期后从 DB 读取时可能看不到新状态
        // 但当前实例已熔断，保证了当前实例的安全
      });
  }
}

/**
 * 解除熔断。
 *
 * 安全约束：解除熔断必须由安全负责人审批通过，调用方须传入审批 checkpoint ID。
 * 缺少审批 ID 时拒绝解除（Fail Closed）。
 *
 * 上线前动作 1：若有 backend，同步写 DB（条件 UPDATE 保证多实例原子性）。
 * 上线前动作 2：调用方应先通过 verifyApprovalCheckpoint 验证审批已通过。
 *
 * @param approvalCheckpointId  审批 checkpoint ID（由 approval.ts 创建并 approved）
 * @param actor                 操作者
 */
export async function resetCircuitBreaker(
  approvalCheckpointId: string,
  actor: string,
): Promise<{ ok: boolean; reason?: string }> {
  if (!state.tripped) {
    return { ok: true, reason: "未处于熔断状态" };
  }
  if (!approvalCheckpointId || approvalCheckpointId.trim() === "") {
    logger.warn("[ContextCircuitBreaker] 解除熔断被拒绝 — 缺少审批 checkpoint ID", {
      actor,
      currentReason: state.reason,
    });
    return {
      ok: false,
      reason: "RESET_REQUIRES_APPROVAL_CHECKPOINT",
    };
  }

  // 上线前动作 1：若有 backend，通过 DB 解除（条件 UPDATE）
  if (backend) {
    try {
      const result = await backend.reset(approvalCheckpointId, actor);
      if (!result.ok) {
        logger.warn("[ContextCircuitBreaker] DB 解除熔断失败", {
          actor,
          approvalCheckpointId,
          reason: result.reason,
        });
        return result;
      }
    } catch (err) {
      logger.error("[ContextCircuitBreaker] DB 解除写入失败", {
        error: err instanceof Error ? err.message : String(err),
      });
      return { ok: false, reason: "DB_WRITE_FAILED" };
    }
  }

  logger.info("[ContextCircuitBreaker] 熔断已解除", {
    approvalCheckpointId,
    actor,
    previousReason: state.reason,
    previousTrippedAt: state.trippedAt,
  });

  // 上线前动作 2：审计熔断恢复（完整审计链：tripped → approval.requested → approval.granted → restored）
  auditContextInjectionRestored({
    feature: "circuit-breaker.reset",
    previousReason: state.reason ?? "UNKNOWN",
    approvalCheckpointId,
    restoredBy: actor,
    restoredAt: new Date().toISOString(),
  });

  state = {
    tripped: false,
    resetApprovalCheckpointId: approvalCheckpointId,
    resetBy: actor,
  };
  lastSyncAt = Date.now();
  return { ok: true };
}

/**
 * 断言：若已熔断，抛出错误阻止后续上下文注入逻辑。
 * 供注入路径调用，确保 Fail Closed。
 */
export function assertContextInjectionAllowed(feature: string): void {
  if (state.tripped) {
    throw new ContextInjectionBlockedException(
      `上下文注入被熔断器阻止 (feature=${feature}, reason=${state.reason})`,
      state.reason ?? "UNKNOWN",
    );
  }
}

/**
 * 安全读取：若已熔断，返回空字符串；否则返回原始值。
 * 用于"熔断时静默返回空"的场景（如 prompt 拼接）。
 */
export function safeContextValue(value: string, feature: string): string {
  if (state.tripped) {
    logger.debug("[ContextCircuitBreaker] 上下文注入被熔断器静默拦截", {
      feature,
      reason: state.reason,
      valueLength: value.length,
    });
    return "";
  }
  return value;
}

/**
 * 熔断时抛出的错误类型。
 */
export class ContextInjectionBlockedException extends Error {
  public readonly reason: string;
  constructor(message: string, reason: string) {
    super(message);
    this.name = "ContextInjectionBlockedException";
    this.reason = reason;
  }
}
