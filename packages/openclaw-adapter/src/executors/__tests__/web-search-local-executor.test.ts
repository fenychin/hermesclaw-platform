/**
 * CHAT-P1.2b-v3: webSearchLocalExecutor 单元测试
 *
 * 验收标准：
 * 1. searchWeb 成功 → status=succeeded + outputs.results
 * 2. searchWeb 抛错 → status=failed + error 以 tavily_error_ 开头
 * 3. isTavilyAvailable()=false → status=failed + error=tavily_not_configured
 * 4. 空 query → status=failed + error=tavily_empty_query
 * 5. 空结果数组 → status=failed + error=tavily_empty_results
 *
 * 对应计划：CHAT-P1.2b v3 · web-search-local-executor.test.ts。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Mock searchWeb 与 isTavilyAvailable
const mockSearchWeb = vi.fn();
const mockIsTavilyAvailable = vi.fn().mockReturnValue(true);

vi.mock("../../web-search", () => ({
  searchWeb: (...args: unknown[]) => mockSearchWeb(...args),
  isTavilyAvailable: () => mockIsTavilyAvailable(),
  // 类型 stub（仅用于 import type）
  TavilySearchResult: {},
}));

import { webSearchLocalExecutor, getWebSearchExecutionMode } from "../web-search-local-executor";
import type { TaskEnvelope } from "@hermesclaw/event-contracts";

// ─── 辅助函数 ─────────────────────────────────────────────────────────

function makeEnvelope(overrides: Partial<TaskEnvelope> = {}): TaskEnvelope {
  return {
    taskId: "task-test-001",
    workflowRunId: "wfr-test-001",
    workspaceId: "ws-test-001",
    industryId: "generic",
    agentId: "hermes.search.dispatcher",
    actionType: "search.web",
    input: {
      query: "TypeScript 5.0 新特性",
      maxResults: 5,
      traceId: "trace-test-001",
    },
    automationLevel: "L2",
    riskLevel: "low",
    idempotencyKey: "wfr-test-001",
    callbackTarget: "search.openclaw",
    policySnapshotVersion: "v1.0.0",
    version: "1.0.0",
    ...overrides,
  } as TaskEnvelope;
}

function makeTavilyResult(overrides: Partial<{
  query: string;
  answer: string;
  results: Array<{
    title: string;
    url: string;
    content: string;
    score: number;
    publishedDate?: string;
  }>;
  responseTime: number;
}>) {
  return {
    query: "TypeScript 5.0 新特性",
    answer: "TypeScript 5.0 引入了一系列新特性...",
    results: [
      {
        title: "TypeScript 5.0 Release Notes",
        url: "https://www.typescriptlang.org/docs/handbook/release-notes/typescript-5-0.html",
        content: "TypeScript 5.0 引入了新的装饰器支持...",
        score: 0.95,
        publishedDate: "2023-03-16",
      },
      {
        title: "Announcing TypeScript 5.0",
        url: "https://devblogs.microsoft.com/typescript/announcing-typescript-5-0/",
        content: "Today we are thrilled to announce the release of TypeScript 5.0!",
        score: 0.92,
      },
    ],
    responseTime: 1234,
    cached: false,
    ...overrides,
  };
}

// ─── 测试 ─────────────────────────────────────────────────────────────

describe("CHAT-P1.2b-v3: webSearchLocalExecutor", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // 重新设置默认值（clearAllMocks 会清除 mockReturnValue）
    mockIsTavilyAvailable.mockReturnValue(true);
    mockSearchWeb.mockReset();
    delete process.env.OPENCLAW_WEB_SEARCH_MODE;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete process.env.OPENCLAW_WEB_SEARCH_MODE;
  });

  // ─── Case 1: searchWeb 成功 → status=succeeded ──
  it("Case 1: searchWeb 成功 → status=succeeded + outputs.results", async () => {
    mockSearchWeb.mockResolvedValue(makeTavilyResult({}));

    const result = await webSearchLocalExecutor(makeEnvelope());

    expect(result.taskId).toBe("task-test-001");
    expect(result.status).toBe("succeeded");
    expect(result.outputs).toBeDefined();
    expect((result.outputs as Record<string, unknown>).resultCount).toBe(2);
    expect((result.outputs as Record<string, unknown>).answer).toBe("TypeScript 5.0 引入了一系列新特性...");
    expect((result.outputs as Record<string, unknown>).results).toHaveLength(2);
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect(result.completedAt).toBeDefined();

    // 验证 searchWeb 调用参数
    expect(mockSearchWeb).toHaveBeenCalledTimes(1);
    const searchArgs = mockSearchWeb.mock.calls[0][0];
    expect(searchArgs.query).toBe("TypeScript 5.0 新特性");
    expect(searchArgs.maxResults).toBe(5);
    expect(searchArgs.searchDepth).toBe("basic");
    expect(searchArgs.includeAnswer).toBe(true);
  });

  // ─── Case 2: searchWeb 抛错 → status=failed + error 以 tavily_error_ 开头 ──
  it("Case 2: searchWeb 抛错 → status=failed + error 以 tavily_error_ 开头，不抛异常", async () => {
    const error = new Error("Tavily API rate limit exceeded");
    (error as Error & { classified: { kind: string } }).classified = { kind: "rate-limit" };
    mockSearchWeb.mockRejectedValue(error);

    const result = await webSearchLocalExecutor(makeEnvelope());

    expect(result.taskId).toBe("task-test-001");
    expect(result.status).toBe("failed");
    expect(result.error).toMatch(/^tavily_error_rate_limit:/);
    expect(result.error).toContain("Tavily API rate limit exceeded");
    expect(result.completedAt).toBeDefined();

    // 关键：不抛异常（让 dispatch 走 run.failed 路径）
    expect(() => result).not.toThrow();
  });

  // ─── Case 3: isTavilyAvailable()=false → status=failed + error=tavily_not_configured ──
  it("Case 3: Tavily 未配置（isTavilyAvailable=false）→ status=failed + error=tavily_not_configured", async () => {
    mockIsTavilyAvailable.mockReturnValue(false);

    const result = await webSearchLocalExecutor(makeEnvelope());

    expect(result.taskId).toBe("task-test-001");
    expect(result.status).toBe("failed");
    expect(result.error).toBe("tavily_not_configured");
    expect(result.completedAt).toBeDefined();

    // 关键：不调用 searchWeb
    expect(mockSearchWeb).not.toHaveBeenCalled();
  });

  // ─── Case 4: 空 query → status=failed + error=tavily_empty_query ──
  it("Case 4: 空 query → status=failed + error=tavily_empty_query，不调用 searchWeb", async () => {
    const envelope = makeEnvelope({
      input: { query: "", maxResults: 5, traceId: "trace-test-004" } as unknown as Record<string, unknown>,
    });

    const result = await webSearchLocalExecutor(envelope);

    expect(result.taskId).toBe("task-test-001");
    expect(result.status).toBe("failed");
    expect(result.error).toBe("tavily_empty_query");
    expect(result.completedAt).toBeDefined();

    // 关键：不调用 searchWeb
    expect(mockSearchWeb).not.toHaveBeenCalled();
  });

  // ─── Case 5: 空结果数组 → status=failed + error=tavily_empty_results ──
  it("Case 5: 空结果数组 → status=failed + error=tavily_empty_results，不伪装成功", async () => {
    mockSearchWeb.mockResolvedValue(makeTavilyResult({ results: [] }));

    const result = await webSearchLocalExecutor(makeEnvelope());

    expect(result.taskId).toBe("task-test-001");
    expect(result.status).toBe("failed");
    expect(result.error).toBe("tavily_empty_results");
    expect(result.completedAt).toBeDefined();

    // 关键：searchWeb 被调用，但结果空数组视为失败（不伪装 succeeded）
    expect(mockSearchWeb).toHaveBeenCalledTimes(1);
  });
});

// ─── getWebSearchExecutionMode 单元测试 ──────────────────────────────

describe("CHAT-P1.2b-v3: getWebSearchExecutionMode", () => {
  beforeEach(() => {
    delete process.env.OPENCLAW_WEB_SEARCH_MODE;
  });

  afterEach(() => {
    delete process.env.OPENCLAW_WEB_SEARCH_MODE;
  });

  it("未设置环境变量 → 默认 real", () => {
    expect(getWebSearchExecutionMode()).toBe("real");
  });

  it('OPENCLAW_WEB_SEARCH_MODE="mock" → mock', () => {
    process.env.OPENCLAW_WEB_SEARCH_MODE = "mock";
    expect(getWebSearchExecutionMode()).toBe("mock");
  });

  it('OPENCLAW_WEB_SEARCH_MODE="real" → real', () => {
    process.env.OPENCLAW_WEB_SEARCH_MODE = "real";
    expect(getWebSearchExecutionMode()).toBe("real");
  });

  it("非法值 → 降级为 real（fail closed）", () => {
    process.env.OPENCLAW_WEB_SEARCH_MODE = "invalid";
    expect(getWebSearchExecutionMode()).toBe("real");
  });

  it("显式 modeOverride 优先于环境变量", () => {
    process.env.OPENCLAW_WEB_SEARCH_MODE = "mock";
    expect(getWebSearchExecutionMode("real")).toBe("real");
  });
});
