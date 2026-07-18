// @vitest-environment node
/**
 * CHAT-P0-OBSERVABILITY 阻断项修复：/api/chat 熔断器 Fail Closed 集成测试
 *
 * 验收标准:
 * - 熔断器 tripped 时，/api/chat 不得调用 LLM provider（openChatStream / callLlmText）
 * - 返回受控 SSE 失败流：type=error + error.code=CONTEXT_BLOCKED + error.traceId + [DONE]
 * - 审计 auditContextInjectionBlocked 被调用（feature="chat.route"）
 * - 与 /api/conversations/respond 行为对齐（Fail Closed 语义）
 *
 * 对应计划：CHAT-P0-OBSERVABILITY 阻断项修复 · 测试方案。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ─── Mock 依赖（必须在 import route 之前） ─────────────────────────────

const mockIsContextInjectionBlocked = vi.fn();
const mockGetCircuitBreakerState = vi.fn();
const mockAuditContextInjectionBlocked = vi.fn();
const mockOpenChatStream = vi.fn();
const mockCallLlmText = vi.fn();
const mockBuildWorkspaceContext = vi.fn();
const mockWriteAuditLog = vi.fn().mockResolvedValue(undefined);
const mockActorFromSession = vi.fn().mockResolvedValue("test-user@example.com");
const mockRateLimit = vi.fn().mockReturnValue(true);
const mockClassifyChatIntent = vi.fn();
const mockPrismaWorkspaceFindUnique = vi.fn();

vi.mock("@/lib/server/context-security/emergency-circuit-breaker", () => ({
  isContextInjectionBlocked: () => mockIsContextInjectionBlocked(),
  getCircuitBreakerState: () => mockGetCircuitBreakerState(),
}));

vi.mock("@/lib/server/context-security/audit-recorder", () => ({
  auditContextInjectionBlocked: (...args: unknown[]) =>
    mockAuditContextInjectionBlocked(...args),
}));

vi.mock("@/lib/server/llm-provider", () => ({
  openChatStream: (...args: unknown[]) => mockOpenChatStream(...args),
  callLlmText: (...args: unknown[]) => mockCallLlmText(...args),
}));

vi.mock("@/lib/workspace", () => ({
  buildWorkspaceContext: (...args: unknown[]) =>
    mockBuildWorkspaceContext(...args),
}));

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: (...args: unknown[]) => mockWriteAuditLog(...args),
  actorFromSession: () => mockActorFromSession(),
}));

vi.mock("@/lib/rate-limit", () => ({
  rateLimit: (...args: unknown[]) => mockRateLimit(...args),
}));

vi.mock("@/lib/server/intent-service", () => ({
  classifyChatIntent: (...args: unknown[]) => mockClassifyChatIntent(...args),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    workspace: {
      findUnique: (...args: unknown[]) => mockPrismaWorkspaceFindUnique(...args),
    },
    workflowRun: {
      create: vi.fn().mockResolvedValue({}),
      update: vi.fn().mockResolvedValue({}),
    },
    executionEvent: {
      create: vi.fn().mockResolvedValue({}),
    },
    conversation: {
      create: vi.fn().mockResolvedValue({ id: "conv-test" }),
    },
    conversationMessage: {
      create: vi.fn().mockResolvedValue({}),
    },
  },
}));

vi.mock("@/lib/server/reasoning-trace", () => ({
  createTrace: vi.fn().mockResolvedValue({ traceId: "trace-test" }),
  addTraceStep: vi.fn().mockResolvedValue(undefined),
  completeTraceStep: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/server/agent-log", () => ({
  writeAgentLog: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/server/agents-md", () => ({
  getGovernanceClause: vi.fn().mockReturnValue({ riskLevel: "low" }),
}));

vi.mock("@/lib/server/model-router", () => ({
  selectModel: vi.fn().mockResolvedValue({ provider: "deepseek", modelId: "test" }),
}));

vi.mock("@/hermesclaw/industry-pack-sdk", () => ({
  loadIndustryPrompt: vi.fn().mockReturnValue("test prompt"),
}));

vi.mock("@/hermesclaw/hermes-kernel", () => ({
  createSseResponse: vi.fn(() => new Response("data: [DONE]\n\n", {
    status: 200,
    headers: { "Content-Type": "text/event-stream" },
  })),
}));

vi.mock("@/lib/server/delivery-report-detector", () => ({
  isDeliveryReportContent: vi.fn().mockReturnValue(false),
}));

vi.mock("@/lib/server/chat-connector-service", () => ({
  injectExternalContext: vi.fn().mockResolvedValue({ userText: "", systemContext: "" }),
  buildLogsSummaryLoader: vi.fn().mockReturnValue(vi.fn().mockResolvedValue("")),
}));

vi.mock("@/lib/server/llm-output-guard", () => ({
  validateLlmMarkdownOutput: vi.fn().mockReturnValue({ ok: true }),
}));

vi.mock("@/lib/server/confidential-output-filter", () => ({
  checkConfidentialLeak: vi.fn().mockReturnValue({ blocked: false }),
  StreamingContentGuard: class StreamingContentGuard {
    appendAndCheck() {
      return null;
    }
  },
}));

vi.mock("@/lib/server/output-guard", () => ({
  guardOutput: vi.fn().mockReturnValue({ blocked: false }),
}));

vi.mock("@/lib/server/task-dispatch-service", () => ({
  dispatchTaskFromChat: vi.fn().mockResolvedValue({
    intent: {
      decision: "answer",
      actionType: "chat",
      automationLevel: "L2",
      riskLevel: "low",
      requiresApproval: false,
      rationale: "test",
    },
    dispatched: false,
    taskId: null,
    workflowRunId: null,
    status: "answer",
    automationLevel: "L2",
    riskLevel: "low",
    actionType: "chat",
    checkpointId: null,
    plan: null,
  }),
  TaskDispatchError: class TaskDispatchError extends Error {},
}));

vi.mock("@/hermesclaw/openclaw-adapter", () => ({
  emitEvent: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/server/chat/automation-extractor", () => ({
  extractAutomationJson: vi.fn().mockReturnValue(null),
  isScheduleConfirmation: vi.fn().mockReturnValue(false),
  extractAutomationViaLLM: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/lib/server/chat-cognitive-service", () => ({
  bindCognitiveSession: vi.fn().mockResolvedValue({ cognitiveSessionId: "cog-test" }),
  completeCognitiveSession: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/server/chat-memory-service", () => ({
  retrieveMemoryContext: vi.fn().mockResolvedValue({ memoryRefs: [], memoryContextBlock: "" }),
  writeChatMemory: vi.fn().mockResolvedValue(undefined),
  backfillMemoryRefs: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/server/context-security/broker/context-broker", () => ({
  buildContextCapsule: vi.fn().mockResolvedValue({
    capsuleId: "cap-test",
    content: [],
    denied: [],
    expiresAt: new Date().toISOString(),
  }),
}));

vi.mock("@/lib/server/context-security/capsule-store", () => ({
  getCapsuleStore: () => ({
    store_capsule: vi.fn(),
    consume: vi.fn().mockReturnValue(null),
  }),
}));

vi.mock("@/lib/server/context-security/output-dlp-gate", () => ({
  evaluateOutput: vi.fn().mockReturnValue({ status: "ALLOW", riskLevel: "L1", findingIds: [] }),
}));

vi.mock("@/lib/logger", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

// ─── 导入被测路由（在 mock 之后） ───────────────────────────────────────

import { POST } from "../route";

// ─── 辅助函数 ─────────────────────────────────────────────────────────

/** 构造合法 chat 请求体 */
function makeValidBody(overrides: Record<string, unknown> = {}) {
  return {
    messages: [{ role: "user", content: "什么是 TypeScript？" }],
    ...overrides,
  };
}

/** 构造 Next.js Request */
function makeRequest(body: unknown): Request {
  return new Request("http://localhost/api/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-workspace-id": "ws-test-001",
    },
    body: JSON.stringify(body),
  });
}

/** 读取 SSE 流并解析所有 data 帧 */
async function readSseEvents(
  response: Response,
): Promise<Array<Record<string, unknown> | string>> {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const events: Array<Record<string, unknown> | string> = [];

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";

    for (const line of lines) {
      const trimmed = line.trim();
      if (trimmed.startsWith("data: ")) {
        const data = trimmed.slice(6);
        if (data === "[DONE]") {
          events.push("[DONE]");
        } else {
          try {
            events.push(JSON.parse(data));
          } catch {
            // 非 JSON 帧，跳过
          }
        }
      }
    }
  }

  return events;
}

// ─── 测试 ─────────────────────────────────────────────────────────────

describe("CHAT-P0-OBSERVABILITY 阻断项修复: /api/chat 熔断器 Fail Closed", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRateLimit.mockReturnValue(true);
    mockIsContextInjectionBlocked.mockReturnValue(false);
    mockGetCircuitBreakerState.mockReturnValue({
      reason: "AUDIT_WRITE_FAILED",
      trippedAt: "2026-07-18T00:00:00.000Z",
    });
    mockBuildWorkspaceContext.mockResolvedValue({
      workspaceId: "ws-test-001",
      industryId: "default",
      role: "MEMBER",
      userId: "user-test-001",
    });
    mockPrismaWorkspaceFindUnique.mockResolvedValue({
      id: "ws-test-001",
      automationLevel: "L2",
    });
    // 非 deliverable intent：跳过研究派发，直接走 LLM 流路径
    mockClassifyChatIntent.mockReturnValue({
      decision: "chat",
      actionType: "chat",
      automationLevel: "L2",
      riskLevel: "low",
      requiresApproval: false,
      rationale: "test",
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("熔断器 tripped → 返回 CONTEXT_BLOCKED SSE 失败流，LLM provider 未被调用", async () => {
    // 触发熔断器 tripped
    mockIsContextInjectionBlocked.mockReturnValue(true);

    const response = await POST(makeRequest(makeValidBody()) as never);

    // ─── 断言 1：响应状态 200 ──────────────────────────────────────────
    expect(response.status).toBe(200);

    // ─── 断言 2：content-type 为 text/event-stream ────────────────────
    const contentType = response.headers.get("content-type") ?? "";
    expect(contentType).toContain("text/event-stream");

    // ─── 断言 3：SSE 帧序列为 [error, [DONE]] ─────────────────────────
    const events = await readSseEvents(response);
    expect(events).toHaveLength(2);

    const errorEvent = events[0] as Record<string, unknown>;
    expect(errorEvent.type).toBe("error");
    expect(errorEvent.error).toMatchObject({
      code: "CONTEXT_BLOCKED",
      message: expect.stringContaining("上下文安全熔断已触发"),
    });
    // traceId 必须存在且为非空字符串
    const errorObj = errorEvent.error as { traceId?: string };
    expect(typeof errorObj.traceId).toBe("string");
    expect(errorObj.traceId!.length).toBeGreaterThan(0);
    expect(errorObj.traceId).toMatch(/^trace-/);

    expect(events[1]).toBe("[DONE]");

    // ─── 断言 4（核心）：LLM provider 未被调用 ────────────────────────
    // 这是 Fail Closed 的核心保证：tripped 后不得调用 LLM。
    expect(mockOpenChatStream).not.toHaveBeenCalled();
    expect(mockCallLlmText).not.toHaveBeenCalled();

    // ─── 断言 5：审计 auditContextInjectionBlocked 已调用 ────────────
    expect(mockAuditContextInjectionBlocked).toHaveBeenCalledTimes(1);
    expect(mockAuditContextInjectionBlocked).toHaveBeenCalledWith(
      expect.objectContaining({
        feature: "chat.route",
        reason: "AUDIT_WRITE_FAILED",
        trippedAt: "2026-07-18T00:00:00.000Z",
        workspaceId: "ws-test-001",
      }),
    );
    // traceId 必须与响应体中的 traceId 一致
    const auditCallArgs = mockAuditContextInjectionBlocked.mock.calls[0][0] as {
      traceId: string;
    };
    expect(auditCallArgs.traceId).toBe(errorObj.traceId);
  });

  it("熔断器未 tripped → 走正常 LLM 流路径（不返回 CONTEXT_BLOCKED）", async () => {
    mockIsContextInjectionBlocked.mockReturnValue(false);

    const response = await POST(makeRequest(makeValidBody()) as never);

    // 正常路径应该调用 createSseResponse（mock 返回 [DONE]）
    expect(response.status).toBe(200);

    // 不应触发熔断审计
    expect(mockAuditContextInjectionBlocked).not.toHaveBeenCalled();

    // 不应返回 CONTEXT_BLOCKED 错误帧（createSseResponse 被 mock 为直接返回 [DONE]）
    const events = await readSseEvents(response);
    const hasContextBlocked = events.some(
      (e) =>
        typeof e === "object" &&
        (e as Record<string, unknown>)?.error !== undefined &&
        ((e as Record<string, { error: { code?: string } }>).error?.code ===
          "CONTEXT_BLOCKED"),
    );
    expect(hasContextBlocked).toBe(false);
  });
});
