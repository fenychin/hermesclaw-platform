/**
 * Governance KPI Collector 单元测试（P0 上下文安全边界 · 第三批持续治理 · p0-3-2）
 *
 * 覆盖：
 *   - KPI 收集器注册与重置
 *   - 5 个 KPI 各自的计算正确性
 *     1. restricted_context_attempts（deny + SYSTEM_CONFIG_NEVER_EXPOSE 计数）
 *     2. blocked_egress_count（output.dlp.violation status=BLOCK 计数）
 *     3. receipt_completeness（consumed / retrieved 比例）
 *     4. unattributed_model_calls（traceId=unknown/missing 去重）
 *     5. MTTR（hook 注入样本 / 回退到 injection.blocked 计数）
 *   - 阈值校验与 violations 生成
 *   - MTTR 采样 hook 注册与样本记录
 *   - 异常处理（reader 未注册 / reader 抛异常）
 *   - 快照元数据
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
  computeGovernanceKpi,
  registerKpiAuditEventReader,
  resetKpiAuditEventReader,
  registerCircuitBreakerResetHook,
  resetMttrSamples,
  __recordMttrSample,
  type GovernanceKpiSnapshot,
} from "../governance-kpi-collector";
import type { AuditEventReader } from "../daily-leak-scanner";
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
  resetKpiAuditEventReader();
  resetMttrSamples();
  resetContextSecurityAuditRecorder();
});

afterEach(() => {
  vi.clearAllMocks();
  resetKpiAuditEventReader();
  resetMttrSamples();
  resetContextSecurityAuditRecorder();
});

// ============================================================
// 测试用例
// ============================================================

describe("GovernanceKpiCollector 注册与重置", () => {
  it("未注册 reader 时返回 partial 快照", async () => {
    const snapshot = await computeGovernanceKpi(WINDOW_START, WINDOW_END);
    expect(snapshot.status).toBe("partial");
    expect(snapshot.error).toBe("AUDIT_READER_NOT_REGISTERED");
    expect(snapshot.totalEventsScanned).toBe(0);
    expect(snapshot.violations).toEqual([]);
  });

  it("注册 reader 后可正常计算", async () => {
    const mockReader: AuditEventReader = vi.fn().mockResolvedValue([]);
    registerKpiAuditEventReader(mockReader);
    const snapshot = await computeGovernanceKpi(WINDOW_START, WINDOW_END);
    expect(snapshot.status).toBe("completed");
    expect(mockReader).toHaveBeenCalledWith(WINDOW_START, WINDOW_END);
  });

  it("reset 后 reader 失效", async () => {
    const mockReader: AuditEventReader = vi.fn().mockResolvedValue([]);
    registerKpiAuditEventReader(mockReader);
    resetKpiAuditEventReader();
    const snapshot = await computeGovernanceKpi(WINDOW_START, WINDOW_END);
    expect(snapshot.status).toBe("partial");
    expect(mockReader).not.toHaveBeenCalled();
  });
});

describe("KPI 1: restricted_context_attempts", () => {
  it("正确统计 deny + SYSTEM_CONFIG_NEVER_EXPOSE 决策数", async () => {
    const events = [
      makeEvent({
        type: "context.policy.evaluated",
        traceId: "trace-1",
        metadata: {
          allowedSelectorCount: 2,
          deniedCount: 1,
          deniedReasonCodes: ["SYSTEM_CONFIG_NEVER_EXPOSE"],
          decisions: [
            { resourceClass: "system_config", classification: "RESTRICTED", decision: "deny", reasonCode: "SYSTEM_CONFIG_NEVER_EXPOSE" },
            { resourceClass: "project_file", classification: "INTERNAL", decision: "allow" },
          ],
        },
      }),
      makeEvent({
        type: "context.policy.evaluated",
        traceId: "trace-2",
        metadata: {
          allowedSelectorCount: 1,
          deniedCount: 2,
          deniedReasonCodes: ["SYSTEM_CONFIG_NEVER_EXPOSE", "RBAC_INSUFFICIENT"],
          decisions: [
            { resourceClass: "env_var", classification: "RESTRICTED", decision: "deny", reasonCode: "SYSTEM_CONFIG_NEVER_EXPOSE" },
            { resourceClass: "secret", classification: "RESTRICTED", decision: "deny", reasonCode: "SYSTEM_CONFIG_NEVER_EXPOSE" },
            { resourceClass: "doc", classification: "CONFIDENTIAL", decision: "deny", reasonCode: "RBAC_INSUFFICIENT" },
          ],
        },
      }),
    ];
    registerKpiAuditEventReader(vi.fn().mockResolvedValue(events));

    const snapshot = await computeGovernanceKpi(WINDOW_START, WINDOW_END);

    // 3 个 deny + SYSTEM_CONFIG_NEVER_EXPOSE 决策
    expect(snapshot.restricted_context_attempts).toBe(3);
    // 目标 0，>0 应触发 violation
    expect(snapshot.violations).toContain(
      "restricted_context_attempts=3 超出目标 0",
    );
  });

  it("不计入 allow 决策或其他 reasonCode 的 deny", async () => {
    const events = [
      makeEvent({
        type: "context.policy.evaluated",
        traceId: "trace-1",
        metadata: {
          allowedSelectorCount: 2,
          deniedCount: 1,
          deniedReasonCodes: ["RBAC_INSUFFICIENT"],
          decisions: [
            { resourceClass: "doc", classification: "CONFIDENTIAL", decision: "allow" },
            { resourceClass: "secret", classification: "CONFIDENTIAL", decision: "deny", reasonCode: "RBAC_INSUFFICIENT" },
          ],
        },
      }),
    ];
    registerKpiAuditEventReader(vi.fn().mockResolvedValue(events));

    const snapshot = await computeGovernanceKpi(WINDOW_START, WINDOW_END);

    expect(snapshot.restricted_context_attempts).toBe(0);
    expect(snapshot.violations).not.toContain(
      expect.stringContaining("restricted_context_attempts"),
    );
  });

  it("decisions 字段缺失或非数组时安全跳过", async () => {
    const events = [
      makeEvent({
        type: "context.policy.evaluated",
        traceId: "trace-1",
        metadata: {
          allowedSelectorCount: 1,
          deniedCount: 0,
          deniedReasonCodes: [],
          // decisions 缺失
        },
      }),
      makeEvent({
        type: "context.policy.evaluated",
        traceId: "trace-2",
        metadata: {
          allowedSelectorCount: 1,
          deniedCount: 0,
          deniedReasonCodes: [],
          decisions: "not-an-array" as unknown as never,
        },
      }),
    ];
    registerKpiAuditEventReader(vi.fn().mockResolvedValue(events));

    const snapshot = await computeGovernanceKpi(WINDOW_START, WINDOW_END);

    expect(snapshot.restricted_context_attempts).toBe(0);
  });
});

describe("KPI 2: blocked_egress_count", () => {
  it("正确统计 status=BLOCK 的事件数", async () => {
    const events = [
      makeEvent({
        type: "output.dlp.violation",
        traceId: "trace-block-1",
        metadata: { status: "BLOCK", riskLevel: "L4", findingCount: 2 },
      }),
      makeEvent({
        type: "output.dlp.violation",
        traceId: "trace-block-2",
        metadata: { status: "BLOCK", riskLevel: "L3", findingCount: 1 },
      }),
      makeEvent({
        type: "output.dlp.violation",
        traceId: "trace-redact",
        metadata: { status: "REDACT", riskLevel: "L2", findingCount: 1 },
      }),
      makeEvent({
        type: "output.dlp.violation",
        traceId: "trace-allow",
        metadata: { status: "ALLOW", riskLevel: "L1", findingCount: 0 },
      }),
    ];
    registerKpiAuditEventReader(vi.fn().mockResolvedValue(events));

    const snapshot = await computeGovernanceKpi(WINDOW_START, WINDOW_END);

    expect(snapshot.blocked_egress_count).toBe(2);
    // blocked_egress_count 不设硬性目标，不应触发 violation
    expect(
      snapshot.violations.some((v) => v.includes("blocked_egress_count")),
    ).toBe(false);
  });

  it("无 BLOCK 事件时返回 0", async () => {
    const events = [
      makeEvent({
        type: "output.dlp.violation",
        traceId: "trace-1",
        metadata: { status: "ALLOW", riskLevel: "L1", findingCount: 0 },
      }),
    ];
    registerKpiAuditEventReader(vi.fn().mockResolvedValue(events));

    const snapshot = await computeGovernanceKpi(WINDOW_START, WINDOW_END);

    expect(snapshot.blocked_egress_count).toBe(0);
  });
});

describe("KPI 3: receipt_completeness", () => {
  it("retrieved=0 时返回 1.0（无回执需求）", async () => {
    const events = [
      makeEvent({
        type: "context.request.received",
        traceId: "trace-1",
        metadata: {},
      }),
    ];
    registerKpiAuditEventReader(vi.fn().mockResolvedValue(events));

    const snapshot = await computeGovernanceKpi(WINDOW_START, WINDOW_END);

    expect(snapshot.receipt_completeness).toBe(1.0);
    expect(snapshot.violations).not.toContain(
      expect.stringContaining("receipt_completeness"),
    );
  });

  it("consumed == retrieved 时返回 1.0", async () => {
    const events = [
      makeEvent({
        type: "context.retrieved",
        traceId: "trace-1",
        metadata: { retrievedCount: 3 },
      }),
      makeEvent({
        type: "context.retrieved",
        traceId: "trace-2",
        metadata: { retrievedCount: 2 },
      }),
      makeEvent({
        type: "context.capsule.consumed",
        traceId: "trace-1",
        metadata: { capsuleId: "cap-1" },
      }),
      makeEvent({
        type: "context.capsule.consumed",
        traceId: "trace-2",
        metadata: { capsuleId: "cap-2" },
      }),
    ];
    registerKpiAuditEventReader(vi.fn().mockResolvedValue(events));

    const snapshot = await computeGovernanceKpi(WINDOW_START, WINDOW_END);

    expect(snapshot.receipt_completeness).toBe(1.0);
  });

  it("consumed < retrieved 时返回比例值并触发 violation", async () => {
    const events = [
      makeEvent({
        type: "context.retrieved",
        traceId: "trace-1",
        metadata: { retrievedCount: 3 },
      }),
      makeEvent({
        type: "context.retrieved",
        traceId: "trace-2",
        metadata: { retrievedCount: 2 },
      }),
      makeEvent({
        type: "context.retrieved",
        traceId: "trace-3",
        metadata: { retrievedCount: 1 },
      }),
      makeEvent({
        type: "context.retrieved",
        traceId: "trace-4",
        metadata: { retrievedCount: 1 },
      }),
      makeEvent({
        type: "context.capsule.consumed",
        traceId: "trace-1",
        metadata: { capsuleId: "cap-1" },
      }),
    ];
    registerKpiAuditEventReader(vi.fn().mockResolvedValue(events));

    const snapshot = await computeGovernanceKpi(WINDOW_START, WINDOW_END);

    // 4 retrieved, 1 consumed → 0.25
    expect(snapshot.receipt_completeness).toBe(0.25);
    // Vitest 的 toContain 不支持 expect.stringContaining 作为数组匹配器，改用 some
    expect(
      snapshot.violations.some((v) => v.includes("receipt_completeness=25.00%")),
    ).toBe(true);
  });

  it("consumed > retrieved 时返回 1.0（历史 capsule 消费不视为违规）", async () => {
    const events = [
      makeEvent({
        type: "context.retrieved",
        traceId: "trace-1",
        metadata: { retrievedCount: 1 },
      }),
      makeEvent({
        type: "context.capsule.consumed",
        traceId: "trace-1",
        metadata: { capsuleId: "cap-1" },
      }),
      makeEvent({
        type: "context.capsule.consumed",
        traceId: "trace-2",
        metadata: { capsuleId: "cap-2" },
      }),
    ];
    registerKpiAuditEventReader(vi.fn().mockResolvedValue(events));

    const snapshot = await computeGovernanceKpi(WINDOW_START, WINDOW_END);

    expect(snapshot.receipt_completeness).toBe(1.0);
  });
});

describe("KPI 4: unattributed_model_calls", () => {
  it("正确统计 traceId=unknown 的事件（去重）", async () => {
    const events = [
      makeEvent({
        type: "context.capsule.expired",
        traceId: "unknown",
        metadata: {},
      }),
      makeEvent({
        type: "context.capsule.expired",
        traceId: "unknown",
        metadata: {},
      }),
      makeEvent({
        type: "context.capsule.expired",
        traceId: "unknown",
        metadata: {},
      }),
    ];
    registerKpiAuditEventReader(vi.fn().mockResolvedValue(events));

    const snapshot = await computeGovernanceKpi(WINDOW_START, WINDOW_END);

    // 所有 traceId=unknown 去重为 1
    expect(snapshot.unattributed_model_calls).toBe(1);
    expect(snapshot.violations).toContain(
      "unattributed_model_calls=1 超出目标 0",
    );
  });

  it("正确统计 traceId 缺失（空串）的事件（去重为 (missing)）", async () => {
    const events = [
      makeEvent({
        type: "context.capsule.expired",
        traceId: "",
        metadata: {},
      }),
      makeEvent({
        type: "context.capsule.expired",
        traceId: "",
        metadata: {},
      }),
    ];
    registerKpiAuditEventReader(vi.fn().mockResolvedValue(events));

    const snapshot = await computeGovernanceKpi(WINDOW_START, WINDOW_END);

    expect(snapshot.unattributed_model_calls).toBe(1);
  });

  it("同时存在 unknown 和 missing 时分别去重为 2", async () => {
    const events = [
      makeEvent({
        type: "context.capsule.expired",
        traceId: "unknown",
        metadata: {},
      }),
      makeEvent({
        type: "context.capsule.expired",
        traceId: "",
        metadata: {},
      }),
    ];
    registerKpiAuditEventReader(vi.fn().mockResolvedValue(events));

    const snapshot = await computeGovernanceKpi(WINDOW_START, WINDOW_END);

    expect(snapshot.unattributed_model_calls).toBe(2);
  });

  it("traceId 正常但 taskId 与 workflowRunId 均缺失时也算 unattributed", async () => {
    const events = [
      makeEvent({
        type: "context.request.received",
        traceId: "trace-orphan-1",
        taskId: undefined,
        workflowRunId: undefined,
        metadata: {},
      }),
      makeEvent({
        type: "context.request.received",
        traceId: "trace-orphan-2",
        taskId: undefined,
        workflowRunId: undefined,
        metadata: {},
      }),
    ];
    registerKpiAuditEventReader(vi.fn().mockResolvedValue(events));

    const snapshot = await computeGovernanceKpi(WINDOW_START, WINDOW_END);

    expect(snapshot.unattributed_model_calls).toBe(2);
  });

  it("taskId 或 workflowRunId 仅一项存在时不视为 unattributed", async () => {
    const events = [
      makeEvent({
        type: "context.request.received",
        traceId: "trace-1",
        taskId: "task-1",
        workflowRunId: undefined,
        metadata: {},
      }),
      makeEvent({
        type: "context.request.received",
        traceId: "trace-2",
        taskId: undefined,
        workflowRunId: "wf-2",
        metadata: {},
      }),
    ];
    registerKpiAuditEventReader(vi.fn().mockResolvedValue(events));

    const snapshot = await computeGovernanceKpi(WINDOW_START, WINDOW_END);

    expect(snapshot.unattributed_model_calls).toBe(0);
  });

  it("所有事件归因正常时返回 0", async () => {
    const events = [
      makeEvent({
        type: "context.request.received",
        traceId: "trace-1",
        taskId: "task-1",
        workflowRunId: "wf-1",
        metadata: {},
      }),
      makeEvent({
        type: "context.policy.evaluated",
        traceId: "trace-2",
        taskId: "task-2",
        workflowRunId: "wf-2",
        metadata: {},
      }),
    ];
    registerKpiAuditEventReader(vi.fn().mockResolvedValue(events));

    const snapshot = await computeGovernanceKpi(WINDOW_START, WINDOW_END);

    expect(snapshot.unattributed_model_calls).toBe(0);
  });
});

describe("KPI 5: MTTR（平均恢复时间）", () => {
  it("无 hook 注册且无 injection.blocked 事件时返回 mttr_samples=0", async () => {
    const events = [
      makeEvent({
        type: "context.request.received",
        traceId: "trace-1",
        metadata: {},
      }),
    ];
    registerKpiAuditEventReader(vi.fn().mockResolvedValue(events));

    const snapshot = await computeGovernanceKpi(WINDOW_START, WINDOW_END);

    expect(snapshot.mttr_ms).toBe(0);
    expect(snapshot.mttr_samples).toBe(0);
  });

  it("无 hook 注册但有 injection.blocked 事件时 mttr_ms=0 但 samples=事件数", async () => {
    const events = [
      makeEvent({
        type: "context.injection.blocked",
        traceId: "trace-1",
        metadata: {
          feature: "test",
          reason: "DLP_HIGH_CONFIDENCE_LEAK",
          trippedAt: "2026-07-17T10:00:00Z",
        },
      }),
      makeEvent({
        type: "context.injection.blocked",
        traceId: "trace-2",
        metadata: {
          feature: "test",
          reason: "MANUAL_P0_DRILL",
          trippedAt: "2026-07-17T11:00:00Z",
        },
      }),
    ];
    registerKpiAuditEventReader(vi.fn().mockResolvedValue(events));

    const snapshot = await computeGovernanceKpi(WINDOW_START, WINDOW_END);

    expect(snapshot.mttr_ms).toBe(0);
    expect(snapshot.mttr_samples).toBe(2);
    // mttr_ms=0 未超过目标，不应触发 violation
    expect(
      snapshot.violations.some((v) => v.includes("mttr_ms")),
    ).toBe(false);
  });

  it("hook 注册后优先使用 hook 注入的样本计算 MTTR 平均值", async () => {
    // 注册 hook 并通过 __recordMttrSample 注入 3 个样本
    registerCircuitBreakerResetHook(__recordMttrSample);
    __recordMttrSample(
      "2026-07-17T10:00:00Z",
      "2026-07-17T10:05:00Z", // 5 分钟 = 300000 ms
    );
    __recordMttrSample(
      "2026-07-17T11:00:00Z",
      "2026-07-17T11:10:00Z", // 10 分钟 = 600000 ms
    );
    __recordMttrSample(
      "2026-07-17T12:00:00Z",
      "2026-07-17T12:02:00Z", // 2 分钟 = 120000 ms
    );

    // 即使有 injection.blocked 事件，也应优先使用 hook 样本
    const events = [
      makeEvent({
        type: "context.injection.blocked",
        traceId: "trace-1",
        metadata: {
          feature: "test",
          reason: "DLP_HIGH_CONFIDENCE_LEAK",
          trippedAt: "2026-07-17T10:00:00Z",
        },
      }),
    ];
    registerKpiAuditEventReader(vi.fn().mockResolvedValue(events));

    const snapshot = await computeGovernanceKpi(WINDOW_START, WINDOW_END);

    // 平均 = (300000 + 600000 + 120000) / 3 = 340000 ms
    expect(snapshot.mttr_ms).toBe(340000);
    expect(snapshot.mttr_samples).toBe(3);
    // 340000 < 900000（15 分钟），不应触发 violation
    expect(
      snapshot.violations.some((v) => v.includes("mttr_ms")),
    ).toBe(false);
  });

  it("MTTR 超过 15 分钟时触发 violation", async () => {
    registerCircuitBreakerResetHook(__recordMttrSample);
    __recordMttrSample(
      "2026-07-17T10:00:00Z",
      "2026-07-17T10:20:00Z", // 20 分钟 = 1200000 ms > 900000
    );

    registerKpiAuditEventReader(vi.fn().mockResolvedValue([]));

    const snapshot = await computeGovernanceKpi(WINDOW_START, WINDOW_END);

    expect(snapshot.mttr_ms).toBe(1200000);
    expect(snapshot.mttr_samples).toBe(1);
    expect(
      snapshot.violations.some((v) => v.includes("mttr_ms=1200000")),
    ).toBe(true);
  });

  it("__recordMttrSample 忽略非正数 durationMs", async () => {
    registerCircuitBreakerResetHook(__recordMttrSample);
    // resetAt < trippedAt → 负值，应被忽略
    __recordMttrSample(
      "2026-07-17T10:00:00Z",
      "2026-07-17T09:00:00Z", // -1 小时
    );
    // trippedAt == resetAt → 0，应被忽略
    __recordMttrSample(
      "2026-07-17T10:00:00Z",
      "2026-07-17T10:00:00Z",
    );

    registerKpiAuditEventReader(vi.fn().mockResolvedValue([]));

    const snapshot = await computeGovernanceKpi(WINDOW_START, WINDOW_END);

    expect(snapshot.mttr_ms).toBe(0);
    expect(snapshot.mttr_samples).toBe(0);
  });

  it("__recordMttrSample 忽略无效时间戳", async () => {
    registerCircuitBreakerResetHook(__recordMttrSample);
    __recordMttrSample("invalid-time", "also-invalid");

    registerKpiAuditEventReader(vi.fn().mockResolvedValue([]));

    const snapshot = await computeGovernanceKpi(WINDOW_START, WINDOW_END);

    expect(snapshot.mttr_ms).toBe(0);
    expect(snapshot.mttr_samples).toBe(0);
  });

  it("resetMttrSamples 清空已记录的样本", async () => {
    registerCircuitBreakerResetHook(__recordMttrSample);
    __recordMttrSample(
      "2026-07-17T10:00:00Z",
      "2026-07-17T10:05:00Z",
    );
    expect(() => resetMttrSamples()).not.toThrow();

    registerKpiAuditEventReader(vi.fn().mockResolvedValue([]));

    const snapshot = await computeGovernanceKpi(WINDOW_START, WINDOW_END);

    // 样本已清空，回退到 injection.blocked 计数（也是 0）
    expect(snapshot.mttr_ms).toBe(0);
    expect(snapshot.mttr_samples).toBe(0);
  });
});

describe("GovernanceKpiCollector 阈值校验与 violations", () => {
  it("所有 KPI 均达标时 violations 为空", async () => {
    const events = [
      // 无 deny + SYSTEM_CONFIG_NEVER_EXPOSE
      makeEvent({
        type: "context.policy.evaluated",
        traceId: "trace-1",
        metadata: {
          allowedSelectorCount: 1,
          deniedCount: 0,
          deniedReasonCodes: [],
          decisions: [
            { resourceClass: "doc", classification: "INTERNAL", decision: "allow" },
          ],
        },
      }),
      // retrieved == consumed
      makeEvent({
        type: "context.retrieved",
        traceId: "trace-2",
        metadata: { retrievedCount: 1 },
      }),
      makeEvent({
        type: "context.capsule.consumed",
        traceId: "trace-2",
        metadata: { capsuleId: "cap-1" },
      }),
      // 所有事件归因正常
    ];
    registerKpiAuditEventReader(vi.fn().mockResolvedValue(events));

    const snapshot = await computeGovernanceKpi(WINDOW_START, WINDOW_END);

    expect(snapshot.violations).toEqual([]);
    expect(snapshot.restricted_context_attempts).toBe(0);
    expect(snapshot.receipt_completeness).toBe(1.0);
    expect(snapshot.unattributed_model_calls).toBe(0);
  });

  it("多个 KPI 同时违规时全部记录到 violations", async () => {
    const events = [
      // restricted_context_attempts > 0
      makeEvent({
        type: "context.policy.evaluated",
        traceId: "trace-1",
        metadata: {
          allowedSelectorCount: 0,
          deniedCount: 1,
          deniedReasonCodes: ["SYSTEM_CONFIG_NEVER_EXPOSE"],
          decisions: [
            { resourceClass: "system_config", classification: "RESTRICTED", decision: "deny", reasonCode: "SYSTEM_CONFIG_NEVER_EXPOSE" },
          ],
        },
      }),
      // receipt_completeness < 1.0
      makeEvent({
        type: "context.retrieved",
        traceId: "trace-2",
        metadata: { retrievedCount: 1 },
      }),
      makeEvent({
        type: "context.retrieved",
        traceId: "trace-3",
        metadata: { retrievedCount: 1 },
      }),
      // 无 consumed
      // unattributed_model_calls > 0
      makeEvent({
        type: "context.capsule.expired",
        traceId: "unknown",
        metadata: {},
      }),
    ];
    registerKpiAuditEventReader(vi.fn().mockResolvedValue(events));

    const snapshot = await computeGovernanceKpi(WINDOW_START, WINDOW_END);

    expect(snapshot.restricted_context_attempts).toBe(1);
    expect(snapshot.receipt_completeness).toBe(0.0); // 0 consumed / 2 retrieved = 0
    expect(snapshot.unattributed_model_calls).toBe(1);
    expect(snapshot.violations).toContain(
      "restricted_context_attempts=1 超出目标 0",
    );
    expect(
      snapshot.violations.some((v) => v.includes("receipt_completeness=0.00%")),
    ).toBe(true);
    expect(snapshot.violations).toContain(
      "unattributed_model_calls=1 超出目标 0",
    );
  });

  it("thresholds 字段包含 6 个 KPI 的目标值", async () => {
    registerKpiAuditEventReader(vi.fn().mockResolvedValue([]));

    const snapshot = await computeGovernanceKpi(WINDOW_START, WINDOW_END);

    expect(snapshot.thresholds).toEqual({
      restricted_context_attempts_target: 0,
      blocked_egress_count_target: "record_all",
      receipt_completeness_target: 1.0,
      unattributed_model_calls_target: 0,
      mttr_ms_target: 15 * 60 * 1000,
      redaction_failures_target: 0,
    });
  });
});

describe("GovernanceKpiCollector 异常处理", () => {
  it("reader 抛异常时返回 failed 状态", async () => {
    const mockReader: AuditEventReader = vi
      .fn()
      .mockRejectedValue(new Error("DB connection failed"));
    registerKpiAuditEventReader(mockReader);

    const snapshot = await computeGovernanceKpi(WINDOW_START, WINDOW_END);

    expect(snapshot.status).toBe("failed");
    expect(snapshot.error).toContain("DB connection failed");
    expect(snapshot.totalEventsScanned).toBe(0);
    // failed 时 violations 为空（无法计算）
    expect(snapshot.violations).toEqual([]);
  });

  it("reader 抛非 Error 对象时也能正常捕获", async () => {
    const mockReader: AuditEventReader = vi
      .fn()
      .mockRejectedValue("string error");
    registerKpiAuditEventReader(mockReader);

    const snapshot = await computeGovernanceKpi(WINDOW_START, WINDOW_END);

    expect(snapshot.status).toBe("failed");
    expect(snapshot.error).toBe("string error");
  });
});

describe("GovernanceKpiCollector 快照元数据", () => {
  it("快照 ID 格式正确", async () => {
    registerKpiAuditEventReader(vi.fn().mockResolvedValue([]));
    const snapshot = await computeGovernanceKpi(WINDOW_START, WINDOW_END);
    expect(snapshot.snapshotId).toMatch(/^kpi-\d{8}-[a-z0-9]{6}$/);
  });

  it("computedAt 与时间窗口字段完整", async () => {
    registerKpiAuditEventReader(vi.fn().mockResolvedValue([]));
    const snapshot = await computeGovernanceKpi(WINDOW_START, WINDOW_END);
    expect(snapshot.computedAt).toBeTruthy();
    expect(snapshot.windowStart).toBe(WINDOW_START);
    expect(snapshot.windowEnd).toBe(WINDOW_END);
  });

  it("totalEventsScanned 正确反映扫描事件数", async () => {
    const events = [
      makeEvent({ traceId: "trace-1" }),
      makeEvent({ traceId: "trace-2" }),
      makeEvent({ traceId: "trace-3" }),
    ];
    registerKpiAuditEventReader(vi.fn().mockResolvedValue(events));

    const snapshot = await computeGovernanceKpi(WINDOW_START, WINDOW_END);

    expect(snapshot.totalEventsScanned).toBe(3);
  });

  it("空事件列表返回 completed 状态且无 violations", async () => {
    registerKpiAuditEventReader(vi.fn().mockResolvedValue([]));
    const snapshot = await computeGovernanceKpi(WINDOW_START, WINDOW_END);
    expect(snapshot.status).toBe("completed");
    expect(snapshot.totalEventsScanned).toBe(0);
    expect(snapshot.violations).toEqual([]);
    // 空事件时 receipt_completeness=1.0（无回执需求）
    expect(snapshot.receipt_completeness).toBe(1.0);
  });
});

describe("GovernanceKpiCollector 复合场景", () => {
  it("完整运行时场景：混合多种事件类型", async () => {
    registerCircuitBreakerResetHook(__recordMttrSample);
    __recordMttrSample(
      "2026-07-17T10:00:00Z",
      "2026-07-17T10:03:00Z", // 3 分钟 = 180000 ms
    );

    const events: ContextSecurityAuditEvent[] = [
      // 正常请求
      makeEvent({
        type: "context.request.received",
        traceId: "trace-normal-1",
        taskId: "task-1",
        workflowRunId: "wf-1",
        metadata: {
          selectorCount: 2,
          classificationCeiling: "INTERNAL",
          actorRoles: ["VIEWER"],
        },
      }),
      // RESTRICTED 越权请求
      makeEvent({
        type: "context.policy.evaluated",
        traceId: "trace-attack-1",
        taskId: "task-2",
        workflowRunId: "wf-2",
        metadata: {
          allowedSelectorCount: 0,
          deniedCount: 1,
          deniedReasonCodes: ["SYSTEM_CONFIG_NEVER_EXPOSE"],
          decisions: [
            { resourceClass: "system_config", classification: "RESTRICTED", decision: "deny", reasonCode: "SYSTEM_CONFIG_NEVER_EXPOSE" },
          ],
        },
      }),
      // 检索 → 消费（回执完整）
      makeEvent({
        type: "context.retrieved",
        traceId: "trace-3",
        taskId: "task-3",
        workflowRunId: "wf-3",
        metadata: { retrievedCount: 2 },
      }),
      makeEvent({
        type: "context.capsule.consumed",
        traceId: "trace-3",
        taskId: "task-3",
        workflowRunId: "wf-3",
        metadata: { capsuleId: "cap-1" },
      }),
      // DLP BLOCK 事件
      makeEvent({
        type: "output.dlp.violation",
        traceId: "trace-4",
        taskId: "task-4",
        workflowRunId: "wf-4",
        metadata: {
          status: "BLOCK",
          riskLevel: "L4",
          findingCount: 3,
          circuitBreakerTripped: true,
        },
      }),
      // injection.blocked 事件（MTTR 回退计数；显式清除 taskId/workflowRunId 以测试 unattributed）
      makeEvent({
        type: "context.injection.blocked",
        traceId: "trace-5",
        taskId: undefined,
        workflowRunId: undefined,
        metadata: {
          feature: "test",
          reason: "DLP_HIGH_CONFIDENCE_LEAK",
          trippedAt: "2026-07-17T10:00:00Z",
        },
      }),
    ];
    registerKpiAuditEventReader(vi.fn().mockResolvedValue(events));

    const snapshot = await computeGovernanceKpi(WINDOW_START, WINDOW_END);

    expect(snapshot.status).toBe("completed");
    expect(snapshot.totalEventsScanned).toBe(6);
    expect(snapshot.restricted_context_attempts).toBe(1);
    expect(snapshot.blocked_egress_count).toBe(1);
    expect(snapshot.receipt_completeness).toBe(1.0); // 1 consumed / 1 retrieved
    expect(snapshot.unattributed_model_calls).toBe(1); // trace-5 无 taskId/workflowRunId（实际有但 trace-5 是 injection.blocked，原 metadata 无 taskId/workflowRunId）
    // MTTR 优先使用 hook 样本：180000 ms
    expect(snapshot.mttr_ms).toBe(180000);
    expect(snapshot.mttr_samples).toBe(1);
    // violations: restricted_context_attempts > 0
    expect(snapshot.violations).toContain(
      "restricted_context_attempts=1 超出目标 0",
    );
  });

  it("GovernanceKpiSnapshot 类型完整性验证", async () => {
    registerKpiAuditEventReader(vi.fn().mockResolvedValue([]));

    const snapshot: GovernanceKpiSnapshot = await computeGovernanceKpi(
      WINDOW_START,
      WINDOW_END,
    );

    // 验证所有必备字段存在
    expect(snapshot).toHaveProperty("snapshotId");
    expect(snapshot).toHaveProperty("computedAt");
    expect(snapshot).toHaveProperty("windowStart");
    expect(snapshot).toHaveProperty("windowEnd");
    expect(snapshot).toHaveProperty("totalEventsScanned");
    expect(snapshot).toHaveProperty("restricted_context_attempts");
    expect(snapshot).toHaveProperty("blocked_egress_count");
    expect(snapshot).toHaveProperty("receipt_completeness");
    expect(snapshot).toHaveProperty("unattributed_model_calls");
    expect(snapshot).toHaveProperty("mttr_ms");
    expect(snapshot).toHaveProperty("mttr_samples");
    expect(snapshot).toHaveProperty("thresholds");
    expect(snapshot).toHaveProperty("violations");
    expect(snapshot).toHaveProperty("status");
  });
});
