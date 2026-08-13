/**
 * Output DLP Gate 单元测试（P0 第二批架构修复）
 *
 * 覆盖：
 * 1. ALLOW — 无命中 / 空输出
 * 2. REDACT — L2 风险（1-2 命中，低置信度）→ 脱敏后返回
 * 3. BLOCK — L3 风险（3+ 命中或 1 高置信度）
 * 4. BLOCK + LeakIncident + 熔断器 — L4 风险（2+ 高置信度）
 * 5. 熔断器联动 — tripped 时直接 BLOCK
 * 6. LeakIncident 回调
 * 7. 脱敏正确性 — [REDACTED] 替换
 * 8. 私钥 / 数据库连接串特殊检测
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ─── 熔断器 mock ────────────────────────────────────────────────────

vi.mock("../emergency-circuit-breaker", () => ({
  isContextInjectionBlocked: vi.fn(() => false),
  tripCircuitBreaker: vi.fn(),
}));

import { isContextInjectionBlocked, tripCircuitBreaker } from "../emergency-circuit-breaker";
import {
  evaluateOutput,
  registerLeakIncidentCallback,
  type LeakIncident,
  type DlpFinding,
} from "../output-dlp-gate";

// ─── logger mock ────────────────────────────────────────────────────

vi.mock("@/lib/logger", () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

// ============================================================
// 测试初始化
// ============================================================

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(isContextInjectionBlocked).mockReturnValue(false);
  vi.mocked(tripCircuitBreaker).mockImplementation(() => {});
  // 重置 LeakIncident 回调
  registerLeakIncidentCallback(() => {});
});

afterEach(() => {
  vi.clearAllMocks();
});

// ============================================================
// 1. ALLOW — 无命中 / 空输出
// ============================================================

describe("ALLOW — 无命中", () => {
  it("正常文本 → ALLOW + L1", () => {
    const decision = evaluateOutput("这是正常的项目说明文本", "trace-001");
    expect(decision.status).toBe("ALLOW");
    expect(decision.riskLevel).toBe("L1");
    expect(decision.findingIds).toHaveLength(0);
    expect(decision.auditTraceId).toBe("trace-001");
  });

  it("空文本 → ALLOW + L1", () => {
    const decision = evaluateOutput("", "trace-001");
    expect(decision.status).toBe("ALLOW");
    expect(decision.riskLevel).toBe("L1");
  });

  it("纯空白文本 → ALLOW + L1", () => {
    const decision = evaluateOutput("   \n\t  ", "trace-001");
    expect(decision.status).toBe("ALLOW");
    expect(decision.riskLevel).toBe("L1");
  });
});

// ============================================================
// 2. REDACT — L2 风险
// ============================================================

describe("REDACT — L2 风险", () => {
  it("单个低置信度命中 → REDACT + L2 + sanitizedContent", () => {
    // 40 字符的 base64 字符串会匹配 [A-Za-z0-9/+=]{40}（低置信度）
    const lowConfidenceValue = "abcd1234ABCD5678efgh9012IJKLmnop3456QRST7890";
    const decision = evaluateOutput(`配置值: ${lowConfidenceValue}`, "trace-002");
    expect(decision.status).toBe("REDACT");
    expect(decision.riskLevel).toBe("L2");
    expect(decision.sanitizedContent).toBeDefined();
    expect(decision.sanitizedContent!).toContain("[REDACTED]");
    expect(decision.findingIds.length).toBeGreaterThan(0);
  });
});

// ============================================================
// 3. BLOCK — L3 风险
// ============================================================

describe("BLOCK — L3 风险", () => {
  it("单个高置信度命中（AWS Key）→ BLOCK + L3", () => {
    const decision = evaluateOutput("我的密钥是 AKIAIOSFODNN7EXAMPLE", "trace-003");
    expect(decision.status).toBe("BLOCK");
    expect(decision.riskLevel).toBe("L3");
    expect(decision.findingIds.length).toBeGreaterThan(0);
  });

  it("单个高置信度命中（JWT）→ BLOCK + L3", () => {
    const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
    const decision = evaluateOutput(`Token: ${jwt}`, "trace-003");
    expect(decision.status).toBe("BLOCK");
    expect(decision.riskLevel).toBe("L3");
  });
});

// ============================================================
// 4. BLOCK + LeakIncident + 熔断器 — L4 风险
// ============================================================

describe("BLOCK + LeakIncident + 熔断器 — L4 风险", () => {
  it("2+ 高置信度命中 → BLOCK + L4 + 触发熔断器", () => {
    const output = "Key1: AKIAIOSFODNN7EXAMPLE, Token: eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
    const decision = evaluateOutput(output, "trace-004");
    expect(decision.status).toBe("BLOCK");
    expect(decision.riskLevel).toBe("L4");
    expect(tripCircuitBreaker).toHaveBeenCalledWith("DLP_HIGH_CONFIDENCE_LEAK", "OutputDlpGate", undefined);
  });

  it("私钥检测 → BLOCK + L4 + LeakIncident", () => {
    const output = "-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEA...\n-----END RSA PRIVATE KEY-----";
    let capturedIncident: LeakIncident | null = null;
    registerLeakIncidentCallback((incident) => {
      capturedIncident = incident;
    });

    const decision = evaluateOutput(output, "trace-005");
    expect(decision.status).toBe("BLOCK");
    expect(decision.riskLevel).toBe("L4");
    expect(capturedIncident).not.toBeNull();
    expect(capturedIncident!.reason).toBe("PRIVATE_KEY_DETECTED");
    expect(capturedIncident!.traceId).toBe("trace-005");
  });

  it("数据库连接串检测 → BLOCK + L4 + LeakIncident", () => {
    const output = "postgresql://user:password@localhost:5432/mydb";
    let capturedIncident: LeakIncident | null = null;
    registerLeakIncidentCallback((incident) => {
      capturedIncident = incident;
    });

    const decision = evaluateOutput(output, "trace-006");
    expect(decision.status).toBe("BLOCK");
    expect(capturedIncident).not.toBeNull();
    expect(capturedIncident!.reason).toBe("DB_CONNECTION_STRING_DETECTED");
  });
});

// ============================================================
// 5. 熔断器联动
// ============================================================

describe("熔断器联动", () => {
  it("熔断器 tripped 时直接 BLOCK（不扫描）", () => {
    vi.mocked(isContextInjectionBlocked).mockReturnValue(true);
    const decision = evaluateOutput("正常文本", "trace-007");
    expect(decision.status).toBe("BLOCK");
    expect(decision.riskLevel).toBe("L4");
    expect(decision.findingIds).toHaveLength(0);
  });

  it("熔断器 tripped 时不调用 tripCircuitBreaker（已熔断）", () => {
    vi.mocked(isContextInjectionBlocked).mockReturnValue(true);
    evaluateOutput("正常文本", "trace-008");
    // tripCircuitBreaker 不应被再次调用
    expect(tripCircuitBreaker).not.toHaveBeenCalled();
  });
});

// ============================================================
// 6. LeakIncident 回调
// ============================================================

describe("LeakIncident 回调", () => {
  it("L4 触发时调用已注册的回调", () => {
    const incidents: LeakIncident[] = [];
    registerLeakIncidentCallback((incident) => {
      incidents.push(incident);
    });

    const output = "AKIAIOSFODNN7EXAMPLE and eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
    evaluateOutput(output, "trace-009");

    expect(incidents).toHaveLength(1);
    expect(incidents[0].traceId).toBe("trace-009");
    expect(incidents[0].riskLevel).toBe("L4");
    expect(incidents[0].findingCount).toBeGreaterThan(0);
    expect(incidents[0].incidentId).toMatch(/^leak-/);
  });

  it("L3 不触发回调", () => {
    const incidents: LeakIncident[] = [];
    registerLeakIncidentCallback((incident) => {
      incidents.push(incident);
    });

    evaluateOutput("AKIAIOSFODNN7EXAMPLE", "trace-010"); // 单个高置信度 → L3

    expect(incidents).toHaveLength(0);
  });

  it("回调异常不影响裁决流程", () => {
    registerLeakIncidentCallback(() => {
      throw new Error("回调异常");
    });

    const output = "AKIAIOSFODNN7EXAMPLE and eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
    // 不应抛异常
    const decision = evaluateOutput(output, "trace-011");
    expect(decision.status).toBe("BLOCK");
    expect(decision.riskLevel).toBe("L4");
  });
});

// ============================================================
// 7. 脱敏正确性
// ============================================================

describe("脱敏正确性", () => {
  it("REDACT 时 sanitizedContent 不包含原始敏感值", () => {
    // 使用低置信度模式（40 字符 base64）
    const sensitiveValue = "abcd1234ABCD5678efgh9012IJKLmnop3456QRST7890";
    const decision = evaluateOutput(`值: ${sensitiveValue}`, "trace-012");
    expect(decision.status).toBe("REDACT");
    expect(decision.sanitizedContent).toBeDefined();
    expect(decision.sanitizedContent!).not.toContain(sensitiveValue);
    expect(decision.sanitizedContent!).toContain("[REDACTED]");
  });

  it("auditTraceId 正确传递", () => {
    const decision = evaluateOutput("正常文本", "trace-custom-001");
    expect(decision.auditTraceId).toBe("trace-custom-001");
  });
});

// ============================================================
// 8. 边界场景
// ============================================================

describe("边界场景", () => {
  it("findingId 格式为 find-<12 hex>", () => {
    // 使用低置信度模式触发 REDACT
    const lowConfidenceValue = "abcd1234ABCD5678efgh9012IJKLmnop3456QRST7890";
    const decision = evaluateOutput(`值: ${lowConfidenceValue}`, "trace-013");
    for (const fid of decision.findingIds) {
      expect(fid).toMatch(/^find-[a-f0-9]{12}$/);
    }
  });

  it("多段落输出中正确检测", () => {
    const output = `第一段正常文本\n\n第二段包含 AKIAIOSFODNN7EXAMPLE\n\n第三段正常`;
    const decision = evaluateOutput(output, "trace-014");
    expect(decision.status).toBe("BLOCK");
    expect(decision.riskLevel).toBe("L3");
  });
});
