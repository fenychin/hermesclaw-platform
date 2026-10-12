/**
 * Context Security 审计记录器（P0 上下文安全边界 · 第二批架构修复 · p0-2-7）
 *
 * 作用：统一记录 11 类上下文安全事件的审计日志，形成完整审计链路。
 *       所有事件携带 traceId，可与 chat.started / chat.completed 等业务审计事件关联。
 *
 * 11 类审计事件（用户规范 §E + 用户方案 §1 + 第三波 D1 扩展）：
 *   1. context.request.received          — ContextRequest 接收（含 forbiddenField 拒绝）
 *   2. context.policy.evaluated          — 策略评估完成（含 allow/deny 决策）
 *   3. context.retrieved                 — 受控检索完成（含命中/拒绝）
 *   4. context.redacted                  — 脱敏完成（含脱敏次数与模式）
 *   5. context.capsule.built             — Capsule 构建完成（含 contentCount/deniedCount）
 *   6. context.capsule.consumed          — Capsule 被消费（一次性，含 consumerId）
 *   7. context.capsule.expired           — Capsule 过期清理（含存储时长）
 *   8. context.injection.blocked         — 上下文注入被熔断器阻止（含 reason）
 *   9. output.dlp.violation              — 输出 DLP 违规（含 status/riskLevel/findingIds）
 *  10. context.redaction.failed          — 脱敏后二次扫描残留 → 拒绝生成 capsule（用户方案 §1）
 *  11. context.capsule.consume_rejected  — Capsule consume 被拒绝（5 类失败路径，第三波 D1 扩展）
 *
 * 设计原则：
 *   - 不直接依赖 Prisma / Next.js — 通过注入的 recorder 回调持久化
 *   - 不记录原始敏感数据 — 只记录元数据（哈希、长度、模式名、ID）
 *   - 失败不阻断主链路 — 但关键安全事件（context.redaction.failed）失败时进入本地不可变缓冲
 *   - traceId 贯穿 — 所有事件携带 traceId，可与业务审计关联
 *   - HMAC 关联证据 — 每条事件携带 hmac 字段，用于防篡改与链路完整性校验
 *
 * 三域归属：Hermes Control Kernel（策略与治理层）
 */
import { createHmac, createHash } from "node:crypto";
import { logger } from "@/lib/logger";

/** 9 类审计事件类型（+1 类脱敏失败事件 +1 类熔断恢复事件 +1 类 capsule 消费拒绝事件） */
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
  | "context.redaction.failed"
  // 上线前动作 2：熔断器审批恢复
  | "context.injection.restored"
  // 第三波 D1（2026-07-20）：CapsuleStore.consume 失败路径审计
  | "context.capsule.consume_rejected";

/** 审计事件基础字段 */
export interface ContextSecurityAuditEvent {
  /** 事件类型（11 类之一） */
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
  /** HMAC 关联证据（防篡改，基于 eventHash + secret 计算） */
  hmac?: string;
  /** 事件内容哈希（用于 HMAC 计算的输入） */
  eventHash?: string;
}

/** 审计记录器回调（由调用方注入持久化实现，如 Prisma 写入） */
export type ContextSecurityAuditRecorder = (event: ContextSecurityAuditEvent) => void;

/** 默认 recorder — 仅记日志，不持久化 */
let activeRecorder: ContextSecurityAuditRecorder = defaultConsoleRecorder;

/**
 * HMAC 密钥（从环境变量读取，开发环境使用默认值）。
 *
 * C3 修复：生产环境若漏配 AUDIT_HMAC_SECRET，必须 fail-fast。
 * 原版本静默回退到 dev-only 字符串，攻击者只要读到代码即可伪造合法
 * `eventHash + hmac`，破坏审计链路完整性证据。
 *
 * - production: 缺失 → 抛错（模块加载即失败，CI 立即暴露）
 * - dev/test:   缺失 → 使用 dev-only 值并打 warning
 */
const RAW_AUDIT_HMAC_SECRET = process.env.AUDIT_HMAC_SECRET;
const DEV_FALLBACK_HMAC_SECRET = "hermesclaw-audit-hmac-dev-only";

function resolveAuditHmacSecret(): string {
  // 构建阶段跳过校验：Next.js "Collecting page data" 加载本模块时
  // 在顶层调用 resolveAuditHmacSecret()，构建阶段缺少 AUDIT_HMAC_SECRET
  // 会导致构建失败。返回 dev fallback 让模块安全加载。
  if (process.env.NEXT_PHASE === "phase-production-build") {
    return DEV_FALLBACK_HMAC_SECRET;
  }
  if (RAW_AUDIT_HMAC_SECRET && RAW_AUDIT_HMAC_SECRET.length > 0) {
    return RAW_AUDIT_HMAC_SECRET;
  }
  // 仅在非生产环境回退；生产环境必须显式配置
  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "AUDIT_HMAC_SECRET must be set in production. Refusing to fall back to dev-only secret (C3).",
    );
  }
  // dev/test：允许使用默认值以便本地开发，但打 warning 提醒
  console.warn(
    "[ContextSecurityAudit] AUDIT_HMAC_SECRET not set; using dev-only fallback. DO NOT use in production.",
  );
  return DEV_FALLBACK_HMAC_SECRET;
}

const AUDIT_HMAC_SECRET = resolveAuditHmacSecret();

/** 默认控制台 recorder（开发环境使用） */
function defaultConsoleRecorder(event: ContextSecurityAuditEvent): void {
  logger.info("[ContextSecurityAudit]", {
    type: event.type,
    traceId: event.traceId,
    taskId: event.taskId,
    metadata: event.metadata,
    hmac: event.hmac,
  });
}

/**
 * 注册审计 recorder（由 apps/web 在启动时注入 Prisma 持久化实现）。
 *
 * 用户方案 §1：recorder 故障时不再吞异常回退到 console —
 * 而是让 recordContextSecurityEvent 的 try-catch 捕获，返回 persisted=false，
 * 关键安全事件进入溢出缓冲，Context Broker 触发熔断器。
 */
export function registerContextSecurityAuditRecorder(
  recorder: ContextSecurityAuditRecorder,
): void {
  void activeRecorder; // 保留 previous 引用以便未来支持链式 recorder
  activeRecorder = recorder;
}

/**
 * 重置为默认 recorder（仅用于测试）。
 */
export function resetContextSecurityAuditRecorder(): void {
  activeRecorder = defaultConsoleRecorder;
  auditSpillBuffer.length = 0;
  consecutiveAuditFailures = 0;
}

// ============================================================
// 本地不可变缓冲（用户方案 §1：审计失败也拒绝）
// ============================================================

/**
 * 审计溢出缓冲 — 当 recorder 故障时，关键安全事件被暂存到内存缓冲。
 *
 * 缓冲区有上限（防止 OOM），溢出时触发熔断器。
 * 缓冲内容应被后台任务定期重试持久化（由治理层实现）。
 */
const AUDIT_SPILL_BUFFER_MAX = 100;
const auditSpillBuffer: ContextSecurityAuditEvent[] = [];

/** 获取审计溢出缓冲快照（用于治理层重试持久化） */
export function getAuditSpillBuffer(): readonly ContextSecurityAuditEvent[] {
  return [...auditSpillBuffer];
}

/** 清空审计溢出缓冲（仅用于测试或持久化恢复后） */
export function clearAuditSpillBuffer(): void {
  auditSpillBuffer.length = 0;
}

/** 将事件写入溢出缓冲（recorder 故障时的兜底） */
function writeToSpillBuffer(event: ContextSecurityAuditEvent): boolean {
  if (auditSpillBuffer.length >= AUDIT_SPILL_BUFFER_MAX) {
    logger.error("[ContextSecurityAudit] 溢出缓冲已满，事件可能丢失", {
      eventType: event.type,
      traceId: event.traceId,
      bufferSize: auditSpillBuffer.length,
    });
    return false;
  }
  auditSpillBuffer.push(event);
  return true;
}

// ============================================================
// C5 修复：连续审计失败计数器
// ============================================================

/**
 * C5 修复：连续审计失败计数器。
 *
 * 项目硬约束："审计失败也拒绝 — 若持久化失败，触发熔断器，后续所有上下文注入被阻断"。
 *
 * 原实现仅 `auditContextRedactionFailed` 返回 `{ persisted }`，
 * 其余 9 类审计事件均返回 `void`，调用方完全不知道审计是否成功持久化，
 * 导致 DB 长时间不可用时 broker 仍继续生成 capsule。
 *
 * 修复策略：
 * 1. 所有 `auditContextXxx` 函数返回 `{ persisted: boolean }`
 * 2. 在 `recordContextSecurityEvent` 内维护连续失败计数：
 *    - 成功持久化 → 计数清零
 *    - 失败 → 计数 +1
 * 3. 提供 `getConsecutiveAuditFailures()` 让治理层/熔断器层读取
 * 4. Context Broker 在审计点检查计数，达到阈值触发熔断
 */
const AUDIT_FAILURE_THRESHOLD = 3;
let consecutiveAuditFailures = 0;

/** 获取连续审计失败次数（达到阈值即应触发熔断） */
export function getConsecutiveAuditFailures(): number {
  return consecutiveAuditFailures;
}

/** 连续审计失败阈值（达到此值即应触发熔断） */
export const AUDIT_FAILURE_TRIP_THRESHOLD = AUDIT_FAILURE_THRESHOLD;

/** 重置连续审计失败计数器（仅用于测试或熔断解除后） */
export function resetConsecutiveAuditFailures(): void {
  consecutiveAuditFailures = 0;
}

// ============================================================
// HMAC 关联证据（防篡改链路完整性）
// ============================================================

/** 计算事件内容哈希（用于 HMAC 输入） */
function computeEventHash(event: Omit<ContextSecurityAuditEvent, "hmac" | "eventHash">): string {
  const payload = JSON.stringify({
    type: event.type,
    timestamp: event.timestamp,
    traceId: event.traceId,
    taskId: event.taskId,
    workflowRunId: event.workflowRunId,
    tenantId: event.tenantId,
    projectId: event.projectId,
    metadata: event.metadata,
  });
  // 使用简单哈希摘要（SHA-256 前 16 字符）
  return createHash("sha256").update(payload).digest("hex").slice(0, 16);
}

/** 计算 HMAC 签名（基于 eventHash + secret） */
function computeHmac(eventHash: string): string {
  return createHmac("sha256", AUDIT_HMAC_SECRET).update(eventHash).digest("hex").slice(0, 16);
}

/**
 * 记录一个上下文安全审计事件。
 *
 * 返回 { persisted: boolean } — 让调用方知道审计是否成功持久化。
 * 失败不阻断主链路（仍返回空 capsule），但关键安全事件失败时进入溢出缓冲。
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
): { persisted: boolean } {
  const eventHash = computeEventHash({
    type,
    timestamp: new Date().toISOString(),
    traceId: payload.traceId,
    taskId: payload.taskId,
    workflowRunId: payload.workflowRunId,
    tenantId: payload.tenantId,
    projectId: payload.projectId,
    metadata: payload.metadata,
  });

  const event: ContextSecurityAuditEvent = {
    type,
    timestamp: new Date().toISOString(),
    traceId: payload.traceId,
    taskId: payload.taskId,
    workflowRunId: payload.workflowRunId,
    tenantId: payload.tenantId,
    projectId: payload.projectId,
    metadata: payload.metadata,
    eventHash,
    hmac: computeHmac(eventHash),
  };

  try {
    activeRecorder(event);
    // C5 修复：持久化成功，重置连续失败计数
    consecutiveAuditFailures = 0;
    return { persisted: true };
  } catch (err) {
    // 兜底：activeRecorder 故障 → 写入溢出缓冲 + logger.error
    // 注意：写入溢出缓冲不算持久化成功，persisted 必须返回 false，
    // 让调用方（Context Broker）知道审计未持久化，触发熔断器继续阻断 capsule（用户方案 §1：审计失败也拒绝）。
    consecutiveAuditFailures += 1;
    logger.error("[ContextSecurityAudit] 事件记录失败，已写入溢出缓冲", {
      eventType: type,
      traceId: payload.traceId,
      error: err instanceof Error ? err.message : String(err),
      consecutiveFailures: consecutiveAuditFailures,
      tripThreshold: AUDIT_FAILURE_THRESHOLD,
    });
    const spilled = writeToSpillBuffer(event);
    if (!spilled) {
      logger.error("[ContextSecurityAudit] 溢出缓冲已满，事件丢失", {
        eventType: type,
        traceId: payload.traceId,
      });
    }
    return { persisted: false };
  }
}

// ============================================================
// 9 类事件的便捷构造函数（封装元数据字段约定）
// ============================================================

/** 1. context.request.received
 *
 * C5 修复：返回 `{ persisted: boolean }` —— 调用方必须检查审计是否持久化，
 * 连续失败时触发熔断器。
 */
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
}): { persisted: boolean } {
  return recordContextSecurityEvent("context.request.received", {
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

/** 2. context.policy.evaluated
 *
 * C5 修复：返回 `{ persisted: boolean }`。
 */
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
}): { persisted: boolean } {
  return recordContextSecurityEvent("context.policy.evaluated", {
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

/** 3. context.retrieved
 *
 * C5 修复：返回 `{ persisted: boolean }`。
 */
export function auditContextRetrieved(params: {
  traceId: string;
  taskId?: string;
  workflowRunId?: string;
  retrievedCount: number;
  deniedCount: number;
  deniedReasonCodes: string[];
  restrictedHitsInRetrieved: number;
}): { persisted: boolean } {
  return recordContextSecurityEvent("context.retrieved", {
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

/** 4. context.redacted
 *
 * C5 修复：返回 `{ persisted: boolean }`。
 */
export function auditContextRedacted(params: {
  traceId: string;
  taskId?: string;
  workflowRunId?: string;
  contentCount: number;
  redactionCount: number;
  redactedPatterns: string[];
}): { persisted: boolean } {
  return recordContextSecurityEvent("context.redacted", {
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

/** 5. context.capsule.built
 *
 * C5 修复：返回 `{ persisted: boolean }`。
 */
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
}): { persisted: boolean } {
  return recordContextSecurityEvent("context.capsule.built", {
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

/** 6. context.capsule.consumed
 *
 * C5 修复：返回 `{ persisted: boolean }`。
 */
export function auditContextCapsuleConsumed(params: {
  traceId?: string;
  capsuleId: string;
  tenantId: string;
  projectId: string;
  consumerId?: string;
  consumedAt: string;
  contentCount: number;
  deniedCount: number;
}): { persisted: boolean } {
  return recordContextSecurityEvent("context.capsule.consumed", {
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

/**
 * 11. context.capsule.consume_rejected（第三波 D1 扩展 · 2026-07-20）
 *
 * 触发场景：CapsuleStore.consume 5 类失败路径 + chat-handler.consumeCapsuleSafely 3 类失败路径。
 *
 * 失败原因 reasonCode 枚举（CapsuleStore 层）：
 *   - "circuit_breaker"     — 熔断器 tripped，拒绝消费
 *   - "not_found"           — capsuleId 不存在
 *   - "already_consumed"    — capsule 已被消费（不可复用契约被违反）
 *   - "expired"             — capsule 已过期
 *   - "tenant_mismatch"     — tenantId 不匹配（跨租户访问尝试）
 *   - "project_mismatch"    — projectId 不匹配（跨项目访问尝试）
 *
 * 失败原因 reasonCode 枚举（chat-handler 层）：
 *   - "circuit_breaker"        — 熔断器 tripped
 *   - "store_exception"        — consumeCapsule 抛异常（store 故障）
 *   - "consume_returned_null"  — consumeCapsule 返回 null（具体原因由 CapsuleStore 层记录）
 *
 * 安全意义：
 *   - 跨租户/跨项目尝试 → 安全负责人回溯潜在越权访问
 *   - already_consumed → 检测重放攻击（同一 capsuleId 二次消费）
 *   - 多次 not_found → 检测枚举攻击（capsuleId 暴力枚举）
 *
 * 返回 `{ persisted: boolean }` — 与其他审计事件一致。
 */
export function auditContextCapsuleConsumeRejected(params: {
  traceId?: string;
  capsuleId: string;
  tenantId?: string;
  projectId?: string;
  /** 失败原因代码（见上方枚举） */
  reasonCode: string;
  /** 人类可读的失败详情（不含敏感数据） */
  detail?: string;
  /** 调用方标识（CapsuleStore / chat-handler / 其他） */
  caller?: string;
}): { persisted: boolean } {
  return recordContextSecurityEvent("context.capsule.consume_rejected", {
    traceId: params.traceId ?? "unknown",
    tenantId: params.tenantId,
    projectId: params.projectId,
    metadata: {
      capsuleId: params.capsuleId,
      reasonCode: params.reasonCode,
      detail: params.detail,
      caller: params.caller,
    },
  });
}

/** 7. context.capsule.expired
 *
 * C5 修复：返回 `{ persisted: boolean }`。
 */
export function auditContextCapsuleExpired(params: {
  capsuleId: string;
  tenantId?: string;
  projectId?: string;
  storedAt: number;
  expiresAt: number;
  purgedAt: string;
}): { persisted: boolean } {
  return recordContextSecurityEvent("context.capsule.expired", {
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

/** 8. context.injection.blocked
 *
 * C5 修复：返回 `{ persisted: boolean }`。
 */
export function auditContextInjectionBlocked(params: {
  traceId?: string;
  feature: string;
  reason: string;
  trippedAt: string;
  previousTrippedAt?: string;
  workspaceId?: string;
}): { persisted: boolean } {
  return recordContextSecurityEvent("context.injection.blocked", {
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

/** 8b. context.injection.restored（上线前动作 2：熔断器审批恢复）
 *
 * C5 修复：返回 `{ persisted: boolean }`。
 */
export function auditContextInjectionRestored(params: {
  traceId?: string;
  feature: string;
  previousReason: string;
  approvalCheckpointId: string;
  restoredBy: string;
  restoredAt: string;
  workspaceId?: string;
}): { persisted: boolean } {
  return recordContextSecurityEvent("context.injection.restored", {
    traceId: params.traceId ?? "unknown",
    metadata: {
      feature: params.feature,
      previousReason: params.previousReason,
      approvalCheckpointId: params.approvalCheckpointId,
      restoredBy: params.restoredBy,
      restoredAt: params.restoredAt,
      workspaceId: params.workspaceId,
    },
  });
}

/** 9. output.dlp.violation
 *
 * C5 修复：返回 `{ persisted: boolean }`。
 */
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
}): { persisted: boolean } {
  return recordContextSecurityEvent("output.dlp.violation", {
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
 *
 * 返回 { persisted: boolean } — 让 Context Broker 知道审计是否成功持久化。
 * 若持久化失败，Context Broker 应触发熔断器并继续阻断 capsule（用户方案 §1：审计失败也拒绝）。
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
}): { persisted: boolean } {
  return recordContextSecurityEvent("context.redaction.failed", {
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
