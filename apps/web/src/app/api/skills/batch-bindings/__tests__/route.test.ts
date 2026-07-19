/**
 * POST /api/skills/batch-bindings 单元测试
 * P1-3 修复（2026-07-19）：验证批量查询 skill→agent 绑定的正确性与边界条件。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { POST } from "../route";

// mock auth
vi.mock("@/lib/auth", () => ({
  auth: vi.fn(() => Promise.resolve({ user: { email: "admin@hermesclaw.ai" } })),
}));

// mock logger
vi.mock("@/lib/logger", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

// mock workspace —— 必须用 importActual 保留 WorkspaceContext 类型与 workspace-roles 真实实现
vi.mock("@/lib/workspace", async () => {
  const actual = await vi.importActual<typeof import("@/lib/workspace-roles")>("@/lib/workspace-roles");
  return {
    ...actual,
    buildWorkspaceContext: vi.fn(() =>
      Promise.resolve({
        workspaceId: "ws-test-123",
        role: "MEMBER",
        userId: "u-test-123",
      })
    ),
  };
});

// mock prisma.skillBinding.findMany
const mockFindMany = vi.fn();
vi.mock("@/lib/prisma", () => ({
  prisma: {
    skillBinding: {
      findMany: (...args: any[]) => mockFindMany(...args),
    },
  },
}));

describe("POST /api/skills/batch-bindings", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("正常返回多个 skillId 的绑定列表，聚合为 bindingsBySkill", async () => {
    mockFindMany.mockResolvedValue([
      {
        skillId: "skill-a",
        agentId: "agent-1",
        approvalStatus: "approved",
        agent: { id: "agent-1", name: "Nina" },
      },
      {
        skillId: "skill-a",
        agentId: "agent-2",
        approvalStatus: "pending",
        agent: { id: "agent-2", name: "Rex" },
      },
      {
        skillId: "skill-b",
        agentId: "agent-1",
        approvalStatus: "approved",
        agent: { id: "agent-1", name: "Nina" },
      },
    ]);

    const req = new Request("http://localhost/api/skills/batch-bindings", {
      method: "POST",
      body: JSON.stringify({ skillIds: ["skill-a", "skill-b"] }),
    });
    const res = await POST(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.bindingsBySkill).toEqual({
      "skill-a": [
        { agentId: "agent-1", agentName: "Nina", approvalStatus: "approved" },
        { agentId: "agent-2", agentName: "Rex", approvalStatus: "pending" },
      ],
      "skill-b": [
        { agentId: "agent-1", agentName: "Nina", approvalStatus: "approved" },
      ],
    });

    // 验证 prisma 查询参数：scope 到 workspace、排除 rejected
    expect(mockFindMany).toHaveBeenCalledTimes(1);
    const callArg = mockFindMany.mock.calls[0][0];
    expect(callArg.where.skillId.in).toEqual(["skill-a", "skill-b"]);
    expect(callArg.where.workspaceId).toBe("ws-test-123");
    expect(callArg.where.approvalStatus.not).toBe("rejected");
  });

  it("skillIds 为空数组时返回 400 校验错误", async () => {
    const req = new Request("http://localhost/api/skills/batch-bindings", {
      method: "POST",
      body: JSON.stringify({ skillIds: [] }),
    });
    const res = await POST(req);
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.success).toBe(false);
    expect(mockFindMany).not.toHaveBeenCalled();
  });

  it("请求体非 JSON 时返回 400", async () => {
    const req = new Request("http://localhost/api/skills/batch-bindings", {
      method: "POST",
      body: "not-json",
    });
    const res = await POST(req);
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.success).toBe(false);
    expect(body.error).toContain("JSON");
  });

  it("skillIds 超过 200 上限时返回 400", async () => {
    const skillIds = Array.from({ length: 201 }, (_, i) => `skill-${i}`);
    const req = new Request("http://localhost/api/skills/batch-bindings", {
      method: "POST",
      body: JSON.stringify({ skillIds }),
    });
    const res = await POST(req);
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.success).toBe(false);
    expect(mockFindMany).not.toHaveBeenCalled();
  });

  it("查询结果为空时，每个 skillId 对应空数组（保持 key 存在）", async () => {
    mockFindMany.mockResolvedValue([]);

    const req = new Request("http://localhost/api/skills/batch-bindings", {
      method: "POST",
      body: JSON.stringify({ skillIds: ["skill-x", "skill-y"] }),
    });
    const res = await POST(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.bindingsBySkill).toEqual({
      "skill-x": [],
      "skill-y": [],
    });
  });

  it("agent 关联缺失时 fallback 到 agentId 作为 agentName", async () => {
    mockFindMany.mockResolvedValue([
      {
        skillId: "skill-a",
        agentId: "agent-orphan",
        approvalStatus: "approved",
        agent: null,
      },
    ]);

    const req = new Request("http://localhost/api/skills/batch-bindings", {
      method: "POST",
      body: JSON.stringify({ skillIds: ["skill-a"] }),
    });
    const res = await POST(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.bindingsBySkill["skill-a"]).toEqual([
      { agentId: "agent-orphan", agentName: "agent-orphan", approvalStatus: "approved" },
    ]);
  });
});
