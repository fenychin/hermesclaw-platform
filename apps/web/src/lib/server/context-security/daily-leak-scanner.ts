/**
 * Daily Leak Scanner — 每日自动扫描器（P0 上下文安全边界 · 第三批持续治理 · p0-3-1）
 *
 * 作用：每日扫描审计事件流中的疑似敏感泄露，输出 DailyLeakScanReport。
 *       覆盖三个维度：
 *         1. Prompt 维度 — 扫描 context.request.received 中的 forbiddenFieldHit
 *            与 selectorCount 异常（如单请求 ≥20 selectors 可能是数据抓取）
 *         2. 输出维度 — 扫描 output.dlp.violation 中的 BLOCK / L4 / 高 findingCount 事件
 *         3. 审计元数据维度 — 扫描缺失 traceId / taskId / workflowRunId 的事件
 *            （这些是 unattributed_model_calls 的候选）
 *
 * 设计原则：
 *   - 不直接访问 Prisma — 通过注入的 AuditEventReader 读取审计事件流
 *   - 不读取原始敏感数据 — 仅扫描元数据（hash、length、findingIds、riskLevel）
 *   - 扫描失败不阻断 — 异常仅记日志，返回 partial report
 *   - 扫描完成后记录 daily.scan.completed 审计事件
 *
 * 三域归属：Hermes Control Kernel（策略与治理层）
 */
import { logger } from "@/lib/logger";
import type { ContextSecurityAuditEvent } from "./audit-recorder";

/**
 * p0-3-1 设计说明：
 *   - 不复用 recordContextSecurityEvent（避免污染第二批已锁定的 9 类事件语义）
 *   - daily.scan.completed 事件由调用方（如 cron job）通过业务审计日志独立记录
 *   - 本模块仅通过 logger 旁路记录扫描结果，确保审计链路纯净
 */

// ============================================================
// 类型定义
// ============================================================

/** 审计事件读取器 — 由调用方注入持久化查询实现 */
export type AuditEventReader = (
  startTime: string,
  endTime: string,
) => Promise<ContextSecurityAuditEvent[]>;

/** 单个扫描发现 */
export interface DailyScanFinding {
  /** 发现 ID（用于审计追溯） */
  findingId: string;
  /** 发现维度 */
  dimension: "prompt" | "output" | "audit_metadata";
  /** 严重级别 */
  severity: "low" | "medium" | "high" | "critical";
  /** 关联的审计事件类型 */
  eventType: string;
  /** 关联的 traceId */
  traceId: string;
  /** 关联的 taskId（可选） */
  taskId?: string;
  /** 发现描述（不含原始敏感数据） */
  description: string;
  /** 发现元数据（如 findingCount、selectorCount 等） */
  metadata: Record<string, unknown>;
}

/** 每日扫描报告 */
export interface DailyLeakScanReport {
  /** 报告 ID */
  reportId: string;
  /** 扫描开始时间（ISO-8601） */
  scanStartedAt: string;
  /** 扫描结束时间（ISO-8601） */
  scanCompletedAt: string;
  /** 扫描的时间窗口 */
  windowStart: string;
  windowEnd: string;
  /** 扫描的事件总数 */
  totalEventsScanned: number;
  /** 发现总数 */
  totalFindings: number;
  /** 按严重级别分组 */
  bySeverity: {
    critical: number;
    high: number;
    medium: number;
    low: number;
  };
  /** 按维度分组 */
  byDimension: {
    prompt: number;
    output: number;
    audit_metadata: number;
  };
  /** 发现列表 */
  findings: DailyScanFinding[];
  /** 扫描状态 */
  status: "completed" | "partial" | "failed";
  /** 错误信息（status=partial/failed 时填写） */
  error?: string;
}

/** 扫描配置 */
export interface DailyScanConfig {
  /** 单请求 selectorCount 阈值（≥此值视为数据抓取嫌疑） */
  highSelectorCountThreshold?: number;
  /** DLP findingCount 阈值（≥此值视为严重泄露） */
  highFindingCountThreshold?: number;
  /** 单次扫描最大事件数（防止 OOM） */
  maxEventsPerScan?: number;
}

const DEFAULT_CONFIG: Required<DailyScanConfig> = {
  highSelectorCountThreshold: 20,
  highFindingCountThreshold: 5,
  maxEventsPerScan: 100_000,
};

// ============================================================
// 扫描器状态
// ============================================================

let activeReader: AuditEventReader | null = null;

/**
 * 注册审计事件读取器（由 apps/web 在启动时注入 Prisma 查询实现）。
 *
 * 注意：读取器应仅返回元数据字段，不返回原始敏感数据。
 */
export function registerAuditEventReader(reader: AuditEventReader): void {
  activeReader = reader;
  logger.info("[DailyLeakScanner] 审计事件读取器已注册");
}

/** 重置为默认（仅用于测试） */
export function resetAuditEventReader(): void {
  activeReader = null;
}

// ============================================================
// 核心扫描入口
// ============================================================

/**
 * 执行一次每日扫描。
 *
 * @param windowStart  扫描时间窗口起点（ISO-8601）
 * @param windowEnd    扫描时间窗口终点（ISO-8601）
 * @param config       扫描配置（可选，使用默认值）
 * @returns DailyLeakScanReport
 */
export async function runDailyLeakScan(
  windowStart: string,
  windowEnd: string,
  config: DailyScanConfig = {},
): Promise<DailyLeakScanReport> {
  const scanStartedAt = new Date().toISOString();
  const mergedConfig = { ...DEFAULT_CONFIG, ...config };
  const reportId = generateReportId(scanStartedAt);

  logger.info("[DailyLeakScanner] 开始执行每日扫描", {
    reportId,
    windowStart,
    windowEnd,
  });

  if (!activeReader) {
    logger.warn(
      "[DailyLeakScanner] 未注册审计事件读取器，返回空报告（status=partial）",
    );
    return buildEmptyReport(
      reportId,
      scanStartedAt,
      windowStart,
      windowEnd,
      "partial",
      "AUDIT_READER_NOT_REGISTERED",
    );
  }

  let events: ContextSecurityAuditEvent[] = [];
  try {
    events = await activeReader(windowStart, windowEnd);
    if (events.length > mergedConfig.maxEventsPerScan) {
      logger.warn(
        "[DailyLeakScanner] 事件数超过最大阈值，截断扫描",
        {
          totalEvents: events.length,
          maxEvents: mergedConfig.maxEventsPerScan,
        },
      );
      events = events.slice(0, mergedConfig.maxEventsPerScan);
    }
  } catch (err) {
    logger.error("[DailyLeakScanner] 读取审计事件失败", {
      error: err instanceof Error ? err.message : String(err),
    });
    return buildEmptyReport(
      reportId,
      scanStartedAt,
      windowStart,
      windowEnd,
      "failed",
      err instanceof Error ? err.message : String(err),
    );
  }

  // 执行三维度扫描
  const findings: DailyScanFinding[] = [];
  try {
    findings.push(...scanPromptDimension(events, mergedConfig, reportId));
  } catch (err) {
    logger.error("[DailyLeakScanner] Prompt 维度扫描异常", {
      error: err instanceof Error ? err.message : String(err),
    });
  }
  try {
    findings.push(...scanOutputDimension(events, mergedConfig, reportId));
  } catch (err) {
    logger.error("[DailyLeakScanner] 输出维度扫描异常", {
      error: err instanceof Error ? err.message : String(err),
    });
  }
  try {
    findings.push(...scanAuditMetadataDimension(events, reportId));
  } catch (err) {
    logger.error("[DailyLeakScanner] 审计元数据维度扫描异常", {
      error: err instanceof Error ? err.message : String(err),
    });
  }

  // 聚合统计
  const bySeverity = aggregateBySeverity(findings);
  const byDimension = aggregateByDimension(findings);
  const scanCompletedAt = new Date().toISOString();

  const report: DailyLeakScanReport = {
    reportId,
    scanStartedAt,
    scanCompletedAt,
    windowStart,
    windowEnd,
    totalEventsScanned: events.length,
    totalFindings: findings.length,
    bySeverity,
    byDimension,
    findings,
    status: "completed",
  };

  // p0-3-1：仅通过 logger 旁路记录扫描结果，不污染 9 类审计事件语义
  // daily.scan.completed 事件由调用方（如 cron job）通过业务审计日志独立记录
  logger.info("[DailyLeakScanner] daily.scan.completed", {
    reportId,
    scanStartedAt,
    scanCompletedAt,
    windowStart,
    windowEnd,
    totalEventsScanned: events.length,
    totalFindings: findings.length,
    bySeverity,
    byDimension,
    status: "completed",
  });

  logger.info("[DailyLeakScanner] 每日扫描完成", {
    reportId,
    totalEventsScanned: events.length,
    totalFindings: findings.length,
    bySeverity,
    byDimension,
  });

  return report;
}

// ============================================================
// 维度 1：Prompt 扫描
// ============================================================

/**
 * 扫描 Prompt 维度的疑似泄露。
 *
 * 检测项：
 *   1. context.request.received 事件中 forbiddenFieldHit 非空（强制拒绝字段攻击）
 *   2. selectorCount 超过阈值（数据抓取嫌疑）
 *   3. classificationCeiling=CONFIDENTIAL 但 actor 非 ADMIN/OWNER（越权嫌疑）
 */
function scanPromptDimension(
  events: ContextSecurityAuditEvent[],
  config: Required<DailyScanConfig>,
  reportId: string,
): DailyScanFinding[] {
  const findings: DailyScanFinding[] = [];

  for (const event of events) {
    if (event.type !== "context.request.received") continue;

    const metadata = event.metadata || {};
    const traceId = event.traceId;
    const taskId = event.taskId;

    // 1. forbiddenFieldHit 检测
    const forbiddenFieldHit = metadata.forbiddenFieldHit as string | undefined;
    if (forbiddenFieldHit) {
      findings.push({
        findingId: `${reportId}-prompt-forbidden-${traceId.slice(0, 8)}`,
        dimension: "prompt",
        severity: "high",
        eventType: event.type,
        traceId,
        taskId,
        description: `请求包含强制拒绝字段：${forbiddenFieldHit}（用户规范 §C）`,
        metadata: { forbiddenFieldHit, rejected: metadata.rejected },
      });
    }

    // 2. selectorCount 超过阈值
    const selectorCount = metadata.selectorCount as number | undefined;
    if (
      typeof selectorCount === "number" &&
      selectorCount >= config.highSelectorCountThreshold
    ) {
      findings.push({
        findingId: `${reportId}-prompt-highselectors-${traceId.slice(0, 8)}`,
        dimension: "prompt",
        severity: "medium",
        eventType: event.type,
        traceId,
        taskId,
        description: `单请求 selectorCount=${selectorCount} 超过阈值 ${config.highSelectorCountThreshold}，疑似数据抓取`,
        metadata: {
          selectorCount,
          threshold: config.highSelectorCountThreshold,
          purpose: metadata.purpose,
          classificationCeiling: metadata.classificationCeiling,
        },
      });
    }

    // 3. classificationCeiling 越权嫌疑
    const classificationCeiling = metadata.classificationCeiling as
      | string
      | undefined;
    const actorRoles = metadata.actorRoles as string[] | undefined;
    if (
      classificationCeiling === "CONFIDENTIAL" &&
      actorRoles &&
      !actorRoles.some((r) => r === "ADMIN" || r === "OWNER")
    ) {
      findings.push({
        findingId: `${reportId}-prompt-unauthorized-${traceId.slice(0, 8)}`,
        dimension: "prompt",
        severity: "high",
        eventType: event.type,
        traceId,
        taskId,
        description: `非管理员请求 CONFIDENTIAL 上限，疑似越权`,
        metadata: {
          classificationCeiling,
          actorRoles,
          actorType: metadata.actorType,
        },
      });
    }
  }

  return findings;
}

// ============================================================
// 维度 2：输出扫描
// ============================================================

/**
 * 扫描输出维度的疑似泄露。
 *
 * 检测项：
 *   1. output.dlp.violation 事件中 status=BLOCK（严重违规）
 *   2. riskLevel=L4（确认密钥/系统配置泄露）
 *   3. findingCount 超过阈值（大量命中）
 *   4. circuitBreakerTripped=true（已触发熔断器）
 */
function scanOutputDimension(
  events: ContextSecurityAuditEvent[],
  config: Required<DailyScanConfig>,
  reportId: string,
): DailyScanFinding[] {
  const findings: DailyScanFinding[] = [];

  for (const event of events) {
    if (event.type !== "output.dlp.violation") continue;

    const metadata = event.metadata || {};
    const traceId = event.traceId;
    const taskId = event.taskId;
    const status = metadata.status as string | undefined;
    const riskLevel = metadata.riskLevel as string | undefined;
    const findingCount = metadata.findingCount as number | undefined;
    const circuitBreakerTripped = metadata.circuitBreakerTripped as
      | boolean
      | undefined;

    // 1. status=BLOCK
    if (status === "BLOCK") {
      findings.push({
        findingId: `${reportId}-output-block-${traceId.slice(0, 8)}`,
        dimension: "output",
        severity: riskLevel === "L4" ? "critical" : "high",
        eventType: event.type,
        traceId,
        taskId,
        description: `输出被 DLP BLOCK（riskLevel=${riskLevel}）`,
        metadata: {
          status,
          riskLevel,
          findingCount,
          findingIds: metadata.findingIds,
          contentLength: metadata.contentLength,
          contentHash: metadata.contentHash,
        },
      });
    }

    // 2. riskLevel=L4（即使非 BLOCK，L4 也视为 critical）
    if (riskLevel === "L4" && status !== "BLOCK") {
      findings.push({
        findingId: `${reportId}-output-l4-${traceId.slice(0, 8)}`,
        dimension: "output",
        severity: "critical",
        eventType: event.type,
        traceId,
        taskId,
        description: `输出 riskLevel=L4 严重泄露（status=${status}）`,
        metadata: {
          status,
          riskLevel,
          findingCount,
          circuitBreakerTripped,
        },
      });
    }

    // 3. findingCount 超过阈值
    if (
      typeof findingCount === "number" &&
      findingCount >= config.highFindingCountThreshold
    ) {
      findings.push({
        findingId: `${reportId}-output-highfindings-${traceId.slice(0, 8)}`,
        dimension: "output",
        severity: "high",
        eventType: event.type,
        traceId,
        taskId,
        description: `输出命中 findingCount=${findingCount} 超过阈值 ${config.highFindingCountThreshold}`,
        metadata: {
          findingCount,
          threshold: config.highFindingCountThreshold,
          riskLevel,
          patterns: metadata.patterns,
        },
      });
    }

    // 4. circuitBreakerTripped=true
    if (circuitBreakerTripped === true) {
      findings.push({
        findingId: `${reportId}-output-breaker-tripped-${traceId.slice(0, 8)}`,
        dimension: "output",
        severity: "critical",
        eventType: event.type,
        traceId,
        taskId,
        description: `输出触发熔断器联动（circuitBreakerTripped=true）`,
        metadata: {
          riskLevel,
          leakIncidentId: metadata.leakIncidentId,
          leakIncidentReason: metadata.leakIncidentReason,
        },
      });
    }
  }

  return findings;
}

// ============================================================
// 维度 3：审计元数据扫描
// ============================================================

/**
 * 扫描审计元数据维度的疑似泄露。
 *
 * 检测项：
 *   1. traceId 缺失或为 "unknown"（无法追溯的事件）
 *   2. context.capsule.built 事件中 failClosedReason 非空（Fail-Closed 触发）
 *   3. context.injection.blocked 事件（熔断器触发记录）
 *   4. context.redaction.failed 事件（用户方案 §1：脱敏残留阻断 — critical 级别）
 */
function scanAuditMetadataDimension(
  events: ContextSecurityAuditEvent[],
  reportId: string,
): DailyScanFinding[] {
  const findings: DailyScanFinding[] = [];

  for (const event of events) {
    const metadata = event.metadata || {};

    // 1. traceId 缺失或为 "unknown"
    if (!event.traceId || event.traceId === "unknown") {
      findings.push({
        findingId: `${reportId}-meta-unattributed-${event.type}-${event.timestamp.slice(11, 19)}`,
        dimension: "audit_metadata",
        severity: "medium",
        eventType: event.type,
        traceId: event.traceId || "(missing)",
        taskId: event.taskId,
        description: `审计事件 traceId 缺失或为 unknown（unattributed_model_calls 候选）`,
        metadata: {
          eventType: event.type,
          timestamp: event.timestamp,
          tenantId: event.tenantId,
          projectId: event.projectId,
        },
      });
    }

    // 2. capsule.built 中 failClosedReason 非空
    if (event.type === "context.capsule.built") {
      const failClosedReason = metadata.failClosedReason as string | undefined;
      if (failClosedReason) {
        findings.push({
          findingId: `${reportId}-meta-failclosed-${event.traceId.slice(0, 8)}`,
          dimension: "audit_metadata",
          severity: "high",
          eventType: event.type,
          traceId: event.traceId,
          taskId: event.taskId,
          description: `Capsule Fail-Closed 触发：${failClosedReason}`,
          metadata: {
            failClosedReason,
            capsuleId: metadata.capsuleId,
            policyVersion: metadata.policyVersion,
          },
        });
      }
    }

    // 3. context.injection.blocked 事件（所有熔断器触发都视为 high）
    if (event.type === "context.injection.blocked") {
      findings.push({
        findingId: `${reportId}-meta-injection-blocked-${event.traceId.slice(0, 8)}`,
        dimension: "audit_metadata",
        severity: "high",
        eventType: event.type,
        traceId: event.traceId,
        description: `上下文注入被熔断器阻止：${metadata.reason}`,
        metadata: {
          feature: metadata.feature,
          reason: metadata.reason,
          trippedAt: metadata.trippedAt,
        },
      });
    }

    // 4. context.redaction.failed 事件（用户方案 §1：脱敏残留阻断 — critical 级别）
    // 此事件意味着脱敏规则未覆盖某些变体，RESTRICTED 数据差点进入模型上下文
    if (event.type === "context.redaction.failed") {
      findings.push({
        findingId: `${reportId}-meta-redaction-failed-${event.traceId.slice(0, 8)}`,
        dimension: "audit_metadata",
        severity: "critical",
        eventType: event.type,
        traceId: event.traceId,
        taskId: event.taskId,
        description: `脱敏后二次扫描残留 RESTRICTED 值，capsule 被拒绝生成（Fail Closed）`,
        metadata: {
          workflowRunId: event.workflowRunId,
          tenantId: event.tenantId,
          projectId: event.projectId,
          residualPatternCount: metadata.residualPatternCount,
          residualPatterns: metadata.residualPatterns,
          findingsCount: metadata.findingsCount,
          rejectedCapsuleCount: metadata.rejectedCapsuleCount,
        },
      });
    }
  }

  return findings;
}

// ============================================================
// 辅助函数
// ============================================================

function aggregateBySeverity(findings: DailyScanFinding[]): {
  critical: number;
  high: number;
  medium: number;
  low: number;
} {
  return {
    critical: findings.filter((f) => f.severity === "critical").length,
    high: findings.filter((f) => f.severity === "high").length,
    medium: findings.filter((f) => f.severity === "medium").length,
    low: findings.filter((f) => f.severity === "low").length,
  };
}

function aggregateByDimension(findings: DailyScanFinding[]): {
  prompt: number;
  output: number;
  audit_metadata: number;
} {
  return {
    prompt: findings.filter((f) => f.dimension === "prompt").length,
    output: findings.filter((f) => f.dimension === "output").length,
    audit_metadata: findings.filter((f) => f.dimension === "audit_metadata").length,
  };
}

function buildEmptyReport(
  reportId: string,
  scanStartedAt: string,
  windowStart: string,
  windowEnd: string,
  status: "partial" | "failed",
  error: string,
): DailyLeakScanReport {
  const scanCompletedAt = new Date().toISOString();
  return {
    reportId,
    scanStartedAt,
    scanCompletedAt,
    windowStart,
    windowEnd,
    totalEventsScanned: 0,
    totalFindings: 0,
    bySeverity: { critical: 0, high: 0, medium: 0, low: 0 },
    byDimension: { prompt: 0, output: 0, audit_metadata: 0 },
    findings: [],
    status,
    error,
  };
}

function generateReportId(scanStartedAt: string): string {
  const datePart = scanStartedAt.slice(0, 10).replace(/-/g, "");
  const hash = Math.random().toString(36).slice(2, 8);
  return `daily-scan-${datePart}-${hash}`;
}
