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
 * 三域归属：Hermes Control Kernel（策略与治理层）
 */
import { logger } from "@/lib/logger";
// p0-2-7：9 类审计事件落地
import { auditContextInjectionBlocked } from "./audit-recorder";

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
}

let state: CircuitBreakerState = {
  tripped: false,
};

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
 * 查询当前熔断状态。
 * 熔断生效时，所有上下文注入路径必须返回空值并跳过注入。
 */
export function isContextInjectionBlocked(): boolean {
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
  state = {
    tripped: true,
    reason,
    trippedAt: new Date().toISOString(),
    trippedBy: actor,
    incidentId,
  };
  logger.error("[ContextCircuitBreaker] 已触发熔断 — 所有上下文注入路径关闭", {
    reason,
    trippedAt: state.trippedAt,
    trippedBy: actor,
    incidentId,
  });

  // p0-2-7 审计：context.injection.blocked
  auditContextInjectionBlocked({
    feature: "circuit-breaker.trip",
    reason,
    trippedAt: state.trippedAt ?? new Date().toISOString(),
    previousTrippedAt,
  });
}

/**
 * 解除熔断。
 *
 * 安全约束：解除熔断必须由安全负责人审批通过，调用方须传入审批 checkpoint ID。
 * 缺少审批 ID 时拒绝解除（Fail Closed）。
 *
 * @param approvalCheckpointId  审批 checkpoint ID（由 approval.ts 创建并 approved）
 * @param actor                 操作者
 */
export function resetCircuitBreaker(
  approvalCheckpointId: string,
  actor: string,
): { ok: boolean; reason?: string } {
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
  logger.info("[ContextCircuitBreaker] 熔断已解除", {
    approvalCheckpointId,
    actor,
    previousReason: state.reason,
    previousTrippedAt: state.trippedAt,
  });
  state = { tripped: false };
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
