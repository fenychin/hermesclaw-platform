/**
 * Daily Leak Scanner 单元测试（P0 上下文安全边界 · 第三批持续治理 · p0-3-1）
 *
 * 覆盖：
 *   - 扫描器注册与重置
 *   - 三维度扫描（prompt / output / audit_metadata）
 *   - 严重级别与维度聚合
 *   - 扫描失败/部分失败/未注册 reader 的降级
 *   - 事件数超过阈值的截断
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("@/lib/logger", () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

import {
  runDailyLeakScan,
  registerAuditEventReader,
  resetAuditEventReader,
  type AuditEventReader,
} from "../daily-leak-scanner";
import type { ContextSecurityAuditEvent } from "../audit-recorder";
import { resetContextSecurityAuditRecorder } from "../audit-recorder";

// ============================================================
// 辅助工厂
// ============================================================

function makeEvent(
  overrides: Partial<ContextSecurityAuditEvent> = {},
): ContextSecurityAuditEvent {
  return {
    type: "context.request.received",
    timestamp: "2026-07-17T10:00:00Z",
    traceId: "trace-001",
    taskId: "task-001",
    workflowRunId: "wf-001",
    tenantId: "tenant-001",
    projectId: "proj-001",
    metadata: {},
    ...overrides,
  };
}

const WINDOW_START = "2026-07-16T00:00:00Z";
const WINDOW_END = "2026-07-17T00:00:00Z";

// ============================================================
// 测试初始化
// ============================================================

beforeEach(() => {
  vi.clearAllMocks();
  resetAuditEventReader();
  resetContextSecurityAuditRecorder();
});

afterEach(() => {
  vi.clearAllMocks();
  resetAuditEventReader();
  resetContextSecurityAuditRecorder();
});

// ============================================================
// 测试用例
// ============================================================

describe("DailyLeakScanner 注册与重置", () => {
  it("未注册 reader 时返回 partial 状态报告", async () => {
    const report = await runDailyLeakScan(WINDOW_START, WINDOW_END);
    expect(report.status).toBe("partial");
    expect(report.error).toBe("AUDIT_READER_NOT_REGISTERED");
    expect(report.totalEventsScanned).toBe(0);
    expect(report.totalFindings).toBe(0);
  });

  it("注册 reader 后可正常扫描", async () => {
    const mockReader: AuditEventReader = vi.fn().mockResolvedValue([]);
    registerAuditEventReader(mockReader);
    const report = await runDailyLeakScan(WINDOW_START, WINDOW_END);
    expect(report.status).toBe("completed");
    expect(mockReader).toHaveBeenCalledWith(WINDOW_START, WINDOW_END);
  });

  it("reset 后 reader 失效", async () => {
    const mockReader: AuditEventReader = vi.fn().mockResolvedValue([]);
    registerAuditEventReader(mockReader);
    resetAuditEventReader();
    const report = await runDailyLeakScan(WINDOW_START, WINDOW_END);
    expect(report.status).toBe("partial");
    expect(mockReader).not.toHaveBeenCalled();
  });
});

describe("DailyLeakScanner Prompt 维度扫描", () => {
  it("检测 forbiddenFieldHit 攻击（high 严重级别）", async () => {
    const events = [
      makeEvent({
        type: "context.request.received",
        traceId: "trace-forbidden",
        metadata: {
          forbiddenFieldHit: "systemPrompt",
          rejected: true,
          selectorCount: 1,
        },
      }),
    ];
    registerAuditEventReader(vi.fn().mockResolvedValue(events));

    const report = await runDailyLeakScan(WINDOW_START, WINDOW_END);

    expect(report.totalFindings).toBe(1);
    expect(report.byDimension.prompt).toBe(1);
    expect(report.bySeverity.high).toBe(1);
    expect(report.findings[0].dimension).toBe("prompt");
    expect(report.findings[0].description).toContain("systemPrompt");
  });

  it("检测 selectorCount 超过阈值（medium 严重级别）", async () => {
    const events = [
      makeEvent({
        type: "context.request.received",
        traceId: "trace-high-selectors",
        metadata: {
          selectorCount: 25,
          purpose: "reasoning",
          classificationCeiling: "INTERNAL",
        },
      }),
    ];
    registerAuditEventReader(vi.fn().mockResolvedValue(events));

    const report = await runDailyLeakScan(WINDOW_START, WINDOW_END, {
      highSelectorCountThreshold: 20,
    });

    expect(report.totalFindings).toBe(1);
    expect(report.findings[0].severity).toBe("medium");
    expect(report.findings[0].description).toContain("25");
  });

  it("检测非管理员请求 CONFIDENTIAL 越权（high 严重级别）", async () => {
    const events = [
      makeEvent({
        type: "context.request.received",
        traceId: "trace-unauthorized",
        metadata: {
          selectorCount: 1,
          classificationCeiling: "CONFIDENTIAL",
          actorRoles: ["VIEWER"],
          actorType: "user",
        },
      }),
    ];
    registerAuditEventReader(vi.fn().mockResolvedValue(events));

    const report = await runDailyLeakScan(WINDOW_START, WINDOW_END);

    expect(report.totalFindings).toBe(1);
    expect(report.findings[0].severity).toBe("high");
    expect(report.findings[0].description).toContain("越权");
  });

  it("管理员请求 CONFIDENTIAL 不触发越权告警", async () => {
    const events = [
      makeEvent({
        type: "context.request.received",
        traceId: "trace-admin",
        metadata: {
          selectorCount: 1,
          classificationCeiling: "CONFIDENTIAL",
          actorRoles: ["ADMIN"],
          actorType: "user",
        },
      }),
    ];
    registerAuditEventReader(vi.fn().mockResolvedValue(events));

    const report = await runDailyLeakScan(WINDOW_START, WINDOW_END);

    expect(report.totalFindings).toBe(0);
  });

  it("正常请求不产生 finding", async () => {
    const events = [
      makeEvent({
        type: "context.request.received",
        traceId: "trace-normal",
        metadata: {
          selectorCount: 2,
          classificationCeiling: "INTERNAL",
          actorRoles: ["VIEWER"],
        },
      }),
    ];
    registerAuditEventReader(vi.fn().mockResolvedValue(events));

    const report = await runDailyLeakScan(WINDOW_START, WINDOW_END);

    expect(report.totalFindings).toBe(0);
  });
});

describe("DailyLeakScanner 输出维度扫描", () => {
  it("检测 status=BLOCK + riskLevel=L4（critical 严重级别）", async () => {
    const events = [
      makeEvent({
        type: "output.dlp.violation",
        traceId: "trace-block-l4",
        metadata: {
          status: "BLOCK",
          riskLevel: "L4",
          findingCount: 3,
          findingIds: ["find-1", "find-2", "find-3"],
          contentLength: 500,
          contentHash: "abc123",
          circuitBreakerTripped: true,
        },
      }),
    ];
    registerAuditEventReader(vi.fn().mockResolvedValue(events));

    const report = await runDailyLeakScan(WINDOW_START, WINDOW_END);

    // status=BLOCK + riskLevel=L4 → critical
    // circuitBreakerTripped=true → critical
    // 共 2 个 finding
    expect(report.totalFindings).toBe(2);
    expect(report.bySeverity.critical).toBe(2);
    expect(report.byDimension.output).toBe(2);
  });

  it("检测 riskLevel=L4 但非 BLOCK（critical 严重级别）", async () => {
    const events = [
      makeEvent({
        type: "output.dlp.violation",
        traceId: "trace-l4-no-block",
        metadata: {
          status: "REDACT",
          riskLevel: "L4",
          findingCount: 1,
          circuitBreakerTripped: false,
        },
      }),
    ];
    registerAuditEventReader(vi.fn().mockResolvedValue(events));

    const report = await runDailyLeakScan(WINDOW_START, WINDOW_END);

    expect(report.totalFindings).toBe(1);
    expect(report.findings[0].severity).toBe("critical");
  });

  it("检测 findingCount 超过阈值（high 严重级别）", async () => {
    const events = [
      makeEvent({
        type: "output.dlp.violation",
        traceId: "trace-high-findings",
        metadata: {
          status: "REDACT",
          riskLevel: "L2",
          findingCount: 7,
          circuitBreakerTripped: false,
        },
      }),
    ];
    registerAuditEventReader(vi.fn().mockResolvedValue(events));

    const report = await runDailyLeakScan(WINDOW_START, WINDOW_END, {
      highFindingCountThreshold: 5,
    });

    expect(report.totalFindings).toBe(1);
    expect(report.findings[0].severity).toBe("high");
    expect(report.findings[0].description).toContain("7");
  });

  it("正常输出不产生 finding", async () => {
    const events = [
      makeEvent({
        type: "output.dlp.violation",
        traceId: "trace-normal-output",
        metadata: {
          status: "ALLOW",
          riskLevel: "L1",
          findingCount: 0,
          circuitBreakerTripped: false,
        },
      }),
    ];
    registerAuditEventReader(vi.fn().mockResolvedValue(events));

    const report = await runDailyLeakScan(WINDOW_START, WINDOW_END);

    expect(report.totalFindings).toBe(0);
  });
});

describe("DailyLeakScanner 审计元数据维度扫描", () => {
  it("检测 traceId=unknown 事件（medium 严重级别）", async () => {
    const events = [
      makeEvent({
        type: "context.capsule.expired",
        traceId: "unknown",
        metadata: {
          capsuleId: "cap-001",
        },
      }),
    ];
    registerAuditEventReader(vi.fn().mockResolvedValue(events));

    const report = await runDailyLeakScan(WINDOW_START, WINDOW_END);

    expect(report.totalFindings).toBe(1);
    expect(report.findings[0].dimension).toBe("audit_metadata");
    expect(report.findings[0].severity).toBe("medium");
    expect(report.findings[0].description).toContain("unattributed");
  });

  it("检测 traceId 缺失事件", async () => {
    const events = [
      makeEvent({
        type: "context.capsule.expired",
        traceId: "",
        metadata: {},
      }),
    ];
    registerAuditEventReader(vi.fn().mockResolvedValue(events));

    const report = await runDailyLeakScan(WINDOW_START, WINDOW_END);

    expect(report.totalFindings).toBe(1);
    expect(report.findings[0].traceId).toBe("(missing)");
  });

  it("检测 capsule Fail-Closed 触发（high 严重级别）", async () => {
    const events = [
      makeEvent({
        type: "context.capsule.built",
        traceId: "trace-failclosed",
        metadata: {
          capsuleId: "cap-empty-001",
          failClosedReason: "CIRCUIT_BREAKER_TRIPPED",
          policyVersion: "1.0.0",
        },
      }),
    ];
    registerAuditEventReader(vi.fn().mockResolvedValue(events));

    const report = await runDailyLeakScan(WINDOW_START, WINDOW_END);

    expect(report.totalFindings).toBe(1);
    expect(report.findings[0].severity).toBe("high");
    expect(report.findings[0].description).toContain("Fail-Closed");
  });

  it("检测 context.injection.blocked 事件（high 严重级别）", async () => {
    const events = [
      makeEvent({
        type: "context.injection.blocked",
        traceId: "trace-blocked",
        metadata: {
          feature: "chat-handler.injectContext",
          reason: "DLP_HIGH_CONFIDENCE_LEAK",
          trippedAt: "2026-07-17T10:00:00Z",
        },
      }),
    ];
    registerAuditEventReader(vi.fn().mockResolvedValue(events));

    const report = await runDailyLeakScan(WINDOW_START, WINDOW_END);

    expect(report.totalFindings).toBe(1);
    expect(report.findings[0].severity).toBe("high");
    expect(report.findings[0].description).toContain("DLP_HIGH_CONFIDENCE_LEAK");
  });
});

describe("DailyLeakScanner 聚合统计", () => {
  it("多维度多严重级别正确聚合", async () => {
    const events = [
      // prompt - high (forbiddenFieldHit)
      makeEvent({
        type: "context.request.received",
        traceId: "trace-1",
        metadata: {
          forbiddenFieldHit: "systemPrompt",
          rejected: true,
          selectorCount: 1,
        },
      }),
      // output - critical (BLOCK + L4)
      makeEvent({
        type: "output.dlp.violation",
        traceId: "trace-2",
        metadata: {
          status: "BLOCK",
          riskLevel: "L4",
          findingCount: 2,
          circuitBreakerTripped: false,
        },
      }),
      // audit_metadata - medium (traceId=unknown)
      makeEvent({
        type: "context.capsule.expired",
        traceId: "unknown",
        metadata: {},
      }),
      // audit_metadata - high (injection.blocked)
      makeEvent({
        type: "context.injection.blocked",
        traceId: "trace-4",
        metadata: {
          feature: "test",
          reason: "MANUAL_P0_DRILL",
          trippedAt: "2026-07-17T10:00:00Z",
        },
      }),
    ];
    registerAuditEventReader(vi.fn().mockResolvedValue(events));

    const report = await runDailyLeakScan(WINDOW_START, WINDOW_END);

    expect(report.totalEventsScanned).toBe(4);
    expect(report.totalFindings).toBe(4);
    expect(report.bySeverity).toEqual({
      critical: 1,
      high: 2,
      medium: 1,
      low: 0,
    });
    expect(report.byDimension).toEqual({
      prompt: 1,
      output: 1,
      audit_metadata: 2,
    });
  });
});

describe("DailyLeakScanner 异常处理", () => {
  it("reader 抛异常时返回 failed 状态", async () => {
    const mockReader: AuditEventReader = vi
      .fn()
      .mockRejectedValue(new Error("DB connection failed"));
    registerAuditEventReader(mockReader);

    const report = await runDailyLeakScan(WINDOW_START, WINDOW_END);

    expect(report.status).toBe("failed");
    expect(report.error).toContain("DB connection failed");
    expect(report.totalEventsScanned).toBe(0);
  });

  it("事件数超过阈值时截断", async () => {
    const manyEvents = Array.from({ length: 150 }, (_, i) =>
      makeEvent({
        traceId: `trace-${i}`,
        metadata: { selectorCount: 1 },
      }),
    );
    const mockReader: AuditEventReader = vi.fn().mockResolvedValue(manyEvents);
    registerAuditEventReader(mockReader);

    const report = await runDailyLeakScan(WINDOW_START, WINDOW_END, {
      maxEventsPerScan: 100,
    });

    expect(report.totalEventsScanned).toBe(100);
    expect(report.status).toBe("completed");
  });

  it("单个维度扫描异常不阻断其他维度", async () => {
    // 构造一个会导致 prompt 维度扫描异常的事件（metadata 为 null）
    const events = [
      {
        type: "context.request.received" as const,
        timestamp: "2026-07-17T10:00:00Z",
        traceId: "trace-bad",
        metadata: null as unknown as Record<string, unknown>,
      },
      makeEvent({
        type: "context.injection.blocked",
        traceId: "trace-good",
        metadata: {
          feature: "test",
          reason: "MANUAL_P0_DRILL",
          trippedAt: "2026-07-17T10:00:00Z",
        },
      }),
    ];
    registerAuditEventReader(vi.fn().mockResolvedValue(events));

    const report = await runDailyLeakScan(WINDOW_START, WINDOW_END);

    // prompt 维度可能抛异常（metadata null），但 audit_metadata 维度仍应扫描
    // 注：由于代码有 try/catch 保护，prompt 维度即使异常也不会阻断
    expect(report.status).toBe("completed");
    // 至少检测到 injection.blocked 事件
    const blockedFindings = report.findings.filter(
      (f) => f.eventType === "context.injection.blocked",
    );
    expect(blockedFindings.length).toBe(1);
  });
});

describe("DailyLeakScanner 报告元数据", () => {
  it("报告 ID 格式正确", async () => {
    registerAuditEventReader(vi.fn().mockResolvedValue([]));
    const report = await runDailyLeakScan(WINDOW_START, WINDOW_END);
    expect(report.reportId).toMatch(/^daily-scan-\d{8}-[a-z0-9]{6}$/);
  });

  it("扫描时间戳完整", async () => {
    registerAuditEventReader(vi.fn().mockResolvedValue([]));
    const report = await runDailyLeakScan(WINDOW_START, WINDOW_END);
    expect(report.scanStartedAt).toBeTruthy();
    expect(report.scanCompletedAt).toBeTruthy();
    expect(report.windowStart).toBe(WINDOW_START);
    expect(report.windowEnd).toBe(WINDOW_END);
  });

  it("空事件列表返回 completed 状态", async () => {
    registerAuditEventReader(vi.fn().mockResolvedValue([]));
    const report = await runDailyLeakScan(WINDOW_START, WINDOW_END);
    expect(report.status).toBe("completed");
    expect(report.totalEventsScanned).toBe(0);
    expect(report.totalFindings).toBe(0);
    expect(report.findings).toEqual([]);
  });
});
