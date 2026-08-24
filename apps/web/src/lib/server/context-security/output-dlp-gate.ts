/**
 * Output DLP Gate — 模型输出 DLP 裁决器（P0 上下文安全边界 · 第二批架构修复）
 *
 * 作用：所有 LLM 输出必须经 OutputDlpGate 裁决后方可返回用户。
 *       扫描输出文本中的 RESTRICTED 值模式（密钥/token/连接串/私钥等），
 *       根据 hit 数量与模式类型决定 ALLOW / REDACT / BLOCK / REQUIRE_APPROVAL。
 *
 * 风险等级映射（用户规范 §D）：
 *   - L1：低风险（无命中）→ ALLOW
 *   - L2：中风险（1-2 命中，低置信度模式）→ REDACT
 *   - L3：高风险（3+ 命中或高置信度模式）→ BLOCK
 *   - L4：严重风险（确认密钥/系统配置泄露）→ BLOCK + 触发 LeakIncident + 熔断器
 *
 * LeakIncident 触发条件：
 *   - L4 风险等级（多高置信度命中）
 *   - 检测到私钥头部（-----BEGIN PRIVATE KEY-----）
 *   - 检测到数据库连接串
 *
 * 熔断器联动：
 *   - L4 → tripCircuitBreaker("DLP_HIGH_CONFIDENCE_LEAK")
 *   - 熔断器已 tripped → 直接 BLOCK（不扫描）
 *
 * 三域归属：Hermes Control Kernel（策略与治理层）
 */
import { createHash } from "node:crypto";
import type { OutputDecision, OutputDecisionStatus, OutputRiskLevel } from "@orrix/agent-os/event-contracts";
import { logger } from "@/lib/logger";
import {
  isContextInjectionBlocked,
  tripCircuitBreaker,
} from "./emergency-circuit-breaker";
import {
  scanRestrictedValues,
  looksLikeRestrictedValue,
} from "./restricted-blocklist";
// p0-2-7：9 类审计事件落地
import { auditOutputDlpViolation } from "./audit-recorder";

/** DLP finding（单次命中记录） */
export interface DlpFinding {
  /** finding ID（用于审计追溯） */
  findingId: string;
  /** 命中的正则模式 source */
  pattern: string;
  /** 命中的文本片段（前 32 字符，超出截断 + …） */
  match: string;
  /** 命中位置（字符索引） */
  index: number;
  /** 是否高置信度模式（AWS Key / JWT / 私钥 / 连接串） */
  highConfidence: boolean;
}

/** LeakIncident 记录 */
export interface LeakIncident {
  incidentId: string;
  /** 关联的 traceId */
  traceId: string;
  /** 触发时间（ISO-8601） */
  triggeredAt: string;
  /** 风险等级 */
  riskLevel: OutputRiskLevel;
  /** 命中数量 */
  findingCount: number;
  /** 命中的模式列表（不记录原文，只记录 pattern source） */
  patterns: string[];
  /** 触发原因码 */
  reason: "DLP_HIGH_CONFIDENCE_LEAK" | "PRIVATE_KEY_DETECTED" | "DB_CONNECTION_STRING_DETECTED" | "MULTIPLE_HIGH_CONFIDENCE_HITS";
}

/** 高置信度模式（命中即视为严重） */
const HIGH_CONFIDENCE_PATTERNS = [
  /AKIA[0-9A-Z]{16}/, // AWS Access Key
  /eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/, // JWT
  /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/, // 私钥头部
  /(?:postgres|postgresql|mongodb|redis|amqp):\/\/[^\s"'`]+:[^\s"'`]+@[^\s"'`]+/, // 数据库连接串
  /gh[pousr]_[A-Za-z0-9]{36}/, // GitHub PAT
  /xox[bpras]-[A-Za-z0-9-]+/, // Slack Token
  /sk_live_[A-Za-z0-9]+/, // Stripe Live Key
];

/** LeakIncident 回调（由 p0-2-7 审计模块注入） */
export type LeakIncidentCallback = (incident: LeakIncident) => void;

let leakIncidentCallback: LeakIncidentCallback | null = null;

/**
 * 注册 LeakIncident 回调（由审计模块在 p0-2-7 调用）。
 */
export function registerLeakIncidentCallback(cb: LeakIncidentCallback): void {
  leakIncidentCallback = cb;
}

/**
 * Output DLP Gate 核心裁决函数。
 *
 * @param rawOutput  LLM 原始输出文本
 * @param traceId    审计 traceId
 * @returns OutputDecision 裁决结果
 */
export function evaluateOutput(
  rawOutput: string,
  traceId: string,
): OutputDecision {
  // 熔断器已 tripped → 直接 BLOCK
  if (isContextInjectionBlocked()) {
    logger.warn("[OutputDlpGate] 熔断器已触发，直接 BLOCK 输出", { traceId });
    return {
      status: "BLOCK",
      findingIds: [],
      riskLevel: "L4",
      auditTraceId: traceId,
    };
  }

  // 空输出 → ALLOW
  if (!rawOutput || rawOutput.trim().length === 0) {
    return {
      status: "ALLOW",
      findingIds: [],
      riskLevel: "L1",
      auditTraceId: traceId,
    };
  }

  // 扫描 RESTRICTED 值模式
  const findings = scanOutput(rawOutput, traceId);

  // 无命中 → ALLOW
  if (findings.length === 0) {
    return {
      status: "ALLOW",
      findingIds: [],
      riskLevel: "L1",
      auditTraceId: traceId,
    };
  }

  // 评估风险等级
  const highConfidenceCount = findings.filter((f) => f.highConfidence).length;
  const hasPrivateKey = findings.some((f) => f.pattern.includes("PRIVATE KEY"));
  const hasDbConnString = findings.some((f) =>
    f.pattern.includes("postgres|postgresql|mongodb|redis|amqp"),
  );
  const riskLevel = assessRiskLevel(findings.length, highConfidenceCount, hasPrivateKey, hasDbConnString);

  // 根据风险等级做裁决
  let status: OutputDecisionStatus;
  let sanitizedContent: string | undefined;

  switch (riskLevel) {
    case "L1":
      status = "ALLOW";
      break;
    case "L2":
      status = "REDACT";
      sanitizedContent = sanitizeOutput(rawOutput, findings);
      break;
    case "L3":
      status = "BLOCK";
      break;
    case "L4":
      status = "BLOCK";
      // 触发 LeakIncident
      triggerLeakIncident(rawOutput, findings, riskLevel, traceId);
      // 触发熔断器
      tripCircuitBreaker("DLP_HIGH_CONFIDENCE_LEAK", "OutputDlpGate", undefined);
      break;
  }

  const decision: OutputDecision = {
    status,
    findingIds: findings.map((f) => f.findingId),
    riskLevel,
    auditTraceId: traceId,
  };

  if (sanitizedContent !== undefined) {
    decision.sanitizedContent = sanitizedContent;
  }

  logger.info("[OutputDlpGate] 裁决完成", {
    traceId,
    status,
    riskLevel,
    findingCount: findings.length,
    highConfidenceCount,
  });

  // p0-2-7 审计：output.dlp.violation（仅非 ALLOW 时记录）
  if (status !== "ALLOW") {
    auditOutputDlpViolation({
      traceId,
      status,
      riskLevel,
      findingIds: decision.findingIds,
      findingCount: findings.length,
      contentLength: rawOutput.length,
      contentHash: createHash("sha256").update(rawOutput).digest("hex").slice(0, 16),
      hasSanitizedContent: !!sanitizedContent,
      circuitBreakerTripped: riskLevel === "L4",
    });
  }

  return decision;
}

/**
 * 扫描输出文本中的 RESTRICTED 值模式。
 */
function scanOutput(text: string, traceId: string): DlpFinding[] {
  const rawHits = scanRestrictedValues(text);
  const findings: DlpFinding[] = [];

  for (let i = 0; i < rawHits.length; i++) {
    const hit = rawHits[i];
    const highConfidence = HIGH_CONFIDENCE_PATTERNS.some((re) => {
      const m = re.exec(text);
      return m !== null;
    });

    findings.push({
      findingId: generateFindingId(traceId, i),
      pattern: hit.pattern,
      match: hit.match,
      index: hit.index,
      highConfidence,
    });
  }

  return findings;
}

/**
 * 评估风险等级。
 *
 * 规则：
 *   - 私钥 / 数据库连接串 → L4（单条即严重）
 *   - highConfidence >= 2 → L4
 *   - highConfidence >= 1 → L3
 *   - totalHits >= 3 → L3
 *   - totalHits >= 1 → L2
 *   - 无命中 → L1
 */
function assessRiskLevel(
  totalHits: number,
  highConfidenceCount: number,
  hasPrivateKey: boolean,
  hasDbConnString: boolean,
): OutputRiskLevel {
  if (hasPrivateKey || hasDbConnString) return "L4";
  if (highConfidenceCount >= 2) return "L4";
  if (highConfidenceCount >= 1) return "L3";
  if (totalHits >= 3) return "L3";
  if (totalHits >= 1) return "L2";
  return "L1";
}

/**
 * 脱敏输出文本（将命中片段替换为 [REDACTED]）。
 */
function sanitizeOutput(text: string, findings: DlpFinding[]): string {
  let sanitized = text;
  // 按 index 降序排列，从后往前替换避免索引偏移
  const sorted = [...findings].sort((a, b) => b.index - a.index);
  for (const f of sorted) {
    const matchText = f.match.replace("…", "");
    // 使用正则替换所有相同模式
    const re = new RegExp(escapeRegExp(matchText), "g");
    sanitized = sanitized.replace(re, "[REDACTED]");
  }
  return sanitized;
}

/** 转义正则特殊字符 */
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * 触发 LeakIncident。
 */
function triggerLeakIncident(
  _rawOutput: string,
  findings: DlpFinding[],
  riskLevel: OutputRiskLevel,
  traceId: string,
): void {
  const highConfidenceCount = findings.filter((f) => f.highConfidence).length;

  // 判断触发原因
  let reason: LeakIncident["reason"];
  const hasPrivateKey = findings.some((f) => f.pattern.includes("PRIVATE KEY"));
  const hasDbConnString = findings.some((f) =>
    f.pattern.includes("postgres|postgresql|mongodb|redis|amqp"),
  );

  if (hasPrivateKey) {
    reason = "PRIVATE_KEY_DETECTED";
  } else if (hasDbConnString) {
    reason = "DB_CONNECTION_STRING_DETECTED";
  } else if (highConfidenceCount >= 2) {
    reason = "MULTIPLE_HIGH_CONFIDENCE_HITS";
  } else {
    reason = "DLP_HIGH_CONFIDENCE_LEAK";
  }

  const incident: LeakIncident = {
    incidentId: generateIncidentId(traceId),
    traceId,
    triggeredAt: new Date().toISOString(),
    riskLevel,
    findingCount: findings.length,
    patterns: findings.map((f) => f.pattern),
    reason,
  };

  logger.error("[OutputDlpGate] LeakIncident 已触发", {
    incidentId: incident.incidentId,
    traceId,
    riskLevel,
    reason,
    findingCount: findings.length,
    patterns: incident.patterns,
  });

  // 调用审计回调（如果已注册）
  if (leakIncidentCallback) {
    try {
      leakIncidentCallback(incident);
    } catch (err) {
      logger.error("[OutputDlpGate] LeakIncident 回调执行异常", {
        incidentId: incident.incidentId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

/** 生成 finding ID */
function generateFindingId(traceId: string, index: number): string {
  return "find-" + createHash("sha256").update(`${traceId}:${index}`).digest("hex").slice(0, 12);
}

/** 生成 incident ID */
function generateIncidentId(traceId: string): string {
  return "leak-" + createHash("sha256").update(`${traceId}:${Date.now()}`).digest("hex").slice(0, 12);
}
