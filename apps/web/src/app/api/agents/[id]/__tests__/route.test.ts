import { describe, it, expect, vi, beforeEach } from "vitest";
import { GET, PATCH } from "../route";

vi.mock("@/lib/auth", () => ({
  auth: vi.fn(() => Promise.resolve({ user: { email: "admin@hermesclaw.ai" } })),
}));

vi.mock("@/lib/logger", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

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
    ForbiddenError: class extends Error {},
  };
});

const mockFindUnique = vi.fn();
const mockUpdate = vi.fn();
const mockFindMany = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    agent: {
      findUnique: (...args: any[]) => mockFindUnique(...args),
      update: (...args: any[]) => mockUpdate(...args),
    },
    harnessProposal: {
      findMany: (...args: any[]) => mockFindMany(...args),
    },
  },
}));

vi.mock("@/lib/server/agent-serializer", () => ({
  serializeAgent: (agent: any) => agent,
}));

vi.mock("@/lib/server/audit", () => ({
  actorFromSession: vi.fn(() => Promise.resolve("admin@hermesclaw.ai")),
  writeAuditLog: vi.fn(() => Promise.resolve({})),
  createAuditEntry: vi.fn(() => Promise.resolve({ auditId: "audit-1", ok: true })),
  updateAuditEntry: vi.fn(() => Promise.resolve({})),
}));

vi.mock("@/lib/server/agent-log", () => ({
  writeAgentLog: vi.fn(() => Promise.resolve({})),
}));

function createPatchRequest(id: string, body: Record<string, unknown>) {
  return new Request(`http://localhost/api/agents/${id}`, {
    method: "PATCH",
    body: JSON.stringify(body),
  });
}

describe("PATCH /api/agents/[id]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFindUnique.mockResolvedValue({
      id: "agent-1",
      workspaceId: "ws-test-123",
      name: "Test Agent",
      status: "idle",
      automationLevel: "L2",
    });
    mockUpdate.mockImplementation((args: any) =>
      Promise.resolve({
        id: "agent-1",
        workspaceId: "ws-test-123",
        name: "Test Agent",
        status: args.data.status ?? "idle",
        automationLevel: "L2",
      })
    );
    mockFindMany.mockResolvedValue([]);
  });

  it("启动智能体成功", async () => {
    const req = createPatchRequest("agent-1", { status: "running" });
    const res = await PATCH(req, { params: Promise.resolve({ id: "agent-1" }) } as { params: Promise<{ id: string }> });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.agent.status).toBe("running");
  });

  it("Harness 为 draft 时启动失败并提示原因", async () => {
    mockFindMany.mockResolvedValue([
      {
        id: "hp-1",
        status: "draft",
        affectedAgents: JSON.stringify(["agent-1"]),
        createdAt: new Date(),
      },
    ]);

    const req = createPatchRequest("agent-1", { status: "running" });
    const res = await PATCH(req, { params: Promise.resolve({ id: "agent-1" }) } as { params: Promise<{ id: string }> });
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.success).toBe(false);
    expect(body.error).toMatch(/Harness 尚未激活/);
  });

  it("Harness 为 active 时启动成功", async () => {
    mockFindMany.mockResolvedValue([
      {
        id: "hp-1",
        status: "active",
        affectedAgents: JSON.stringify(["agent-1"]),
        createdAt: new Date(),
      },
    ]);

    const req = createPatchRequest("agent-1", { status: "running" });
    const res = await PATCH(req, { params: Promise.resolve({ id: "agent-1" }) } as { params: Promise<{ id: string }> });
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.agent.status).toBe("running");
  });

  it("非法状态转移返回 409", async () => {
    const req = createPatchRequest("agent-1", { status: "error" });
    const res = await PATCH(req, { params: Promise.resolve({ id: "agent-1" }) } as { params: Promise<{ id: string }> });
    const body = await res.json();

    expect(res.status).toBe(409);
    expect(body.success).toBe(false);
  });

  it("请求体验证失败返回 400", async () => {
    const req = createPatchRequest("agent-1", { status: "invalid" });
    const res = await PATCH(req, { params: Promise.resolve({ id: "agent-1" }) } as { params: Promise<{ id: string }> });

    expect(res.status).toBe(400);
  });
});
