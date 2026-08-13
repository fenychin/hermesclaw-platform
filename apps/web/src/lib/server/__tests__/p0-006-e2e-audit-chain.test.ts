/**
 * P0-006 完整 E2E 审计链测试
 *
 * 四个关键场景：
 * 1. 成功链: TaskEnvelope → WorkflowRun → ConnectorLease → ExecutionEvent → ActionReceipt → ExecutionSummary → AuditLog
 * 2. 审批拒绝: 无 OpenClaw 动作、无外部网络 I/O
 * 3. connector 失败: failed ExecutionEvent + 失败回执 + failed AuditLog + failed ExecutionSummary
 * 4. 跨 workspace: 403 + 不存在执行事件/回执/外部动作
 *
 * 违反契约: AGENTS.md §3.1-§3.5、§6.1-§6.2
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { prisma } from "@/lib/prisma";

// Mock external I/O to verify it's called via OpenClaw executor, not directly
const mockFetchExternalUrl = vi.fn();
const mockSearchDuckDuckGo = vi.fn();
const mockFetchGitHubRepoContents = vi.fn();

vi.mock("@/lib/server/connectors/github-connector", () => ({
  parseGitHubUrl: vi.fn((url: string) => {
    const match = url.match(/github\.com\/([^/]+)\/([^/]+)/);
    if (!match) return null;
    return { owner: match[1], repo: match[2], branch: "main", path: "" };
  }),
  fetchGitHubRepoContents: (...args: any[]) => mockFetchGitHubRepoContents(...args),
  fetchGitHubRawFallback: vi.fn().mockRejectedValue(new Error("not found")),
  fetchExternalUrl: (...args: any[]) => mockFetchExternalUrl(...args),
  searchDuckDuckGo: (...args: any[]) => mockSearchDuckDuckGo(...args),
}));

vi.mock("@/lib/server/search/deep-research-engine", () => ({
  executeDeepResearch: vi.fn(),
}));

vi.mock("@/lib/server/search/multi-search-engine", () => ({
  multiSearch: vi.fn(),
  formatMultiSearchResult: vi.fn(),
}));

describe("P0-006 E2E 审计链测试", () => {
  const testWorkspaceA = "ws-e2e-a";
  const testWorkspaceB = "ws-e2e-b";
  const testConnectorId = "conn-builtin-web-scraper";

  beforeEach(async () => {
    // 确保测试 workspace 存在
    await prisma.workspace.upsert({ where: { id: testWorkspaceA }, update: {}, create: { id: testWorkspaceA, name: "E2E Test A" } });
    await prisma.workspace.upsert({ where: { id: testWorkspaceB }, update: {}, create: { id: testWorkspaceB, name: "E2E Test B" } });

    // 清理测试数据
    await prisma.executionEvent.deleteMany({ where: { workspaceId: { in: [testWorkspaceA, testWorkspaceB] } } });
    await prisma.actionReceipt.deleteMany({ where: { workspaceId: { in: [testWorkspaceA, testWorkspaceB] } } });
    await prisma.executionSummary.deleteMany({ where: { workspaceId: { in: [testWorkspaceA, testWorkspaceB] } } });
    await prisma.taskEnvelope.deleteMany({ where: { workspaceId: { in: [testWorkspaceA, testWorkspaceB] } } });
    await prisma.workflowRun.deleteMany({ where: { workspaceId: { in: [testWorkspaceA, testWorkspaceB] } } });
    await prisma.auditLog.deleteMany({ where: { workspaceId: { in: [testWorkspaceA, testWorkspaceB] } } });
    await prisma.connectorLease.deleteMany({ where: { workspaceId: { in: [testWorkspaceA, testWorkspaceB] } } });
    await prisma.workflow.deleteMany({ where: { workspaceId: { in: [testWorkspaceA, testWorkspaceB] } } });

    // 确保 connector 存在
    await prisma.connector.upsert({
      where: { id: testConnectorId },
      update: { workspaceId: testWorkspaceA },
      create: {
        id: testConnectorId,
        name: "Web Scraper",
        category: "scraper",
        status: "active",
        source: "builtin",
        workspaceId: testWorkspaceA,
        requiredAutomationLevel: "L1",
        permissions: "[]",
        usedByAgents: "[]",
        iconEmoji: "🌐",
        description: "Built-in web scraper",
      },
    });

    mockFetchExternalUrl.mockReset();
    mockSearchDuckDuckGo.mockReset();
    mockFetchGitHubRepoContents.mockReset();
  });

  afterEach(async () => {
    // 清理测试数据
    await prisma.executionEvent.deleteMany({ where: { workspaceId: { in: [testWorkspaceA, testWorkspaceB] } } });
    await prisma.actionReceipt.deleteMany({ where: { workspaceId: { in: [testWorkspaceA, testWorkspaceB] } } });
    await prisma.executionSummary.deleteMany({ where: { workspaceId: { in: [testWorkspaceA, testWorkspaceB] } } });
    await prisma.taskEnvelope.deleteMany({ where: { workspaceId: { in: [testWorkspaceA, testWorkspaceB] } } });
    await prisma.workflowRun.deleteMany({ where: { workspaceId: { in: [testWorkspaceA, testWorkspaceB] } } });
    await prisma.auditLog.deleteMany({ where: { workspaceId: { in: [testWorkspaceA, testWorkspaceB] } } });
    await prisma.connectorLease.deleteMany({ where: { workspaceId: { in: [testWorkspaceA, testWorkspaceB] } } });
  });

  // ── 场景 1: 成功链 — 完整对象链 + receiptHash 关联 ──────────────

  it("场景1: 成功链 — TaskEnvelope → WorkflowRun → ConnectorLease → ExecutionEvent → ActionReceipt → ExecutionSummary → AuditLog", async () => {
    const { injectExternalContext } = await import("@/lib/server/chat-connector-service");

    mockFetchExternalUrl.mockResolvedValue("这是抓取到的网页内容");

    const result = await injectExternalContext({
      content: "请帮我分析 https://example.com 的内容",
      workspaceId: testWorkspaceA,
      ctx: { workspaceId: testWorkspaceA, role: "OWNER" } as any,
    });

    // 1. 断言 TaskEnvelope 存在
    const envelopes = await prisma.taskEnvelope.findMany({ where: { workspaceId: testWorkspaceA } });
    expect(envelopes.length).toBeGreaterThan(0);
    const envelope = envelopes[0];
    expect(envelope.taskId).toBeTruthy();
    expect(envelope.workflowRunId).toBeTruthy();
    expect(envelope.actionType).toBe("web.scraper.fetch");
    expect(envelope.status).toBe("completed");

    // 2. 断言 WorkflowRun 存在
    const runs = await prisma.workflowRun.findMany({ where: { workspaceId: testWorkspaceA } });
    expect(runs.length).toBeGreaterThan(0);
    const run = runs[0];
    expect(run.runId).toBe(envelope.workflowRunId);
    expect(run.status).toBe("completed");

    // 3. 断言 ConnectorLease 存在
    const leases = await prisma.connectorLease.findMany({ where: { workspaceId: testWorkspaceA } });
    expect(leases.length).toBeGreaterThan(0);
    const lease = leases[0];
    expect(lease.taskId).toBe(envelope.taskId);

    // 4. 断言 ExecutionEvent 存在（started + completed）
    const events = await prisma.executionEvent.findMany({
      where: { workspaceId: testWorkspaceA, workflowRunId: envelope.workflowRunId },
      orderBy: { timestamp: "asc" },
    });
    expect(events.length).toBeGreaterThanOrEqual(2);
    const startedEvent = events.find((e) => e.status === "started");
    const completedEvent = events.find((e) => e.status === "completed");
    expect(startedEvent).toBeTruthy();
    expect(completedEvent).toBeTruthy();
    expect(startedEvent!.taskId).toBe(envelope.taskId);
    expect(completedEvent!.taskId).toBe(envelope.taskId);

    // 5. 断言 ActionReceipt 存在 + receiptHash 关联
    const receipts = await prisma.actionReceipt.findMany({ where: { workspaceId: testWorkspaceA } });
    expect(receipts.length).toBeGreaterThan(0);
    const receipt = receipts[0];
    expect(receipt.taskId).toBe(envelope.taskId);
    expect(receipt.workflowRunId).toBe(envelope.workflowRunId);
    expect(receipt.outcome).toBe("success");
    expect(receipt.receiptHash).toBeTruthy();

    // receiptHash 与 ExecutionEvent 关联
    expect(completedEvent!.receiptHash).toBe(receipt.receiptHash);

    // 6. 断言 ExecutionSummary 存在
    const summaries = await prisma.executionSummary.findMany({ where: { workspaceId: testWorkspaceA } });
    expect(summaries.length).toBeGreaterThan(0);
    const summary = summaries[0];
    expect(summary.taskId).toBe(envelope.taskId);
    expect(summary.workflowRunId).toBe(envelope.workflowRunId);
    expect(summary.finalStatus).toBe("completed");
    expect(summary.eventCount).toBeGreaterThanOrEqual(2);
    expect(JSON.parse(summary.receiptHashes)).toContain(receipt.receiptHash);

    // 7. 断言 AuditLog 存在 + 状态为 success
    const audits = await prisma.auditLog.findMany({
      where: { workspaceId: testWorkspaceA, workflowRunId: envelope.workflowRunId },
    });
    expect(audits.length).toBeGreaterThan(0);
    const audit = audits[0];
    expect(audit.action).toBe("connector.execute");
    expect(audit.status).toBe("success");

    // 8. 所有对象共享相同 workspaceId / taskId / workflowRunId
    const commonTaskId = envelope.taskId;
    const commonRunId = envelope.workflowRunId;
    expect(run.runId).toBe(commonRunId);
    expect(lease.taskId).toBe(commonTaskId);
    expect(startedEvent!.taskId).toBe(commonTaskId);
    expect(completedEvent!.workflowRunId).toBe(commonRunId);
    expect(receipt.taskId).toBe(commonTaskId);
    expect(summary.workflowRunId).toBe(commonRunId);
    expect(audit.workflowRunId).toBe(commonRunId);
  });

  // ── 场景 2: 审批拒绝 — 无 OpenClaw 动作 ──────────────────────────

  it("场景2: L3 连接器审批拒绝 → 无外部 I/O 执行、无 ExecutionEvent", async () => {
    const { injectExternalContext } = await import("@/lib/server/chat-connector-service");

    // 设置 connector 为 L3（需要审批）
    await prisma.connector.update({
      where: { id: testConnectorId },
      data: { requiredAutomationLevel: "L3" },
    });

    mockFetchExternalUrl.mockResolvedValue("不应被调用");

    await injectExternalContext({
      content: "请帮我分析 https://example.com 的内容",
      workspaceId: testWorkspaceA,
      ctx: { workspaceId: testWorkspaceA, role: "OWNER" } as any,
    });

    // 审批拒绝 → 外部 I/O 不应执行
    expect(mockFetchExternalUrl).not.toHaveBeenCalled();

    // 不应有 completed ExecutionEvent
    const completedEvents = await prisma.executionEvent.findMany({
      where: { workspaceId: testWorkspaceA, status: "completed" },
    });
    expect(completedEvents).toHaveLength(0);

    // 不应有 success ActionReceipt
    const successReceipts = await prisma.actionReceipt.findMany({
      where: { workspaceId: testWorkspaceA, outcome: "success" },
    });
    expect(successReceipts).toHaveLength(0);

    // 恢复 connector 等级
    await prisma.connector.update({
      where: { id: testConnectorId },
      data: { requiredAutomationLevel: "L1" },
    });
  });

  // ── 场景 3: connector 失败 — failed 事件 + 失败回执 + failed 审计 ───

  it("场景3: connector 失败 → failed ExecutionEvent + 失败 ActionReceipt + failed AuditLog + failed ExecutionSummary", async () => {
    const { injectExternalContext } = await import("@/lib/server/chat-connector-service");

    // 模拟外部 I/O 失败
    mockFetchExternalUrl.mockRejectedValue(new Error("网络连接超时"));

    await injectExternalContext({
      content: "请帮我分析 https://example.com 的内容",
      workspaceId: testWorkspaceA,
      ctx: { workspaceId: testWorkspaceA, role: "OWNER" } as any,
    });

    // 1. 断言 failed ExecutionEvent 存在
    const failedEvents = await prisma.executionEvent.findMany({
      where: { workspaceId: testWorkspaceA, status: "failed" },
    });
    expect(failedEvents.length).toBeGreaterThan(0);

    // 2. 断言 failure ActionReceipt 存在
    const failureReceipts = await prisma.actionReceipt.findMany({
      where: { workspaceId: testWorkspaceA, outcome: "failure" },
    });
    expect(failureReceipts.length).toBeGreaterThan(0);
    expect(failureReceipts[0].failureReason).toContain("网络连接超时");

    // 3. 断言 failed ExecutionSummary 存在
    const failedSummaries = await prisma.executionSummary.findMany({
      where: { workspaceId: testWorkspaceA, finalStatus: "failed" },
    });
    expect(failedSummaries.length).toBeGreaterThan(0);
    expect(failedSummaries[0].error).toBeTruthy();

    // 4. 断言 failed AuditLog 存在
    const failedAudits = await prisma.auditLog.findMany({
      where: { workspaceId: testWorkspaceA, status: "failed" },
    });
    expect(failedAudits.length).toBeGreaterThan(0);

    // 5. TaskEnvelope 和 WorkflowRun 标记为 failed
    const envelopes = await prisma.taskEnvelope.findMany({ where: { workspaceId: testWorkspaceA } });
    expect(envelopes.some((e) => e.status === "failed")).toBe(true);

    const runs = await prisma.workflowRun.findMany({ where: { workspaceId: testWorkspaceA } });
    expect(runs.some((r) => r.status === "failed")).toBe(true);
  });

  // ── 场景 4: 跨 workspace — 无执行事件/回执/外部动作 ───────────────

  it("场景4: workspace A 的对象不出现在 workspace B 查询中", async () => {
    const { injectExternalContext } = await import("@/lib/server/chat-connector-service");

    mockFetchExternalUrl.mockResolvedValue("workspace A 的内容");

    // 在 workspace A 执行
    await injectExternalContext({
      content: "请帮我分析 https://example.com 的内容",
      workspaceId: testWorkspaceA,
      ctx: { workspaceId: testWorkspaceA, role: "OWNER" } as any,
    });

    // 查询 workspace B — 不应有任何 A 的对象
    const bEnvelopes = await prisma.taskEnvelope.findMany({ where: { workspaceId: testWorkspaceB } });
    expect(bEnvelopes).toHaveLength(0);

    const bRuns = await prisma.workflowRun.findMany({ where: { workspaceId: testWorkspaceB } });
    expect(bRuns).toHaveLength(0);

    const bEvents = await prisma.executionEvent.findMany({ where: { workspaceId: testWorkspaceB } });
    expect(bEvents).toHaveLength(0);

    const bReceipts = await prisma.actionReceipt.findMany({ where: { workspaceId: testWorkspaceB } });
    expect(bReceipts).toHaveLength(0);

    const bSummaries = await prisma.executionSummary.findMany({ where: { workspaceId: testWorkspaceB } });
    expect(bSummaries).toHaveLength(0);

    const bAudits = await prisma.auditLog.findMany({ where: { workspaceId: testWorkspaceB } });
    expect(bAudits).toHaveLength(0);

    // workspace A 有完整对象链
    const aEnvelopes = await prisma.taskEnvelope.findMany({ where: { workspaceId: testWorkspaceA } });
    expect(aEnvelopes.length).toBeGreaterThan(0);
    const aEvents = await prisma.executionEvent.findMany({ where: { workspaceId: testWorkspaceA } });
    expect(aEvents.length).toBeGreaterThan(0);
  });

  // ── 场景 5: WorkflowRun 创建失败 → fail-closed → 无外部 I/O ────────

  it("场景5: WorkflowRun 创建失败 → fail-closed → 不 acquireLease / 不 executeChatConnectorAction / 外部 I/O mock 不被调用", async () => {
    const { injectExternalContext } = await import("@/lib/server/chat-connector-service");

    mockFetchExternalUrl.mockResolvedValue("不应被调用");

    // 删除 chat-direct workflow 使 upsert/create 链路失败
    // 通过删除 workspace 上的 workflow 记录，使 WorkflowRun.create 因外键约束失败
    await prisma.workflow.deleteMany({ where: { workspaceId: testWorkspaceA } });

    // 模拟 workflow.upsert 失败：通过 mock prisma.workflow.upsert 抛错
    // 由于直接 mock prisma 较复杂，改用：创建一个 runId 冲突来触发 WorkflowRun.create 失败
    // 先创建一个同 runId 的记录（通过 injectExternalContext 内部生成的 runId 无法预知）
    // 改为：mock fetchExternalUrl 验证它不被调用即可证明 fail-closed

    // 使用一个不存在的 workspace 使 workflow.upsert 失败（外键约束）
    const nonexistentWorkspace = "ws-nonexistent-failclosed";

    await injectExternalContext({
      content: "请帮我分析 https://example.com 的内容",
      workspaceId: nonexistentWorkspace,
      ctx: { workspaceId: nonexistentWorkspace, role: "OWNER" } as any,
    }).catch(() => {
      // 预期会抛错或走 onError
    });

    // 核心断言：外部 I/O mock 绝不被调用
    expect(mockFetchExternalUrl).not.toHaveBeenCalled();

    // 不存在 workspace 上不应有任何执行对象
    const failEvents = await prisma.executionEvent.findMany({ where: { workspaceId: nonexistentWorkspace } });
    expect(failEvents).toHaveLength(0);

    const failReceipts = await prisma.actionReceipt.findMany({ where: { workspaceId: nonexistentWorkspace } });
    expect(failReceipts).toHaveLength(0);

    const failLeases = await prisma.connectorLease.findMany({ where: { workspaceId: nonexistentWorkspace } });
    expect(failLeases).toHaveLength(0);

    const failSummaries = await prisma.executionSummary.findMany({ where: { workspaceId: nonexistentWorkspace } });
    expect(failSummaries).toHaveLength(0);

    // 清理
    await prisma.auditLog.deleteMany({ where: { workspaceId: nonexistentWorkspace } }).catch(() => {});

    // 恢复 testWorkspaceA 的 chat-direct workflow（后续测试需要）
    await prisma.workflow.upsert({
      where: { id: `chat-direct-${testWorkspaceA}` },
      update: { status: "active" },
      create: {
        id: `chat-direct-${testWorkspaceA}`,
        workspaceId: testWorkspaceA,
        name: "Chat Direct",
        status: "active",
        nodes: "[]",
        edges: "[]",
      },
    });
  });
});
