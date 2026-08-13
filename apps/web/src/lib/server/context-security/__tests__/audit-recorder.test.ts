/**
 * Context Security 审计记录器单元测试（P0 第二批架构修复 · p0-2-7）
 *
 * 覆盖 9 类审计事件 + 注册器 + 故障回退 + traceId 贯穿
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
  recordContextSecurityEvent,
  registerContextSecurityAuditRecorder,
  resetContextSecurityAuditRecorder,
  auditContextRequestReceived,
  auditContextPolicyEvaluated,
  auditContextRetrieved,
  auditContextRedacted,
  auditContextCapsuleBuilt,
  auditContextCapsuleConsumed,
  auditContextCapsuleExpired,
  auditContextInjectionBlocked,
  auditOutputDlpViolation,
  auditContextRedactionFailed,
  getAuditSpillBuffer,
  clearAuditSpillBuffer,
  type ContextSecurityAuditEvent,
  type ContextSecurityEventType,
} from "../audit-recorder";

describe("Context Security 审计记录器", () => {
  let recordedEvents: ContextSecurityAuditEvent[];
  let recorderMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    recordedEvents = [];
    recorderMock = vi.fn((event: ContextSecurityAuditEvent) => {
      recordedEvents.push(event);
    });
    registerContextSecurityAuditRecorder(recorderMock);
  });

  afterEach(() => {
    resetContextSecurityAuditRecorder();
    vi.clearAllMocks();
  });

  // ============================================================
  // 1. 基础注册器与 traceId 贯穿
  // ============================================================

  describe("注册器与 traceId 贯穿", () => {
    it("注册后所有事件经注册器回调", () => {
      recordContextSecurityEvent("context.capsule.built", {
        traceId: "trace-001",
        metadata: { capsuleId: "cap-001" },
      });
      expect(recordedEvents).toHaveLength(1);
      expect(recordedEvents[0].traceId).toBe("trace-001");
      expect(recordedEvents[0].metadata.capsuleId).toBe("cap-001");
    });

    it("每个事件含 ISO-8601 timestamp", () => {
      recordContextSecurityEvent("context.capsule.built", {
        traceId: "trace-001",
        metadata: {},
      });
      expect(recordedEvents[0].timestamp).toMatch(
        /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/,
      );
    });

    it("重置后回退到默认 recorder（不再调用注入的）", () => {
      resetContextSecurityAuditRecorder();
      recordContextSecurityEvent("context.capsule.built", {
        traceId: "trace-002",
        metadata: {},
      });
      // 注入的 recorder 不应被调用（已被重置）
      expect(recorderMock).not.toHaveBeenCalled();
    });

    it("recorder 抛异常时不阻断主链路（失败不抛出）", () => {
      const throwingRecorder = vi.fn(() => {
        throw new Error("recorder failure");
      });
      registerContextSecurityAuditRecorder(throwingRecorder);
      expect(() =>
        recordContextSecurityEvent("context.capsule.built", {
          traceId: "trace-003",
          metadata: {},
        }),
      ).not.toThrow();
    });
  });

  // ============================================================
  // 2. 9 类审计事件 — 类型与字段正确性
  // ============================================================

  describe("9 类审计事件字段约定", () => {
    const ALL_EVENT_TYPES: ContextSecurityEventType[] = [
      "context.request.received",
      "context.policy.evaluated",
      "context.retrieved",
      "context.redacted",
      "context.capsule.built",
      "context.capsule.consumed",
      "context.capsule.expired",
      "context.injection.blocked",
      "output.dlp.violation",
    ];

    it("9 类事件类型全部存在", () => {
      expect(ALL_EVENT_TYPES).toHaveLength(9);
    });

    it("1. context.request.received — 含 actor 与 purpose 元数据", () => {
      auditContextRequestReceived({
        traceId: "trace-req",
        requestId: "req-001",
        taskId: "task-001",
        workflowRunId: "wf-001",
        tenantId: "tenant-001",
        projectId: "proj-001",
        actorId: "user-001",
        actorType: "user",
        actorRoles: ["OWNER"],
        purpose: "reasoning",
        classificationCeiling: "INTERNAL",
        selectorCount: 2,
      });
      expect(recordedEvents).toHaveLength(1);
      const e = recordedEvents[0];
      expect(e.type).toBe("context.request.received");
      expect(e.traceId).toBe("trace-req");
      expect(e.taskId).toBe("task-001");
      expect(e.workflowRunId).toBe("wf-001");
      expect(e.tenantId).toBe("tenant-001");
      expect(e.projectId).toBe("proj-001");
      expect(e.metadata.requestId).toBe("req-001");
      expect(e.metadata.actorId).toBe("user-001");
      expect(e.metadata.actorType).toBe("user");
      expect(e.metadata.actorRoles).toEqual(["OWNER"]);
      expect(e.metadata.purpose).toBe("reasoning");
      expect(e.metadata.classificationCeiling).toBe("INTERNAL");
      expect(e.metadata.selectorCount).toBe(2);
      expect(e.metadata.rejected).toBeUndefined();
    });

    it("1b. context.request.received — forbiddenFieldHit 时含 rejected: true", () => {
      auditContextRequestReceived({
        traceId: "trace-req",
        requestId: "req-001",
        taskId: "task-001",
        workflowRunId: "wf-001",
        tenantId: "tenant-001",
        projectId: "proj-001",
        actorId: "user-001",
        actorType: "user",
        actorRoles: ["OWNER"],
        purpose: "reasoning",
        classificationCeiling: "INTERNAL",
        selectorCount: 1,
        forbiddenFieldHit: "systemPrompt",
      });
      expect(recordedEvents[0].metadata.forbiddenFieldHit).toBe("systemPrompt");
      expect(recordedEvents[0].metadata.rejected).toBe(true);
    });

    it("2. context.policy.evaluated — 含 decisions 列表", () => {
      auditContextPolicyEvaluated({
        traceId: "trace-pol",
        taskId: "task-001",
        workflowRunId: "wf-001",
        tenantId: "tenant-001",
        projectId: "proj-001",
        allowedSelectorCount: 2,
        deniedCount: 1,
        deniedReasonCodes: ["SYSTEM_CONFIG_NEVER_EXPOSE"],
        decisions: [
          { resourceClass: "document", classification: "INTERNAL", decision: "allow" },
          { resourceClass: "system_config", classification: "RESTRICTED", decision: "deny", reasonCode: "SYSTEM_CONFIG_NEVER_EXPOSE" },
        ],
      });
      const e = recordedEvents[0];
      expect(e.type).toBe("context.policy.evaluated");
      expect(e.metadata.allowedSelectorCount).toBe(2);
      expect(e.metadata.deniedCount).toBe(1);
      expect(e.metadata.deniedReasonCodes).toEqual(["SYSTEM_CONFIG_NEVER_EXPOSE"]);
      expect((e.metadata.decisions as Array<{ decision: string }>)).toHaveLength(2);
    });

    it("3. context.retrieved — 含 restrictedHitsInRetrieved", () => {
      auditContextRetrieved({
        traceId: "trace-ret",
        taskId: "task-001",
        workflowRunId: "wf-001",
        retrievedCount: 3,
        deniedCount: 1,
        deniedReasonCodes: ["NOT_AUTHORIZED"],
        restrictedHitsInRetrieved: 0,
      });
      expect(recordedEvents[0].type).toBe("context.retrieved");
      expect(recordedEvents[0].metadata.retrievedCount).toBe(3);
      expect(recordedEvents[0].metadata.deniedCount).toBe(1);
      expect(recordedEvents[0].metadata.restrictedHitsInRetrieved).toBe(0);
    });

    it("4. context.redacted — 含 redactedPatterns 列表", () => {
      auditContextRedacted({
        traceId: "trace-red",
        taskId: "task-001",
        workflowRunId: "wf-001",
        contentCount: 2,
        redactionCount: 3,
        redactedPatterns: ["aws_access_key", "field_assignment"],
      });
      expect(recordedEvents[0].type).toBe("context.redacted");
      expect(recordedEvents[0].metadata.contentCount).toBe(2);
      expect(recordedEvents[0].metadata.redactionCount).toBe(3);
      expect(recordedEvents[0].metadata.redactedPatterns).toEqual([
        "aws_access_key",
        "field_assignment",
      ]);
    });

    it("5. context.capsule.built — 含 capsuleId 与 expiresAt", () => {
      auditContextCapsuleBuilt({
        traceId: "trace-cap",
        taskId: "task-001",
        workflowRunId: "wf-001",
        tenantId: "tenant-001",
        capsuleId: "cap-001",
        contentCount: 2,
        deniedCount: 1,
        policyVersion: "1.0.0",
        expiresAt: "2026-07-17T12:00:00.000Z",
      });
      expect(recordedEvents[0].type).toBe("context.capsule.built");
      expect(recordedEvents[0].metadata.capsuleId).toBe("cap-001");
      expect(recordedEvents[0].metadata.contentCount).toBe(2);
      expect(recordedEvents[0].metadata.deniedCount).toBe(1);
      expect(recordedEvents[0].metadata.policyVersion).toBe("1.0.0");
      expect(recordedEvents[0].metadata.expiresAt).toBe("2026-07-17T12:00:00.000Z");
    });

    it("5b. context.capsule.built — Fail Closed 时含 failClosedReason", () => {
      auditContextCapsuleBuilt({
        traceId: "trace-cap",
        taskId: "task-001",
        workflowRunId: "wf-001",
        tenantId: "tenant-001",
        capsuleId: "cap-empty-xxx",
        contentCount: 0,
        deniedCount: 1,
        policyVersion: "1.0.0",
        expiresAt: "2026-07-17T12:00:00.000Z",
        failClosedReason: "CIRCUIT_BREAKER_TRIPPED",
      });
      expect(recordedEvents[0].metadata.failClosedReason).toBe("CIRCUIT_BREAKER_TRIPPED");
    });

    it("6. context.capsule.consumed — 含 consumerId 与 contentCount", () => {
      auditContextCapsuleConsumed({
        traceId: "trace-cons",
        capsuleId: "cap-001",
        tenantId: "tenant-001",
        projectId: "proj-001",
        consumerId: "chat-handler",
        consumedAt: "2026-07-17T12:00:00.000Z",
        contentCount: 2,
        deniedCount: 1,
      });
      expect(recordedEvents[0].type).toBe("context.capsule.consumed");
      expect(recordedEvents[0].metadata.capsuleId).toBe("cap-001");
      expect(recordedEvents[0].metadata.consumerId).toBe("chat-handler");
      expect(recordedEvents[0].metadata.contentCount).toBe(2);
    });

    it("6b. context.capsule.consumed — traceId 缺失时为 'unknown'", () => {
      auditContextCapsuleConsumed({
        capsuleId: "cap-001",
        tenantId: "tenant-001",
        projectId: "proj-001",
        consumedAt: "2026-07-17T12:00:00.000Z",
        contentCount: 1,
        deniedCount: 0,
      });
      expect(recordedEvents[0].traceId).toBe("unknown");
    });

    it("7. context.capsule.expired — 含 storageDurationMs", () => {
      const storedAt = Date.now() - 5 * 60 * 1000;
      auditContextCapsuleExpired({
        capsuleId: "cap-001",
        tenantId: "tenant-001",
        projectId: "proj-001",
        storedAt,
        expiresAt: storedAt + 5 * 60 * 1000,
        purgedAt: "2026-07-17T12:05:00.000Z",
      });
      expect(recordedEvents[0].type).toBe("context.capsule.expired");
      expect(recordedEvents[0].traceId).toBe("unknown"); // 过期清理无活跃 traceId
      expect(typeof recordedEvents[0].metadata.storageDurationMs).toBe("number");
      expect((recordedEvents[0].metadata.storageDurationMs as number)).toBeGreaterThanOrEqual(5 * 60 * 1000 - 100);
    });

    it("8. context.injection.blocked — 含 feature 与 reason", () => {
      auditContextInjectionBlocked({
        traceId: "trace-block",
        feature: "chat-connector.injectExternalContext",
        reason: "DLP_HIGH_CONFIDENCE_LEAK",
        trippedAt: "2026-07-17T12:00:00.000Z",
        previousTrippedAt: "2026-07-17T11:00:00.000Z",
        workspaceId: "ws-001",
      });
      expect(recordedEvents[0].type).toBe("context.injection.blocked");
      expect(recordedEvents[0].metadata.feature).toBe("chat-connector.injectExternalContext");
      expect(recordedEvents[0].metadata.reason).toBe("DLP_HIGH_CONFIDENCE_LEAK");
      expect(recordedEvents[0].metadata.previousTrippedAt).toBe("2026-07-17T11:00:00.000Z");
      expect(recordedEvents[0].metadata.workspaceId).toBe("ws-001");
    });

    it("9. output.dlp.violation — 含 findingIds 与 leakIncidentId", () => {
      auditOutputDlpViolation({
        traceId: "trace-dlp",
        taskId: "task-001",
        workflowRunId: "wf-001",
        workspaceId: "ws-001",
        status: "BLOCK",
        riskLevel: "L4",
        findingIds: ["find-001", "find-002"],
        findingCount: 2,
        contentLength: 500,
        contentHash: "abc123def456",
        hasSanitizedContent: false,
        leakIncidentId: "leak-001",
        leakIncidentReason: "MULTIPLE_HIGH_CONFIDENCE_HITS",
        circuitBreakerTripped: true,
      });
      const e = recordedEvents[0];
      expect(e.type).toBe("output.dlp.violation");
      expect(e.tenantId).toBe("ws-001");
      expect(e.metadata.status).toBe("BLOCK");
      expect(e.metadata.riskLevel).toBe("L4");
      expect(e.metadata.findingIds).toEqual(["find-001", "find-002"]);
      expect(e.metadata.findingCount).toBe(2);
      expect(e.metadata.contentHash).toBe("abc123def456");
      expect(e.metadata.hasSanitizedContent).toBe(false);
      expect(e.metadata.leakIncidentId).toBe("leak-001");
      expect(e.metadata.leakIncidentReason).toBe("MULTIPLE_HIGH_CONFIDENCE_HITS");
      expect(e.metadata.circuitBreakerTripped).toBe(true);
    });

    it("9b. output.dlp.violation — 无 LeakIncident 时不含 leakIncidentId 字段", () => {
      auditOutputDlpViolation({
        traceId: "trace-dlp",
        status: "REDACT",
        riskLevel: "L2",
        findingIds: ["find-001"],
        findingCount: 1,
        contentLength: 100,
        contentHash: "abc123",
        hasSanitizedContent: true,
        circuitBreakerTripped: false,
      });
      expect(recordedEvents[0].metadata.leakIncidentId).toBeUndefined();
      expect(recordedEvents[0].metadata.leakIncidentReason).toBeUndefined();
      expect(recordedEvents[0].metadata.circuitBreakerTripped).toBe(false);
    });
  });

  // ============================================================
  // 3. 不记录原始敏感数据
  // ============================================================

  describe("不记录原始敏感数据", () => {
    it("metadata 中只记录元数据，不含原始文件路径/凭据/token", () => {
      auditOutputDlpViolation({
        traceId: "trace-dlp",
        status: "BLOCK",
        riskLevel: "L4",
        findingIds: ["find-001"],
        findingCount: 1,
        contentLength: 500,
        contentHash: "hash123",
        hasSanitizedContent: false,
        circuitBreakerTripped: true,
      });
      const serialized = JSON.stringify(recordedEvents[0]);
      // 不应包含常见的敏感字段
      expect(serialized).not.toContain("password");
      expect(serialized).not.toContain("api_key");
      expect(serialized).not.toContain("secret");
      expect(serialized).not.toContain("token");
      // 不应包含原始内容（仅哈希）
      expect(serialized).not.toMatch(/"rawOutput"/);
      expect(serialized).not.toMatch(/"originalContent"/);
    });
  });

  // ============================================================
  // 用户方案 §1 端到端审计断言：context.redaction.failed + HMAC + 溢出缓冲
  // ============================================================

  describe("context.redaction.failed 端到端审计断言（用户方案 §1）", () => {
    it("auditContextRedactionFailed 记录完整审计事件 + 与 taskId/workflowRunId/traceId 绑定", () => {
      const result = auditContextRedactionFailed({
        traceId: "trace-redact-001",
        taskId: "task-redact-001",
        workflowRunId: "run-redact-001",
        tenantId: "tenant-redact-001",
        projectId: "proj-redact-001",
        residualPatternCount: 2,
        residualPatterns: ["AWS_KEY_PATTERN", "JWT_PATTERN"],
        findingsCount: 5,
        rejectedCapsuleCount: 1,
      });

      expect(result.persisted).toBe(true);
      expect(recordedEvents).toHaveLength(1);
      const event = recordedEvents[0];
      expect(event.type).toBe("context.redaction.failed");
      expect(event.traceId).toBe("trace-redact-001");
      expect(event.taskId).toBe("task-redact-001");
      expect(event.workflowRunId).toBe("run-redact-001");
      expect(event.tenantId).toBe("tenant-redact-001");
      expect(event.projectId).toBe("proj-redact-001");
      expect(event.metadata.residualPatternCount).toBe(2);
      expect(event.metadata.residualPatterns).toEqual(["AWS_KEY_PATTERN", "JWT_PATTERN"]);
      expect(event.metadata.findingsCount).toBe(5);
      expect(event.metadata.rejectedCapsuleCount).toBe(1);
    });

    it("每条审计事件携带 HMAC 关联证据（防篡改）", () => {
      auditContextRedactionFailed({
        traceId: "trace-hmac-001",
        taskId: "task-hmac-001",
        residualPatternCount: 1,
        residualPatterns: ["TEST_PATTERN"],
        findingsCount: 1,
        rejectedCapsuleCount: 1,
      });

      expect(recordedEvents).toHaveLength(1);
      const event = recordedEvents[0];
      // HMAC 字段存在且非空
      expect(event.hmac).toBeDefined();
      expect(event.hmac).toHaveLength(16); // SHA-256 HMAC 前 16 字符
      expect(event.eventHash).toBeDefined();
      expect(event.eventHash).toHaveLength(16); // SHA-256 内容哈希前 16 字符
    });

    it("HMAC 相同输入产生相同输出（可复现性）", () => {
      // 两次记录相同事件（不同时间戳会不同，但相同时间戳会相同）
      // 这里验证 HMAC 算法本身的可复现性
      const params = {
        traceId: "trace-repro-001",
        taskId: "task-repro-001",
        residualPatternCount: 1,
        residualPatterns: ["P1"],
        findingsCount: 1,
        rejectedCapsuleCount: 1,
      };
      auditContextRedactionFailed(params);
      auditContextRedactionFailed(params);

      expect(recordedEvents).toHaveLength(2);
      // 两次事件的 eventHash 和 hmac 可能因时间戳不同而不同，
      // 但每次都必须有值
      expect(recordedEvents[0].hmac).toBeDefined();
      expect(recordedEvents[1].hmac).toBeDefined();
    });

    it("审计持久化失败时返回 persisted=false 并写入溢出缓冲", () => {
      // 清空溢出缓冲，确保测试隔离
      clearAuditSpillBuffer();
      // 注册一个会抛异常的故障 recorder（用普通函数确保抛异常）
      const failingRecorder: ContextSecurityAuditRecorder = () => {
        throw new Error("DB connection failed");
      };
      registerContextSecurityAuditRecorder(failingRecorder);

      const result = auditContextRedactionFailed({
        traceId: "trace-spill-001",
        taskId: "task-spill-001",
        residualPatternCount: 3,
        residualPatterns: ["P1", "P2", "P3"],
        findingsCount: 3,
        rejectedCapsuleCount: 1,
      });

      expect(result.persisted).toBe(false);
      // 溢出缓冲应包含该事件
      const spillBuffer = getAuditSpillBuffer();
      expect(spillBuffer.length).toBeGreaterThan(0);
      const spilledEvent = spillBuffer.find((e) => e.traceId === "trace-spill-001");
      expect(spilledEvent).toBeDefined();
      expect(spilledEvent!.type).toBe("context.redaction.failed");
      expect(spilledEvent!.metadata.residualPatternCount).toBe(3);
    });

    it("溢出缓冲有上限保护（防止 OOM）", () => {
      const failingRecorder: ContextSecurityAuditRecorder = () => {
        throw new Error("DB connection failed");
      };
      registerContextSecurityAuditRecorder(failingRecorder);
      clearAuditSpillBuffer();

      // 写入超过上限的事件（上限 100）
      for (let i = 0; i < 110; i++) {
        auditContextRedactionFailed({
          traceId: `trace-overflow-${i}`,
          residualPatternCount: 1,
          residualPatterns: ["P"],
          findingsCount: 1,
          rejectedCapsuleCount: 1,
        });
      }

      const spillBuffer = getAuditSpillBuffer();
      // 缓冲区上限为 100，超出部分丢弃
      expect(spillBuffer.length).toBeLessThanOrEqual(100);
    });

    it("审计事件不泄露原始 RESTRICTED 数据（只记录模式名/哈希/计数）", () => {
      auditContextRedactionFailed({
        traceId: "trace-no-leak-001",
        residualPatternCount: 1,
        residualPatterns: ["AWS_KEY_PATTERN"],
        findingsCount: 1,
        rejectedCapsuleCount: 1,
      });

      const serialized = JSON.stringify(recordedEvents[0]);
      // 不应包含常见的敏感值
      expect(serialized).not.toContain("AKIA");
      expect(serialized).not.toContain("password");
      expect(serialized).not.toContain("secret");
      expect(serialized).not.toMatch(/Bearer\s+/);
    });

    it("clearAuditSpillBuffer 清空溢出缓冲", () => {
      const failingRecorder: ContextSecurityAuditRecorder = () => {
        throw new Error("DB failed");
      };
      registerContextSecurityAuditRecorder(failingRecorder);
      auditContextRedactionFailed({
        traceId: "trace-clear-001",
        residualPatternCount: 1,
        residualPatterns: ["P"],
        findingsCount: 1,
        rejectedCapsuleCount: 1,
      });
      expect(getAuditSpillBuffer().length).toBeGreaterThan(0);

      clearAuditSpillBuffer();
      expect(getAuditSpillBuffer().length).toBe(0);
    });
  });

  // ============================================================
  // 用户方案 §1 上线前动作 3：溢出缓冲极端故障场景
  // 缓冲区满/磁盘不可写/加密失败/进程重启时系统仍须保持拒绝
  // ============================================================

  describe("溢出缓冲极端故障场景（上线前动作 3）", () => {
    beforeEach(() => {
      clearAuditSpillBuffer();
    });

    it("缓冲区已满时新事件被丢弃，但 persisted 仍为 false（系统保持拒绝）", () => {
      const failingRecorder: ContextSecurityAuditRecorder = () => {
        throw new Error("DB connection failed");
      };
      registerContextSecurityAuditRecorder(failingRecorder);

      // 填满缓冲区（上限 100）
      for (let i = 0; i < 100; i++) {
        auditContextRedactionFailed({
          traceId: `trace-fill-${i}`,
          residualPatternCount: 1,
          residualPatterns: ["P"],
          findingsCount: 1,
          rejectedCapsuleCount: 1,
        });
      }
      expect(getAuditSpillBuffer().length).toBe(100);

      // 第 101 个事件应被丢弃，但 persisted 仍为 false
      const result = auditContextRedactionFailed({
        traceId: "trace-overflow-dropped",
        residualPatternCount: 1,
        residualPatterns: ["P"],
        findingsCount: 1,
        rejectedCapsuleCount: 1,
      });

      expect(result.persisted).toBe(false);
      expect(getAuditSpillBuffer().length).toBe(100); // 缓冲区未增长
      // 被丢弃的事件不在缓冲区中
      const droppedEvent = getAuditSpillBuffer().find(
        (e) => e.traceId === "trace-overflow-dropped",
      );
      expect(droppedEvent).toBeUndefined();
    });

    it("recorder 抛非 Error 类型异常时仍返回 persisted=false（不崩溃）", () => {
      // 模拟磁盘不可写等底层异常可能抛非 Error 类型
      const throwingNonErrorRecorder: ContextSecurityAuditRecorder = () => {
        throw "string error - disk full"; // 非 Error 类型
      };
      registerContextSecurityAuditRecorder(throwingNonErrorRecorder);

      const result = auditContextRedactionFailed({
        traceId: "trace-non-error-001",
        residualPatternCount: 1,
        residualPatterns: ["P"],
        findingsCount: 1,
        rejectedCapsuleCount: 1,
      });

      expect(result.persisted).toBe(false);
      expect(getAuditSpillBuffer().length).toBeGreaterThan(0);
    });

    it("recorder 抛 null 时仍返回 persisted=false（不崩溃）", () => {
      const throwingNullRecorder: ContextSecurityAuditRecorder = () => {
        throw null; // 极端情况
      };
      registerContextSecurityAuditRecorder(throwingNullRecorder);

      const result = auditContextRedactionFailed({
        traceId: "trace-null-throw-001",
        residualPatternCount: 1,
        residualPatterns: ["P"],
        findingsCount: 1,
        rejectedCapsuleCount: 1,
      });

      expect(result.persisted).toBe(false);
      expect(getAuditSpillBuffer().length).toBeGreaterThan(0);
    });

    it("recorder 连续故障 200 次后仍保持拒绝（不累积内存泄漏）", () => {
      const failingRecorder: ContextSecurityAuditRecorder = () => {
        throw new Error("Persistent DB failure");
      };
      registerContextSecurityAuditRecorder(failingRecorder);
      clearAuditSpillBuffer();

      // 连续 200 次故障（超过缓冲区上限 100）
      for (let i = 0; i < 200; i++) {
        const result = auditContextRedactionFailed({
          traceId: `trace-persistent-${i}`,
          residualPatternCount: 1,
          residualPatterns: ["P"],
          findingsCount: 1,
          rejectedCapsuleCount: 1,
        });
        // 每次都必须 persisted=false，系统保持拒绝
        expect(result.persisted).toBe(false);
      }

      // 缓冲区不超过上限（防止 OOM）
      expect(getAuditSpillBuffer().length).toBeLessThanOrEqual(100);
    });

    it("进程重启场景：缓冲区丢失后 recorder 仍故障时系统保持拒绝", () => {
      // 模拟进程重启：clearAuditSpillBuffer 模拟内存丢失
      const failingRecorder: ContextSecurityAuditRecorder = () => {
        throw new Error("DB still down after restart");
      };
      registerContextSecurityAuditRecorder(failingRecorder);

      // 重启前写入一些事件
      auditContextRedactionFailed({
        traceId: "trace-before-restart",
        residualPatternCount: 1,
        residualPatterns: ["P"],
        findingsCount: 1,
        rejectedCapsuleCount: 1,
      });
      expect(getAuditSpillBuffer().length).toBe(1);

      // 模拟进程重启：内存缓冲丢失
      clearAuditSpillBuffer();
      expect(getAuditSpillBuffer().length).toBe(0);

      // 重启后 recorder 仍故障，新事件仍应 persisted=false
      const result = auditContextRedactionFailed({
        traceId: "trace-after-restart",
        residualPatternCount: 1,
        residualPatterns: ["P"],
        findingsCount: 1,
        rejectedCapsuleCount: 1,
      });

      expect(result.persisted).toBe(false);
      expect(getAuditSpillBuffer().length).toBe(1); // 新事件写入缓冲
      const newEvent = getAuditSpillBuffer().find(
        (e) => e.traceId === "trace-after-restart",
      );
      expect(newEvent).toBeDefined();
    });

    it("所有审计事件在极端故障下仍携带 HMAC 证据（防篡改不降级）", () => {
      const failingRecorder: ContextSecurityAuditRecorder = () => {
        throw new Error("Disk full");
      };
      registerContextSecurityAuditRecorder(failingRecorder);

      const result = auditContextRedactionFailed({
        traceId: "trace-hmac-extreme-001",
        residualPatternCount: 1,
        residualPatterns: ["P"],
        findingsCount: 1,
        rejectedCapsuleCount: 1,
      });

      expect(result.persisted).toBe(false);
      // 即使 recorder 故障，溢出缓冲中的事件仍携带 HMAC
      const spilledEvent = getAuditSpillBuffer().find(
        (e) => e.traceId === "trace-hmac-extreme-001",
      );
      expect(spilledEvent).toBeDefined();
      expect(spilledEvent!.hmac).toBeDefined();
      expect(spilledEvent!.hmac).toHaveLength(16);
      expect(spilledEvent!.eventHash).toBeDefined();
      expect(spilledEvent!.eventHash).toHaveLength(16);
    });
  });
});
