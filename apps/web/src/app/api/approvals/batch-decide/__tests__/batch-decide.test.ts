/**
 * 批量决策 API 测试（POST /api/approvals/batch-decide）
 *
 * 长期红线：
 * - 混入重要级（high 风险 / L4 / 提案类 / 高危 triggerReason）→ 整单 403 拒绝并点名
 * - 非 pending（已批准/已拒绝/已过期）不可入批量
 * - 逐项子请求复用单条 decide 处理器（状态机+审计不复制）
 * - ids 超上限/非法形态 → 400
 * - 汇总审计 APPROVAL_BATCH_DECIDED 写入
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

// ── Mock：prisma（分级预检查询）────────────────────────────────

const checkpointRows = new Map<string, Record<string, unknown>>();
const auditWrites: Array<Record<string, unknown>> = [];

vi.mock("@/lib/prisma", () => ({
  prisma: {
    approvalCheckpoint: {
      findMany: vi.fn(async ({ where }: { where: { checkpointId: { in: string[] }; workspaceId: string } }) =>
        where.checkpointId.in
          .map((id) => checkpointRows.get(id))
          .filter((r): r is Record<string, unknown> => !!r)
          .filter((r) => r.workspaceId === where.workspaceId),
      ),
    },
  },
}));

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: vi.fn(async (input: Record<string, unknown>) => {
    auditWrites.push(input);
  }),
}));

// 屏蔽测试 setup 泄漏的全局 workspace mock：withRBAC 内部 buildWorkspaceContext
// 直接命中我们的测试租户上下文（OWNER），不让 fail-closed 门禁抢跑
vi.mock("@/lib/workspace", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/workspace")>();
  return {
    ...actual,
    buildWorkspaceContext: vi.fn(async () => ({
      workspaceId: "ws-batch-test",
      role: "OWNER",
      userId: "user-admin-1",
      industryId: "foreign-trade",
      mustChangePassword: false,
    })),
  };
});

// ── Mock：单条 decide 处理器（记录子请求，按 checkpointId 模拟结果）────────

const decideCalls: Array<{ id: string; decision: string; confirm: boolean }> = [];

vi.mock("@/app/api/approvals/[id]/decide/route", () => ({
  // 与真实 withRBAC 导出一致的两参签名：(request, routeContext)
  POST: vi.fn(async (request: Request, routeContext: { params: Promise<{ id: string }> }) => {
    const { id } = await routeContext.params;
    const body = (await request.json()) as { decision: string; confirm: boolean };
    decideCalls.push({ id, decision: body.decision, confirm: body.confirm });
    if (id === "acp-not-found") {
      return Response.json({ success: false, error: "Checkpoint not found" }, { status: 404 });
    }
    return Response.json({
      success: true,
      data: { checkpointId: id, decision: body.decision },
    });
  }),
}));

// ── 被测路由（mock 生效后 import）────────────────────────────────

import { POST } from "@/app/api/approvals/batch-decide/route";

const CTX = { workspaceId: "ws-batch-test", role: "OWNER", userId: "user-admin-1" } as never;
const REQ_BASE = "http://localhost:3000/api/approvals/batch-decide";

function makeRequest(body: unknown) {
  return new Request(REQ_BASE, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost:3000" },
    body: JSON.stringify(body),
  }) as never as Request;
}

beforeEach(() => {
  checkpointRows.clear();
  auditWrites.length = 0;
  decideCalls.length = 0;
});

describe("POST /api/approvals/batch-decide · 分级红线", () => {
  it("长期红线：混入 high 风险审批 → 整单 403 并点名，绝不产生任何子决策", async () => {
    checkpointRows.set("acp-standard-1", {
      checkpointId: "acp-standard-1", workspaceId: "ws-batch-test",
      riskLevel: "medium", automationLevel: "L3", triggerReason: "manual.escalation", decision: "pending",
    });
    checkpointRows.set("acp-critical-1", {
      checkpointId: "acp-critical-1", workspaceId: "ws-batch-test",
      riskLevel: "high", automationLevel: "L3", triggerReason: "risk.level.high", decision: "pending",
    });

    const res = await POST(
      makeRequest({ ids: ["acp-standard-1", "acp-critical-1"], decision: "approved", confirm: true }),
      CTX,
    );
    expect(res.status).toBe(403);
    const json = await res.json();
    expect(json.blocked).toEqual(["acp-critical-1"]);
    expect(decideCalls).toHaveLength(0);
  });

  it("长期红线：混入 L4 / 提案类 / 非 pending → 整单 403", async () => {
    checkpointRows.set("acp-l4", {
      checkpointId: "acp-l4", workspaceId: "ws-batch-test",
      riskLevel: "medium", automationLevel: "L4", triggerReason: "manual.escalation", decision: "pending",
    });
    checkpointRows.set("acp-proposal", {
      checkpointId: "acp-proposal", workspaceId: "ws-batch-test",
      riskLevel: "low", automationLevel: "L1", triggerReason: "eval.window.adaptive",
      decision: "pending", proposalId: "prop-1",
    });
    checkpointRows.set("acp-already-done", {
      checkpointId: "acp-already-done", workspaceId: "ws-batch-test",
      riskLevel: "medium", automationLevel: "L3", triggerReason: "manual.escalation", decision: "approved",
    });

    for (const id of ["acp-l4", "acp-proposal", "acp-already-done"]) {
      const res = await POST(makeRequest({ ids: [id], decision: "approved", confirm: true }), CTX);
      expect(res.status).toBe(403);
    }
    expect(decideCalls).toHaveLength(0);
  });

  it("全部 standard pending → 逐项子决策成功并返回计数", async () => {
    checkpointRows.set("acp-s1", {
      checkpointId: "acp-s1", workspaceId: "ws-batch-test",
      riskLevel: "medium", automationLevel: "L3", triggerReason: "manual.escalation", decision: "pending",
    });
    checkpointRows.set("acp-s2", {
      checkpointId: "acp-s2", workspaceId: "ws-batch-test",
      riskLevel: "low", automationLevel: "L2", triggerReason: "skill.draft.review", decision: "pending",
    });

    const res = await POST(
      makeRequest({ ids: ["acp-s1", "acp-s2"], decision: "approved", confirm: true }),
      CTX,
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data.okCount).toBe(2);
    expect(json.data.failCount).toBe(0);
    expect(decideCalls).toHaveLength(2);
    expect(decideCalls.every((c) => c.decision === "approved" && c.confirm === true)).toBe(true);
    // 汇总审计已写
    expect(auditWrites.some((a) => a.action === "approval.batch.decided")).toBe(true);
  });

  it("单个子项失败（404）不影响其余项，逐项报告错误", async () => {
    checkpointRows.set("acp-s1", {
      checkpointId: "acp-s1", workspaceId: "ws-batch-test",
      riskLevel: "medium", automationLevel: "L3", triggerReason: "manual.escalation", decision: "pending",
    });

    const res = await POST(
      makeRequest({ ids: ["acp-s1", "acp-not-found"], decision: "approved", confirm: true }),
      CTX,
    );
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data.okCount).toBe(1);
    expect(json.data.failCount).toBe(1);
    const failed = json.data.results.find((r: { checkpointId: string }) => r.checkpointId === "acp-not-found");
    expect(failed.ok).toBe(false);
    expect(failed.error).toContain("Checkpoint not found");
  });

  it("非法入参：空数组/非字符串项/超上限 → 400", async () => {
    const empty = await POST(makeRequest({ ids: [], decision: "approved" }), CTX);
    expect(empty.status).toBe(400);

    const badType = await POST(makeRequest({ ids: [123], decision: "approved" }), CTX);
    expect(badType.status).toBe(400);

    const tooMany = await POST(
      makeRequest({ ids: Array.from({ length: 51 }, (_, i) => `acp-${i}`), decision: "approved" }),
      CTX,
    );
    expect(tooMany.status).toBe(400);
    expect(decideCalls).toHaveLength(0);
  });

  it("批量拒绝：decision=rejected 正常透传给子决策", async () => {
    checkpointRows.set("acp-s1", {
      checkpointId: "acp-s1", workspaceId: "ws-batch-test",
      riskLevel: "medium", automationLevel: "L3", triggerReason: "manual.escalation", decision: "pending",
    });

    const res = await POST(makeRequest({ ids: ["acp-s1"], decision: "rejected", confirm: true }), CTX);
    expect(res.status).toBe(200);
    expect(decideCalls[0]?.decision).toBe("rejected");
  });
});
