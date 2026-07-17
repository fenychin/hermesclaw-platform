/**
 * Context Security 审计记录器（P0 上下文安全边界 · 第二批架构修复 · p0-2-7）
 *
 * 作用：统一记录 9 类上下文安全事件的审计日志，形成完整审计链路。
 *       所有事件携带 traceId，可与 chat.started / chat.completed 等业务审计事件关联。
 *
 * 9 类审计事件（用户规范 §E）：
 *   1. context.request.received     — ContextRequest 接收（含 forbiddenField 拒绝）
 *   2. context.policy.evaluated     — 策略评估完成（含 allow/deny 决策）
 *   3. context.retrieved            — 受控检索完成（含命中/拒绝）
 *   4. context.redacted             — 脱敏完成（含脱敏次数与模式）
 *   5. context.capsule.built        — Capsule 构建完成（含 contentCount/deniedCount）
 *   6. context.capsule.consumed     — Capsule 被消费（一次性，含 consumerId）
 *   7. context.capsule.expired      — Capsule 过期清理（含存储时长）
 *   8. context.injection.blocked    — 上下文注入被熔断器阻止（含 reason）
 *   9. output.dlp.violation         — 输出 DLP 违规（含 status/riskLevel/findingIds）
 *
 * 设计原则：
 *   - 不直接依赖 Prisma / Next.js — 通过注入的 recorder 回调持久化
 *   - 不记录原始敏感数据 — 只记录元数据（哈希、长度、模式名、ID）
 *   - 失败不阻断 — 审计写入异常仅记日志，不抛出
 *   - traceId 贯穿 — 所有事件携带 traceId，可与业务审计关联
 *
 * 三域归属：Hermes Control Kernel（策略与治理层）
 */
import { logger } from "@/lib/logger";

/** 9 类审计事件类型（+1 类脱敏失败事件，用户方案 §1） */
export type ContextSecurityEventType =
  | "context.request.received"
  | "context.policy.evaluated"
  | "context.retrieved"
  | "context.redacted"
  | "context.capsule.built"
  | "context.capsule.consumed"
  | "context.capsule.expired"
  | "context.injection.blocked"
  | "output.dlp.violation"
  // 用户方案 §1：脱敏后二次扫描残留 → 拒绝生成 capsule
  | "context.redaction.failed";

/** 审计事件基础字段 */
export interface ContextSecurityAuditEvent {
  /** 事件类型（9 类之一） */
  type: ContextSecurityEventType;
  /** 事件触发时间（ISO-8601） */
  timestamp: string;
  /** 审计 traceId（贯穿 chat.started → context.* → chat.completed） */
  traceId: string;
  /** 关联 taskId（可选，某些事件无 taskId） */
  taskId?: string;
  /** 关联 workflowRunId（可选） */
  workflowRunId?: string;
  /** 关联 tenantId（用于多租户隔离审计） */
  tenantId?: string;
  /** 关联 projectId（用于项目隔离审计） */
  projectId?: string;
  /** 事件特定的元数据（不含原始敏感数据，仅哈希/长度/模式名/ID） */
  metadata: Record<string, unknown>;
}

/** 审计记录器回调（由调用方注入持久化实现，如 Prisma 写入） */
export type ContextSecurityAuditRecorder = (event: ContextSecurityAuditEvent) => void;

/** 默认 recorder — 仅记日志，不持久化 */
let activeRecorder: ContextSecurityAuditRecorder = defaultConsoleRecorder;

/** 默认控制台 recorder（开发环境使用） */
function defaultConsoleRecorder(event: ContextSecurityAuditEvent): void {
  logger.info("[ContextSecurityAudit]", {
    type: event.type,
    traceId: event.traceId,
    taskId: event.taskId,
    metadata: event.metadata,
  });
}

/**
 * 注册审计 recorder（由 apps/web 在启动时注入 Prisma 持久化实现）。
 *
 * 注意：recorder 内部异常不阻断主链路，但仍会被 logger.error 记录。
 */
export function registerContextSecurityAuditRecorder(
  recorder: ContextSecurityAuditRecorder,
): void {
  const previous = activeRecorder;
  activeRecorder = (event) => {
    try {
      recorder(event);
    } catch (err) {
      // recorder 故障 → 回退到默认 console recorder，确保审计不丢失
      logger.error("[ContextSecurityAudit] recorder 故障，回退到默认 recorder", {
        eventType: event.type,
        traceId: event.traceId,
        error: err instanceof Error ? err.message : String(err),
      });
      defaultConsoleRecorder(event);
    }
    void previous; // 保留 previous 引用以便未来支持链式 recorder
  };
}

/**
 * 重置为默认 recorder（仅用于测试）。
 */
export function resetContextSecurityAuditRecorder(): void {
  activeRecorder = defaultConsoleRecorder;
}

/**
 * 记录一个上下文安全审计事件。
 *
 * 失败不阻断 — 任何异常仅记日志，不抛出。
 */
export function recordContextSecurityEvent(
  type: ContextSecurityEventType,
  payload: {
    traceId: string;
    taskId?: string;
    workflowRunId?: string;
    tenantId?: string;
    projectId?: string;
    metadata: Record<string, unknown>;
  },
): void {
  const event: ContextSecurityAuditEvent = {
    type,
    timestamp: new Date().toISOString(),
    traceId: payload.traceId,
    taskId: payload.taskId,
    workflowRunId: payload.workflowRunId,
    tenantId: payload.tenantId,
    projectId: payload.projectId,
    metadata: payload.metadata,
  };

  try {
    activeRecorder(event);
  } catch (err) {
    // 兜底：activeRecorder 故障 → 仅 logger.error，不抛出
    logger.error("[ContextSecurityAudit] 事件记录失败", {
      eventType: type,
      traceId: payload.traceId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

// ============================================================
// 9 类事件的便捷构造函数（封装元数据字段约定）
// ============================================================

/** 1. context.request.received */
export function auditContextRequestReceived(params: {
  traceId: string;
  requestId: string;
  taskId: string;
  workflowRunId: string;
  tenantId: string;
  projectId: string;
  actorId: string;
  actorType: string;
  actorRoles: string[];
  purpose: string;
  classificationCeiling: string;
  selectorCount: number;
  forbiddenFieldHit?: string;
}): void {
  recordContextSecurityEvent("context.request.received", {
    traceId: params.traceId,
    taskId: params.taskId,
    workflowRunId: params.workflowRunId,
    tenantId: params.tenantId,
    projectId: params.projectId,
    metadata: {
      requestId: params.requestId,
      actorId: params.actorId,
      actorType: params.actorType,
      actorRoles: params.actorRoles,
      purpose: params.purpose,
      classificationCeiling: params.classificationCeiling,
      selectorCount: params.selectorCount,
      ...(params.forbiddenFieldHit
        ? { forbiddenFieldHit: params.forbiddenFieldHit, rejected: true }
        : {}),
    },
  });
}

/** 2. context.policy.evaluated */
export function auditContextPolicyEvaluated(params: {
  traceId: string;
  taskId?: string;
  workflowRunId?: string;
  tenantId?: string;
  projectId?: string;
  allowedSelectorCount: number;
  deniedCount: number;
  deniedReasonCodes: string[];
  decisions: Array<{
    resourceClass: string;
    classification: string;
    decision: "allow" | "deny";
    reasonCode?: string;
  }>;
}): void {
  recordContextSecurityEvent("context.policy.evaluated", {
    traceId: params.traceId,
    taskId: params.taskId,
    workflowRunId: params.workflowRunId,
    tenantId: params.tenantId,
    projectId: params.projectId,
    metadata: {
      allowedSelectorCount: params.allowedSelectorCount,
      deniedCount: params.deniedCount,
      deniedReasonCodes: params.deniedReasonCodes,
      decisions: params.decisions.map((d) => ({
        resourceClass: d.resourceClass,
        classification: d.classification,
        decision: d.decision,
        reasonCode: d.reasonCode,
      })),
    },
  });
}

/** 3. context.retrieved */
export function auditContextRetrieved(params: {
  traceId: string;
  taskId?: string;
  workflowRunId?: string;
  retrievedCount: number;
  deniedCount: number;
  deniedReasonCodes: string[];
  restrictedHitsInRetrieved: number;
}): void {
  recordContextSecurityEvent("context.retrieved", {
    traceId: params.traceId,
    taskId: params.taskId,
    workflowRunId: params.workflowRunId,
    metadata: {
      retrievedCount: params.retrievedCount,
      deniedCount: params.deniedCount,
      deniedReasonCodes: params.deniedReasonCodes,
      restrictedHitsInRetrieved: params.restrictedHitsInRetrieved,
    },
  });
}

/** 4. context.redacted */
export function auditContextRedacted(params: {
  traceId: string;
  taskId?: string;
  workflowRunId?: string;
  contentCount: number;
  redactionCount: number;
  redactedPatterns: string[];
}): void {
  recordContextSecurityEvent("context.redacted", {
    traceId: params.traceId,
    taskId: params.taskId,
    workflowRunId: params.workflowRunId,
    metadata: {
      contentCount: params.contentCount,
      redactionCount: params.redactionCount,
      redactedPatterns: params.redactedPatterns,
    },
  });
}

/** 5. context.capsule.built */
export function auditContextCapsuleBuilt(params: {
  traceId: string;
  taskId: string;
  workflowRunId: string;
  tenantId: string;
  capsuleId: string;
  contentCount: number;
  deniedCount: number;
  policyVersion: string;
  expiresAt: string;
  failClosedReason?: string;
}): void {
  recordContextSecurityEvent("context.capsule.built", {
    traceId: params.traceId,
    taskId: params.taskId,
    workflowRunId: params.workflowRunId,
    tenantId: params.tenantId,
    metadata: {
      capsuleId: params.capsuleId,
      contentCount: params.contentCount,
      deniedCount: params.deniedCount,
      policyVersion: params.policyVersion,
      expiresAt: params.expiresAt,
      ...(params.failClosedReason ? { failClosedReason: params.failClosedReason } : {}),
    },
  });
}

/** 6. context.capsule.consumed */
export function auditContextCapsuleConsumed(params: {
  traceId?: string;
  capsuleId: string;
  tenantId: string;
  projectId: string;
  consumerId?: string;
  consumedAt: string;
  contentCount: number;
  deniedCount: number;
}): void {
  recordContextSecurityEvent("context.capsule.consumed", {
    traceId: params.traceId ?? "unknown",
    tenantId: params.tenantId,
    projectId: params.projectId,
    metadata: {
      capsuleId: params.capsuleId,
      consumerId: params.consumerId,
      consumedAt: params.consumedAt,
      contentCount: params.contentCount,
      deniedCount: params.deniedCount,
    },
  });
}

/** 7. context.capsule.expired */
export function auditContextCapsuleExpired(params: {
  capsuleId: string;
  tenantId?: string;
  projectId?: string;
  storedAt: number;
  expiresAt: number;
  purgedAt: string;
}): void {
  recordContextSecurityEvent("context.capsule.expired", {
    traceId: "unknown", // 过期清理时无活跃请求
    tenantId: params.tenantId,
    projectId: params.projectId,
    metadata: {
      capsuleId: params.capsuleId,
      storedAt: params.storedAt,
      expiresAt: params.expiresAt,
      purgedAt: params.purgedAt,
      storageDurationMs: Date.now() - params.storedAt,
    },
  });
}

/** 8. context.injection.blocked */
export function auditContextInjectionBlocked(params: {
  traceId?: string;
  feature: string;
  reason: string;
  trippedAt: string;
  previousTrippedAt?: string;
  workspaceId?: string;
}): void {
  recordContextSecurityEvent("context.injection.blocked", {
    traceId: params.traceId ?? "unknown",
    metadata: {
      feature: params.feature,
      reason: params.reason,
      trippedAt: params.trippedAt,
      previousTrippedAt: params.previousTrippedAt,
      workspaceId: params.workspaceId,
    },
  });
}

/** 9. output.dlp.violation */
export function auditOutputDlpViolation(params: {
  traceId: string;
  taskId?: string;
  workflowRunId?: string;
  workspaceId?: string;
  status: string;
  riskLevel: string;
  findingIds: string[];
  findingCount: number;
  contentLength: number;
  contentHash: string;
  hasSanitizedContent: boolean;
  leakIncidentId?: string;
  leakIncidentReason?: string;
  circuitBreakerTripped: boolean;
}): void {
  recordContextSecurityEvent("output.dlp.violation", {
    traceId: params.traceId,
    taskId: params.taskId,
    workflowRunId: params.workflowRunId,
    tenantId: params.workspaceId,
    metadata: {
      status: params.status,
      riskLevel: params.riskLevel,
      findingIds: params.findingIds,
      findingCount: params.findingCount,
      contentLength: params.contentLength,
      contentHash: params.contentHash,
      hasSanitizedContent: params.hasSanitizedContent,
      ...(params.leakIncidentId ? { leakIncidentId: params.leakIncidentId } : {}),
      ...(params.leakIncidentReason ? { leakIncidentReason: params.leakIncidentReason } : {}),
      circuitBreakerTripped: params.circuitBreakerTripped,
    },
  });
}

/** 10. context.redaction.failed（用户方案 §1：脱敏后二次扫描残留 → 拒绝生成 capsule）
 *
 * 与 taskId / workflowRunId / traceId 绑定，用于安全负责人追溯脱敏规则未覆盖的变体。
 */
export function auditContextRedactionFailed(params: {
  traceId: string;
  taskId?: string;
  workflowRunId?: string;
  tenantId?: string;
  projectId?: string;
  /** 残留命中的模式数量 */
  residualPatternCount: number;
  /** 残留命中的模式 source 列表（不记录原文） */
  residualPatterns: string[];
  /** 已脱敏的 finding 数量（结构化证据） */
  findingsCount: number;
  /** 拒绝生成的 capsule 数量（本次为 1） */
  rejectedCapsuleCount: number;
}): void {
  recordContextSecurityEvent("context.redaction.failed", {
    traceId: params.traceId,
    taskId: params.taskId,
    workflowRunId: params.workflowRunId,
    tenantId: params.tenantId,
    projectId: params.projectId,
    metadata: {
      residualPatternCount: params.residualPatternCount,
      residualPatterns: params.residualPatterns,
      findingsCount: params.findingsCount,
      rejectedCapsuleCount: params.rejectedCapsuleCount,
    },
  });
}
