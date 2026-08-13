// @vitest-environment node
/**
 * CHAT-P1.2: 统一真实任务身份测试
 *
 * 验收标准:
 * - chat-${UUID} 不再作为 taskId 进入任何执行/审计链路
 * - search.deliverable intent → dispatchTaskFromChat 生成真实 taskId（非 chat-/task- 前缀的伪 ID）
 * - research.deliverable intent → dispatch 生成真实 taskId，orchestrator 复用
 * - answer intent → 不创建 Task，taskId=null，审计 targetId=traceId（非 chat-${UUID}）
 * - chat/route 不再生成 chat-${UUID} / chat-wf-${UUID} 字符串
 *
 * 对应计划：CHAT-P1.2 · 统一真实任务身份。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// ─── Mock 依赖（必须在 import route 之前） ─────────────────────────────

const mockIsContextInjectionBlocked = vi.fn();
const mockGetCircuitBreakerState = vi.fn();
const mockOpenChatStream = vi.fn();
const mockBuildWorkspaceContext = vi.fn();
const mockWriteAuditLog = vi.fn().mockResolvedValue(undefined);
const mockActorFromSession = vi.fn().mockResolvedValue("test-user@example.com");
const mockRateLimit = vi.fn().mockReturnValue(true);
const mockDispatchTaskFromChat = vi.fn();
const mockPrismaWorkflowRunCreate = vi.fn();
const mockPrismaExecutionEventCreate = vi.fn();

vi.mock("@/lib/server/context-security/emergency-circuit-breaker", () => ({
  isContextInjectionBlocked: () => mockIsContextInjectionBlocked(),
  getCircuitBreakerState: () => mockGetCircuitBreakerState(),
}));

vi.mock("@/lib/server/context-security/audit-recorder", () => ({
  auditContextInjectionBlocked: vi.fn(),
}));

vi.mock("@/lib/server/llm-provider", () => ({
  openChatStream: (...args: unknown[]) => mockOpenChatStream(...args),
  callLlmText: vi.fn(),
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

vi.mock("@/lib/server/task-dispatch-service", () => ({
  dispatchTaskFromChat: (...args: unknown[]) =>
    mockDispatchTaskFromChat(...args),
  TaskDispatchError: class TaskDispatchError extends Error {
    httpStatus: number;
    code: string;
    constructor(httpStatus: number, message: string, code: string) {
      super(message);
      this.httpStatus = httpStatus;
      this.code = code;
    }
  },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    workspace: { findUnique: vi.fn().mockResolvedValue({ automationLevel: "L2" }) },
    workflowRun: {
      create: (...args: unknown[]) => mockPrismaWorkflowRunCreate(...args),
      update: vi.fn().mockResolvedValue({}),
    },
    executionEvent: {
      create: (...args: unknown[]) => mockPrismaExecutionEventCreate(...args),
    },
    conversation: { create: vi.fn().mockResolvedValue({ id: "conv-test" }) },
    conversationMessage: { create: vi.fn().mockResolvedValue({}) },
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

vi.mock("@hermesclaw/industry-pack-sdk", () => ({
  loadIndustryPrompt: vi.fn().mockReturnValue("test prompt"),
}));

vi.mock("@hermesclaw/hermes-kernel", () => ({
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
    appendAndCheck() { return null; }
  },
}));

vi.mock("@/lib/server/output-guard", () => ({
  guardOutput: vi.fn().mockReturnValue({ ok: true }),
}));

vi.mock("@/lib/server/context-security/broker/context-broker", () => ({
  buildContextCapsule: vi.fn(),
}));

vi.mock("@/lib/server/context-security/capsule-store", () => ({
  getCapsuleStore: vi.fn(),
}));

vi.mock("@/lib/server/context-security/output-dlp-gate", () => ({
  evaluateOutput: vi.fn().mockReturnValue({ status: "ALLOW", findingIds: [], riskLevel: "L1" }),
}));

vi.mock("@/lib/server/chat-cognitive-service", () => ({
  bindCognitiveSession: vi.fn().mockResolvedValue({ cognitiveSessionId: "cog-1" }),
  completeCognitiveSession: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/server/chat-memory-service", () => ({
  retrieveMemoryContext: vi.fn().mockResolvedValue({ memoryRefs: [], memoryContextBlock: "" }),
  writeChatMemory: vi.fn().mockResolvedValue(undefined),
  backfillMemoryRefs: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/server/chat/automation-extractor", () => ({
  extractAutomationJson: vi.fn().mockReturnValue(null),
  isScheduleConfirmation: vi.fn().mockReturnValue(false),
  extractAutomationViaLLM: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

// ─── 导入被测路由 ────────────────────────────────────────────────────

import { POST } from "@/app/api/chat/route";

// ─── 辅助函数 ─────────────────────────────────────────────────────────

function makeRequest(body: unknown): Request {
  return new Request("http://localhost/api/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function makeBaseBody(content: string, overrides: Record<string, unknown> = {}) {
  return {
    messages: [{ role: "user", content }],
    ...overrides,
  };
}

function setupBaseMocks() {
  mockIsContextInjectionBlocked.mockReturnValue(false);
  mockGetCircuitBreakerState.mockReturnValue({ tripped: false });
  mockBuildWorkspaceContext.mockResolvedValue({
    workspaceId: "ws-test-001",
    userId: "user-1",
    industryId: "general",
  });
  mockOpenChatStream.mockResolvedValue(
    new Response("data: [DONE]\n\n", {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    })
  );
  mockPrismaWorkflowRunCreate.mockResolvedValue({});
  mockPrismaExecutionEventCreate.mockResolvedValue({});
  mockWriteAuditLog.mockResolvedValue(undefined);
}

// ─── 测试 ─────────────────────────────────────────────────────────────

describe("CHAT-P1.2: 统一真实任务身份", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setupBaseMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("search.deliverable intent → dispatchTaskFromChat 生成真实 taskId（非 chat-${UUID} 伪 ID）", async () => {
    // dispatch 内部生成真实 taskId（task- 前缀）
    const realTaskId = "task-real-abc-123";
    const realWorkflowRunId = "wfr-real-def-456";
    mockDispatchTaskFromChat.mockResolvedValue({
      intent: {
        decision: "deliverable",
        actionType: "search.deliverable",
        riskLevel: "low",
        requiresApproval: false,
        automationLevel: "L2",
      },
      dispatched: true,
      taskId: realTaskId,
      workflowRunId: realWorkflowRunId,
      status: "running",
      automationLevel: "L2",
      riskLevel: "low",
      actionType: "search.deliverable",
      fallback: false,
      kind: "search.deliverable",
      plan: {
        planId: "plan-1",
        version: 1,
        status: "proposed",
        approvalCheckpointId: null,
        requiresApproval: false,
        blocked: false,
      },
    });

    const res = await POST(makeRequest(makeBaseBody("联网搜索 TypeScript 最新特性")) as any);
    const json = await res.json();

    // ─── 断言 1：返回 200 + deliverable kind ────────────────────────
    expect(res.status).toBe(200);
    expect(json.ok).toBe(true);
    expect(json.kind).toBe("deliverable");

    // ─── 断言 2：响应中的 taskId 是 dispatch 返回的真实 ID（非 chat-${UUID}） ──
    expect(json.data.taskId).toBe(realTaskId);
    expect(json.data.workflowRunId).toBe(realWorkflowRunId);
    expect(json.data.taskId).not.toMatch(/^chat-[0-9a-f-]+$/);
    expect(json.data.taskId).toMatch(/^task-/);
    expect(json.data.workflowRunId).toMatch(/^wfr-/);

    // ─── 断言 3：dispatchTaskFromChat 被调用，且未传 chat-${UUID} taskId ──
    expect(mockDispatchTaskFromChat).toHaveBeenCalledTimes(1);
    const dispatchArgs = mockDispatchTaskFromChat.mock.calls[0][0];
    expect(dispatchArgs.inputText).toBe("联网搜索 TypeScript 最新特性");
    expect(dispatchArgs.traceId).toMatch(/^trace-/);
    // chat/route 不再自行生成 taskId/workflowRunId 传给 dispatch
    expect(dispatchArgs.taskId).toBeUndefined();
    expect(dispatchArgs.workflowRunId).toBeUndefined();
  });

  it("research.deliverable intent → dispatch 生成真实 taskId，调用时不传 chat-${UUID}", async () => {
    const realTaskId = "task-research-xyz-789";
    const realWorkflowRunId = "wfr-research-aaa-000";
    mockDispatchTaskFromChat.mockResolvedValue({
      intent: {
        decision: "deliverable",
        actionType: "research.deliverable",
        riskLevel: "low",
        requiresApproval: false,
        automationLevel: "L2",
      },
      dispatched: true,
      taskId: realTaskId,
      workflowRunId: realWorkflowRunId,
      status: "running",
      automationLevel: "L2",
      riskLevel: "low",
      actionType: "research.deliverable",
      fallback: false,
      kind: "research.deliverable",
      plan: {
        planId: "plan-2",
        version: 1,
        status: "proposed",
        approvalCheckpointId: null,
        requiresApproval: false,
        blocked: false,
      },
    });

    const res = await POST(makeRequest(makeBaseBody("深度研究 Rust 异步生态")) as any);
    const json = await res.json();

    // ─── 断言 1：返回 200 + deliverable kind + research.deliverable ──
    expect(res.status).toBe(200);
    expect(json.kind).toBe("deliverable");
    expect(json.data.actionType).toBe("research.deliverable");

    // ─── 断言 2：响应中的 taskId 是 dispatch 返回的真实 ID ──────────
    expect(json.data.taskId).toBe(realTaskId);
    expect(json.data.workflowRunId).toBe(realWorkflowRunId);
    expect(json.data.taskId).not.toMatch(/^chat-[0-9a-f-]+$/);
    expect(json.data.taskId).toMatch(/^task-/);

    // ─── 断言 3：dispatch 被调用，未传 chat-${UUID} ─────────────────
    expect(mockDispatchTaskFromChat).toHaveBeenCalledTimes(1);
    const dispatchArgs = mockDispatchTaskFromChat.mock.calls[0][0];
    expect(dispatchArgs.inputText).toBe("深度研究 Rust 异步生态");
    expect(dispatchArgs.taskId).toBeUndefined();
    expect(dispatchArgs.workflowRunId).toBeUndefined();
    expect(dispatchArgs.traceId).toMatch(/^trace-/);
  });

  it("answer intent → 不创建 Task，taskId=null，审计 targetId=traceId（非 chat-${UUID}）", async () => {
    // answer 路径：dispatch 返回 status=answer，taskId=null
    mockDispatchTaskFromChat.mockResolvedValue({
      intent: {
        decision: "answer",
        actionType: "answer",
        riskLevel: "low",
        requiresApproval: false,
        automationLevel: "L2",
      },
      dispatched: false,
      taskId: null,
      workflowRunId: null,
      status: "answer",
      automationLevel: "L2",
      riskLevel: "low",
      actionType: "answer",
      fallback: false,
      kind: "answer",
    });

    const res = await POST(makeRequest(makeBaseBody("你好")) as any);

    // ─── 断言 1：返回 SSE 流（非 JSON deliverable） ─────────────────
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("text/event-stream");

    // ─── 断言 2：dispatch 被调用，未传 chat-${UUID} taskId ──────────
    expect(mockDispatchTaskFromChat).toHaveBeenCalledTimes(1);
    const dispatchArgs = mockDispatchTaskFromChat.mock.calls[0][0];
    expect(dispatchArgs.inputText).toBe("你好");
    expect(dispatchArgs.taskId).toBeUndefined();
    expect(dispatchArgs.workflowRunId).toBeUndefined();
    expect(dispatchArgs.traceId).toMatch(/^trace-/);

    // ─── 断言 3：chat.started 审计 targetId = traceId（非 chat-${UUID}） ──
    const chatStartedAudit = mockWriteAuditLog.mock.calls.find(
      (call) => call[0].action === "chat.started"
    );
    expect(chatStartedAudit).toBeDefined();
    const auditArg = chatStartedAudit![0];
    expect(auditArg.targetId).toMatch(/^trace-/);
    expect(auditArg.targetId).not.toMatch(/^chat-[0-9a-f-]+$/);
    expect(auditArg.contextSnapshot.taskId).toBeNull();
    expect(auditArg.contextSnapshot.workflowRunId).toBeNull();
    expect(auditArg.contextSnapshot.originalTaskId).toBeNull();
  });

  it("chat/route 不再生成 chat-${UUID} / chat-wf-${UUID} 字符串（answer 路径全量审计）", async () => {
    mockDispatchTaskFromChat.mockResolvedValue({
      intent: {
        decision: "answer",
        actionType: "answer",
        riskLevel: "low",
        requiresApproval: false,
        automationLevel: "L2",
      },
      dispatched: false,
      taskId: null,
      workflowRunId: null,
      status: "answer",
      automationLevel: "L2",
      riskLevel: "low",
      actionType: "answer",
      fallback: false,
      kind: "answer",
    });

    await POST(makeRequest(makeBaseBody("你好")) as any);

    // ─── 断言 1：所有 writeAuditLog 调用的 targetId 不匹配 chat-${UUID} ──
    const chatUuidPattern = /^chat-[0-9a-f-]{8,}$/;
    for (const call of mockWriteAuditLog.mock.calls) {
      const targetId = call[0].targetId;
      if (typeof targetId === "string") {
        expect(targetId, `审计 targetId="${targetId}" 不应为 chat-{UUID} 伪 taskId`).not.toMatch(chatUuidPattern);
      }
    }

    // ─── 断言 2：所有 writeAuditLog 调用的 workflowRunId 不匹配 chat-wf-${UUID} ──
    const chatWfUuidPattern = /^chat-wf-[0-9a-f-]{8,}$/;
    for (const call of mockWriteAuditLog.mock.calls) {
      const workflowRunId = call[0].workflowRunId;
      if (typeof workflowRunId === "string") {
        expect(workflowRunId, `审计 workflowRunId="${workflowRunId}" 不应为 chat-wf-{UUID} 伪 ID`).not.toMatch(chatWfUuidPattern);
      }
    }

    // ─── 断言 3：dispatch 调用参数中无 chat-${UUID} / chat-wf-${UUID} ──
    const dispatchArgs = mockDispatchTaskFromChat.mock.calls[0][0];
    expect(dispatchArgs.taskId).toBeUndefined();
    expect(dispatchArgs.workflowRunId).toBeUndefined();
    expect(dispatchArgs.traceId).toMatch(/^trace-/);
  });
});
