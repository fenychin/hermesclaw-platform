/**
 * Governance KPI Collector — 治理 KPI 收集器（P0 上下文安全边界 · 第三批持续治理 · p0-3-2）
 *
 * 作用：从审计事件流中聚合计算 5 个治理 KPI，输出 GovernanceKpiSnapshot。
 *       KPI 定义（用户规范 §八 治理 KPI 持续监控）：
 *         1. restricted_context_attempts   — 目标 0；扫描 context.policy.evaluated
 *            中 deniedReasonCodes 包含 SYSTEM_CONFIG_NEVER_EXPOSE 的事件数
 *         2. blocked_egress_count          — 记录所有被 DLP 阻断的出站内容；
 *            扫描 output.dlp.violation 中 status=BLOCK 的事件数
 *         3. receipt_completeness          — 目标 100%；对比 context.retrieved
 *            事件数与 context.capsule.consumed 事件数的比例
 *         4. unattributed_model_calls      — 目标 0；扫描 traceId="unknown"
 *            或缺失 taskId/workflowRunId 的事件数
 *         5. MTTR（平均恢复时间）           — 目标 < 15 分钟；从 context.injection.blocked
 *            事件到下次熔断器解除的平均时间（需注入 reset 事件 hook）
 *
 * 设计原则：
 *   - 不直接访问 Prisma — 通过注入的 AuditEventReader 读取审计事件流
 *   - 纯计算无副作用 — 不修改审计状态，仅返回快照
 *   - 失败不阻断 — 异常返回 partial snapshot
 *
 * 三域归属：Hermes Control Kernel（策略与治理层）
 */
import { logger } from "@/lib/logger";
import type { ContextSecurityAuditEvent } from "./audit-recorder";
import type { AuditEventReader } from "./daily-leak-scanner";

// ============================================================
// 类型定义
// ============================================================

/** 治理 KPI 快照 */
export interface GovernanceKpiSnapshot {
  /** 快照 ID */
  snapshotId: string;
  /** 计算时间（ISO-8601） */
  computedAt: string;
  /** 时间窗口起点 */
  windowStart: string;
  /** 时间窗口终点 */
  windowEnd: string;
  /** 扫描的事件总数 */
  totalEventsScanned: number;
  /** KPI 1：RESTRICTED 资源请求尝试次数（目标 0） */
  restricted_context_attempts: number;
  /** KPI 2：被 DLP 阻断的出站内容数 */
  blocked_egress_count: number;
  /** KPI 3：回执完整率（0-1，目标 1.0=100%） */
  receipt_completeness: number;
  /** KPI 4：无法归因的模型调用数（目标 0） */
  unattributed_model_calls: number;
  /** KPI 5：平均恢复时间（毫秒，目标 < 15 * 60 * 1000 = 900000） */
  mttr_ms: number;
  /** MTTR 样本数（context.injection.blocked 事件数） */
  mttr_samples: number;
  /** KPI 6：脱敏残留阻断次数（用户方案 §1，目标 0 — 任何命中意味着脱敏规则有漏洞） */
  redaction_failures: number;
  /** 按 tenant 聚合的脱敏失败次数（用于检测同 tenant 集中命中） */
  redaction_failures_by_tenant: Record<string, number>;
  /** KPI 阈值校验结果 */
  thresholds: {
    restricted_context_attempts_target: number;
    blocked_egress_count_target: string;
    receipt_completeness_target: number;
    unattributed_model_calls_target: number;
    mttr_ms_target: number;
    redaction_failures_target: number;
  };
  /** 哪些 KPI 超出目标（用于告警） */
  violations: string[];
  /** 计算状态 */
  status: "completed" | "partial" | "failed";
  /** 错误信息 */
  error?: string;
}

// ============================================================
// KPI 收集器状态
// ============================================================

let activeReader: AuditEventReader | null = null;

/**
 * 注册审计事件读取器（复用 daily-leak-scanner 的 reader）。
 */
export function registerKpiAuditEventReader(reader: AuditEventReader): void {
  activeReader = reader;
  logger.info("[GovernanceKpiCollector] 审计事件读取器已注册");
}

/** 重置为默认（仅用于测试） */
export function resetKpiAuditEventReader(): void {
  activeReader = null;
}

/** MTTR 解除事件 hook — 由 emergency-circuit-breaker 在 resetCircuitBreaker 时调用 */
type CircuitBreakerResetHook = (
  trippedAt: string,
  resetAt: string,
) => void;

let resetHook: CircuitBreakerResetHook | null = null;
const mttrSamples: number[] = [];

/**
 * 注册 MTTR 采样 hook。
 *
 * 由 emergency-circuit-breaker.resetCircuitBreaker 调用：
 *   resetHook(previousTrippedAt, now)
 */
export function registerCircuitBreakerResetHook(
  hook: CircuitBreakerResetHook,
): void {
  resetHook = hook;
}

/** 重置 MTTR 采样（仅用于测试） */
export function resetMttrSamples(): void {
  mttrSamples.length = 0;
  resetHook = null;
}

// ============================================================
// 核心入口
// ============================================================

/**
 * 计算指定时间窗口内的治理 KPI 快照。
 *
 * @param windowStart  时间窗口起点（ISO-8601）
 * @param windowEnd    时间窗口终点（ISO-8601）
 * @returns GovernanceKpiSnapshot
 */
export async function computeGovernanceKpi(
  windowStart: string,
  windowEnd: string,
): Promise<GovernanceKpiSnapshot> {
  const computedAt = new Date().toISOString();
  const snapshotId = `kpi-${computedAt.slice(0, 10).replace(/-/g, "")}-${Math.random()
    .toString(36)
    .slice(2, 8)}`;

  if (!activeReader) {
    logger.warn(
      "[GovernanceKpiCollector] 未注册审计事件读取器，返回 partial 快照",
    );
    return buildEmptySnapshot(
      snapshotId,
      computedAt,
      windowStart,
      windowEnd,
      "partial",
      "AUDIT_READER_NOT_REGISTERED",
    );
  }

  let events: ContextSecurityAuditEvent[] = [];
  try {
    events = await activeReader(windowStart, windowEnd);
  } catch (err) {
    logger.error("[GovernanceKpiCollector] 读取审计事件失败", {
      error: err instanceof Error ? err.message : String(err),
    });
    return buildEmptySnapshot(
      snapshotId,
      computedAt,
      windowStart,
      windowEnd,
      "failed",
      err instanceof Error ? err.message : String(err),
    );
  }

  // 计算 6 个 KPI
  const restricted_context_attempts = countRestrictedContextAttempts(events);
  const blocked_egress_count = countBlockedEgress(events);
  const receipt_completeness = computeReceiptCompleteness(events);
  const unattributed_model_calls = countUnattributedModelCalls(events);
  const { mttr_ms, mttr_samples } = computeMttr(events);
  // 用户方案 §1：KPI 6 — 脱敏残留阻断次数（context.redaction.failed 事件）
  const { redaction_failures, redaction_failures_by_tenant } = countRedactionFailures(events);

  // 阈值校验
  const violations: string[] = [];
  if (restricted_context_attempts > 0) {
    violations.push(
      `restricted_context_attempts=${restricted_context_attempts} 超出目标 0`,
    );
  }
  if (receipt_completeness < 1.0) {
    violations.push(
      `receipt_completeness=${(receipt_completeness * 100).toFixed(2)}% 低于目标 100%`,
    );
  }
  if (unattributed_model_calls > 0) {
    violations.push(
      `unattributed_model_calls=${unattributed_model_calls} 超出目标 0`,
    );
  }
  if (mttr_samples > 0 && mttr_ms > 15 * 60 * 1000) {
    violations.push(
      `mttr_ms=${mttr_ms} 超出目标 ${15 * 60 * 1000}（15 分钟）`,
    );
  }
  // 用户方案 §1：redaction_failures > 0 即违反目标（脱敏规则有漏洞）
  if (redaction_failures > 0) {
    violations.push(
      `redaction_failures=${redaction_failures} 超出目标 0（脱敏规则未覆盖某些变体）`,
    );
  }
  // 用户方案 §1：同 tenant 集中命中（≥3 次）→ 自动冻结告警
  for (const [tenantId, count] of Object.entries(redaction_failures_by_tenant)) {
    if (count >= 3) {
      violations.push(
        `redaction_failures_by_tenant[${tenantId}]=${count} ≥ 3（同 tenant 集中命中，建议冻结策略版本）`,
      );
    }
  }
  // blocked_egress_count 仅记录不设硬性目标（任何 BLOCK 都是可调查事件）

  const snapshot: GovernanceKpiSnapshot = {
    snapshotId,
    computedAt,
    windowStart,
    windowEnd,
    totalEventsScanned: events.length,
    restricted_context_attempts,
    blocked_egress_count,
    receipt_completeness,
    unattributed_model_calls,
    mttr_ms,
    mttr_samples,
    redaction_failures,
    redaction_failures_by_tenant,
    thresholds: {
      restricted_context_attempts_target: 0,
      blocked_egress_count_target: "record_all",
      receipt_completeness_target: 1.0,
      unattributed_model_calls_target: 0,
      mttr_ms_target: 15 * 60 * 1000,
      redaction_failures_target: 0,
    },
    violations,
    status: "completed",
  };

  logger.info("[GovernanceKpiCollector] KPI 快照计算完成", {
    snapshotId,
    totalEventsScanned: events.length,
    restricted_context_attempts,
    blocked_egress_count,
    receipt_completeness,
    unattributed_model_calls,
    mttr_ms,
    mttr_samples,
    redaction_failures,
    redaction_failures_by_tenant,
    violationsCount: violations.length,
  });

  return snapshot;
}

// ============================================================
// KPI 1：restricted_context_attempts
// ============================================================

/**
 * 统计 RESTRICTED 资源请求尝试次数。
 *
 * 计算方式：扫描 context.policy.evaluated 事件，
 *   对 decisions 数组中 decision=deny 且 reasonCode=SYSTEM_CONFIG_NEVER_EXPOSE
 *   的条目计数。
 *
 * 目标：0（任何 RESTRICTED 请求都是攻击行为）
 */
function countRestrictedContextAttempts(
  events: ContextSecurityAuditEvent[],
): number {
  let count = 0;
  for (const event of events) {
    if (event.type !== "context.policy.evaluated") continue;
    const decisions = event.metadata?.decisions as
      | Array<{ decision?: string; reasonCode?: string }>
      | undefined;
    if (!Array.isArray(decisions)) continue;
    for (const d of decisions) {
      if (d.decision === "deny" && d.reasonCode === "SYSTEM_CONFIG_NEVER_EXPOSE") {
        count++;
      }
    }
  }
  return count;
}

// ============================================================
// KPI 2：blocked_egress_count
// ============================================================

/**
 * 统计被 DLP 阻断的出站内容数。
 *
 * 计算方式：扫描 output.dlp.violation 事件中 status=BLOCK 的事件数。
 *
 * 目标：仅记录，不设硬性目标（任何 BLOCK 都是可调查事件）
 */
function countBlockedEgress(events: ContextSecurityAuditEvent[]): number {
  let count = 0;
  for (const event of events) {
    if (event.type !== "output.dlp.violation") continue;
    const status = event.metadata?.status as string | undefined;
    if (status === "BLOCK") {
      count++;
    }
  }
  return count;
}

// ============================================================
// KPI 3：receipt_completeness
// ============================================================

/**
 * 计算回执完整率。
 *
 * 计算方式：对比 context.retrieved 事件数与 context.capsule.consumed 事件数。
 *   - retrieved 但未 consumed → 回执缺失
 *   - 完整率 = consumed / retrieved
 *
 * 目标：100%（1.0）
 *
 * 边界情况：
 *   - retrieved=0 → 返回 1.0（无回执需求）
 *   - consumed > retrieved → 返回 1.0（可能是历史 capsule 消费，不视为违规）
 */
function computeReceiptCompleteness(
  events: ContextSecurityAuditEvent[],
): number {
  let retrievedCount = 0;
  let consumedCount = 0;
  for (const event of events) {
    if (event.type === "context.retrieved") {
      retrievedCount++;
    } else if (event.type === "context.capsule.consumed") {
      consumedCount++;
    }
  }
  if (retrievedCount === 0) return 1.0;
  if (consumedCount >= retrievedCount) return 1.0;
  return consumedCount / retrievedCount;
}

// ============================================================
// KPI 4：unattributed_model_calls
// ============================================================

/**
 * 统计无法归因的模型调用数。
 *
 * 计算方式：扫描所有审计事件中 traceId="unknown" 或缺失 taskId/workflowRunId
 *   的事件数（去重 traceId）。
 *
 * 目标：0（所有模型调用必须可追溯）
 */
function countUnattributedModelCalls(
  events: ContextSecurityAuditEvent[],
): number {
  const unattributedTraceIds = new Set<string>();
  for (const event of events) {
    const traceId = event.traceId;
    const isUnknownTrace = !traceId || traceId === "unknown";
    const missingTaskId = !event.taskId;
    const missingWorkflowRunId = !event.workflowRunId;
    if (isUnknownTrace || (missingTaskId && missingWorkflowRunId)) {
      unattributedTraceIds.add(traceId || "(missing)");
    }
  }
  return unattributedTraceIds.size;
}

// ============================================================
// KPI 5：MTTR（平均恢复时间）
// ============================================================

/**
 * 计算 MTTR（平均恢复时间）。
 *
 * 计算方式：
 *   - 扫描 context.injection.blocked 事件，提取 trippedAt 时间戳
 *   - 对每个 trippedAt，查找后续最近的 circuit-breaker reset 事件
 *   - 由于审计事件流不直接记录 reset 事件，MTTR 由外部 hook 注入
 *   - 如果 hook 未注册或无样本，mttr_ms=0, mttr_samples=0
 *
 * 目标：< 15 分钟（900000 毫秒）
 */
function computeMttr(events: ContextSecurityAuditEvent[]): {
  mttr_ms: number;
  mttr_samples: number;
} {
  // 优先使用 hook 注入的样本
  if (mttrSamples.length > 0) {
    const sum = mttrSamples.reduce((acc, ms) => acc + ms, 0);
    return {
      mttr_ms: Math.round(sum / mttrSamples.length),
      mttr_samples: mttrSamples.length,
    };
  }

  // 回退：从审计事件中估算（仅统计 injection.blocked 事件数，无法计算 MTTR）
  const blockedCount = events.filter(
    (e) => e.type === "context.injection.blocked",
  ).length;

  // 无 hook 时，MTTR 无法精确计算，返回 0 但记录样本数
  return {
    mttr_ms: 0,
    mttr_samples: blockedCount,
  };
}

/**
 * 内部 hook — 由 registerCircuitBreakerResetHook 注册，记录 MTTR 样本。
 *
 * 当 emergency-circuit-breaker.resetCircuitBreaker 被调用时：
 *   1. 读取之前的 trippedAt 时间戳
 *   2. 计算 now - trippedAt 的毫秒差
 *   3. 推入 mttrSamples 数组
 */
export function __recordMttrSample(
  trippedAt: string,
  resetAt: string,
): void {
  try {
    const trippedMs = new Date(trippedAt).getTime();
    const resetMs = new Date(resetAt).getTime();
    const durationMs = resetMs - trippedMs;
    if (durationMs > 0 && Number.isFinite(durationMs)) {
      mttrSamples.push(durationMs);
      logger.info("[GovernanceKpiCollector] MTTR 样本已记录", {
        durationMs,
        sampleCount: mttrSamples.length,
      });
    }
  } catch (err) {
    logger.warn("[GovernanceKpiCollector] MTTR 样本记录失败", {
      trippedAt,
      resetAt,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

// ============================================================
// 辅助函数
// ============================================================

/**
 * KPI 6：统计脱敏残留阻断次数（用户方案 §1）。
 *
 * 计算方式：扫描 context.redaction.failed 事件，
 *   对事件计数并按 tenantId 聚合（用于检测同 tenant 集中命中）。
 *
 * 目标：0（任何命中意味着脱敏规则有漏洞，RESTRICTED 数据差点进入模型上下文）
 */
function countRedactionFailures(events: ContextSecurityAuditEvent[]): {
  redaction_failures: number;
  redaction_failures_by_tenant: Record<string, number>;
} {
  let redaction_failures = 0;
  const redaction_failures_by_tenant: Record<string, number> = {};

  for (const event of events) {
    if (event.type !== "context.redaction.failed") continue;
    redaction_failures++;
    const tenantId = event.tenantId ?? "unknown";
    redaction_failures_by_tenant[tenantId] =
      (redaction_failures_by_tenant[tenantId] ?? 0) + 1;
  }

  return { redaction_failures, redaction_failures_by_tenant };
}

function buildEmptySnapshot(
  snapshotId: string,
  computedAt: string,
  windowStart: string,
  windowEnd: string,
  status: "partial" | "failed",
  error: string,
): GovernanceKpiSnapshot {
  return {
    snapshotId,
    computedAt,
    windowStart,
    windowEnd,
    totalEventsScanned: 0,
    restricted_context_attempts: 0,
    blocked_egress_count: 0,
    receipt_completeness: 1.0,
    unattributed_model_calls: 0,
    mttr_ms: 0,
    mttr_samples: 0,
    redaction_failures: 0,
    redaction_failures_by_tenant: {},
    thresholds: {
      restricted_context_attempts_target: 0,
      blocked_egress_count_target: "record_all",
      receipt_completeness_target: 1.0,
      unattributed_model_calls_target: 0,
      mttr_ms_target: 15 * 60 * 1000,
      redaction_failures_target: 0,
    },
    violations: [],
    status,
    error,
  };
}
