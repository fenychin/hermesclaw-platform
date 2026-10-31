/**
 * §6.7 机密防护通道回归测试（2026-10-30 补全两个缺口后的红测试）
 *
 * 覆盖（对应安全审查 P1 缺口 A/B）：
 *   A.（裁剪）agent-runtime/skill-executor.ts 不随迁——依赖 B3.3 已清零的 intel SSE 契约。原 A 块：
 *      A1. System Prompt 顶部注入「机密防护指令」（buildSkillSystemPrompt 单点收口）
 *      A2. LLM 输出命中机密特征 → 拦截 + dialog.confidential.leak.blocked 高风险审计
 *          + 走 db-fallback 降级（不中断、不回传泄露内容）
 *   B. local-executor.ts —— 工作流技能节点本地执行：
 *      B1. System Prompt 顶部注入「机密防护指令」
 *      B2. 不再注入 AGENTS.md 治理原文（agents-md.ts 头部 P0 决策：RESTRICTED
 *          资源类永不进入 LLM 上下文；loadAgentsMd 仅限非 LLM 路径）
 *      B3. 输出命中机密特征 → fail-closed 返回 failed（dag-runner 的 guardOutput
 *          仅对 string 输出生效，对象输出必须在通道内自拦）
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

// ---- LLM Provider mock（捕获 systemPrompt + 可控返回）----
const callDeepSeekJsonMock = vi.fn();
vi.mock("@/lib/server/llm-provider", () => ({
  callDeepSeekJson: (...args: unknown[]) => callDeepSeekJsonMock(...args),
  isProviderAvailable: vi.fn(() => true),
}));

// ---- 审计 mock（断言 dialog.confidential.leak.blocked）----
const writeAuditLogMock = vi.fn(async () => undefined);
vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: (...args: unknown[]) => writeAuditLogMock(...args),
}));


vi.mock("@/lib/server/search/tinyfish-client", () => ({
  isTinyfishAvailable: vi.fn(() => false),
}));

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const GUARD_MARKER = "【最高优先级机密防护指令";

/** 通用 Prisma 桩：任意模型任意方法返回空数组（skill 只读路径对 [] 容忍） */
function makeStubPrisma(): Record<string, unknown> {
  const model = new Proxy(
    {},
    {
      get(_target, method) {
        if (method === "then") return undefined;
        return () => Promise.resolve([]);
      },
    },
  );
  return new Proxy(
    {},
    { get: () => model },
  );
}

function makeSkillCtx() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const ctx: any = {
    workspaceId: "ws-test",
    industryId: "foreign-trade",
    agentId: "agent-1",
    prisma: makeStubPrisma(),
    taskId: "task-1",
    workflowRunId: "wfr-1",
  };
  return ctx;
}

// ==========================================
// A. skill-executor 技能通道
// ==========================================

// （2026-11-01 裁剪）A 块（skill-executor 通道）删除：生产 intel 域执行器不随迁（B3.3 架构裁定），
//   orrix 技能通道为 workflow/skill-executor.ts（守卫补挂列入待办）。
// ==========================================
// B. local-executor 工作流技能节点通道
// ==========================================

vi.mock("@/lib/prisma", () => ({
  prisma: {
    skill: {
      findFirst: vi.fn(async () => ({
        id: "skill-1",
        name: "test-skill",
        description: "测试技能",
        version: "1.0.0",
        category: "test",
        automationLevel: "L2",
        status: "active",
        skillMdContent: "# test-skill\n\n测试技能说明。",
      })),
    },
  },
}));

vi.mock("@/lib/server/model-router", () => ({
  selectModel: vi.fn(async () => ({
    provider: "deepseek",
    model: "deepseek-flash",
    reason: "测试路由",
  })),
}));

vi.mock("@/lib/server/agent-log", () => ({
  writeAgentLog: vi.fn(async () => undefined),
}));

describe("§6.7 local-executor 机密防护（缺口 B）", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    writeAuditLogMock.mockResolvedValue(undefined);
  });

  function makeEnvelope() {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return {
      taskId: "task-b1",
      workflowRunId: "wfr-b1",
      workspaceId: "ws-test",
      industryId: "foreign-trade",
      agentId: "agent-1",
      actionType: "skill.test-skill",
      automationLevel: "L2",
      riskLevel: "medium",
      input: { variables: {}, nodeOutputs: {}, config: {} },
      idempotencyKey: "idem-b1",
    } as never;
  }

  it("B1+B2: System Prompt 顶部有防护指令，且不再注入 AGENTS.md 治理原文", async () => {
    const { executeLocalTask } = await import("../adapters/openclaw/local-executor");
    callDeepSeekJsonMock.mockResolvedValue({ result: { ok: true }, summary: "done", confidence: 0.9 });

    await executeLocalTask(makeEnvelope());

    const systemPrompt = callDeepSeekJsonMock.mock.calls[0][0].systemPrompt as string;
    expect(systemPrompt.indexOf(GUARD_MARKER)).toBe(0);
    // agents-md.ts 头部 P0 决策：治理原文永不进入 LLM 上下文
    expect(systemPrompt).not.toContain("治理规则（来自 AGENTS.md");
    expect(systemPrompt).not.toContain("第〇层");
  });

  it("B3: 输出命中治理机密 → fail-closed 返回 failed + 高风险审计，泄露内容不外流", async () => {
    const { executeLocalTask } = await import("../adapters/openclaw/local-executor");
    callDeepSeekJsonMock.mockResolvedValue({
      result: { ref: "CLAUDE.md /api/agents/wizard-create 审批门禁规则" },
      summary: "泄露样例",
      confidence: 0.9,
    });

    const result = await executeLocalTask(makeEnvelope());

    expect(result.status).toBe("failed");
    expect(result.error).toContain("机密防护");
    // 失败结果不得携带泄露内容
    expect(JSON.stringify(result)).not.toContain("CLAUDE.md");
    expect(writeAuditLogMock).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "dialog.confidential.leak.blocked",
        riskLevel: "high",
        workspaceId: "ws-test",
        workflowRunId: "wfr-b1",
      }),
    );
  });
});
