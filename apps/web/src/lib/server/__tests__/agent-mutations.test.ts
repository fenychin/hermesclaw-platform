import { describe, it, expect, vi, beforeEach } from "vitest";
import { patchAgent, AgentMutationError } from "../agent-mutations";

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

vi.mock("@/lib/server/audit", () => ({
  actorFromSession: vi.fn(() => Promise.resolve("admin@hermesclaw.ai")),
  writeAuditLog: vi.fn(() => Promise.resolve({})),
  createAuditEntry: vi.fn(() => Promise.resolve({ auditId: "audit-1", ok: true })),
  updateAuditEntry: vi.fn(() => Promise.resolve({})),
}));

vi.mock("@/lib/server/agent-log", () => ({
  writeAgentLog: vi.fn(() => Promise.resolve({})),
}));

describe("patchAgent", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFindUnique.mockResolvedValue({
      id: "agent-1",
      workspaceId: "ws-1",
      name: "Test Agent",
      status: "idle",
      automationLevel: "L2",
    });
    mockUpdate.mockImplementation((args: any) => Promise.resolve({
      id: "agent-1",
      workspaceId: "ws-1",
      name: "Test Agent",
      status: args.data.status ?? "idle",
      automationLevel: "L2",
    }));
    mockFindMany.mockResolvedValue([]);
  });

  it("idle → running 状态转移成功（无 Harness 提案视为 none）", async () => {
    const result = await patchAgent("agent-1", "ws-1", { status: "running" });
    expect(result.status).toBe("running");
    expect(mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "agent-1" },
        data: expect.objectContaining({ status: "running" }),
      })
    );
  });

  it("running → paused 状态转移成功", async () => {
    mockFindUnique.mockResolvedValue({
      id: "agent-1",
      workspaceId: "ws-1",
      name: "Test Agent",
      status: "running",
      automationLevel: "L2",
    });
    const result = await patchAgent("agent-1", "ws-1", { status: "paused" });
    expect(result.status).toBe("paused");
  });

  it("非法状态转移被阻止（idle → error）", async () => {
    await expect(
      patchAgent("agent-1", "ws-1", { status: "error" })
    ).rejects.toBeInstanceOf(AgentMutationError);

    const err = await patchAgent("agent-1", "ws-1", { status: "error" }).catch((e) => e);
    expect(err.httpStatus).toBe(409);
    expect(err.message).toMatch(/idle → error 不是合法转移/);
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("Harness 为 draft 时启动被阻止", async () => {
    mockFindMany.mockResolvedValue([
      {
        id: "hp-1",
        status: "draft",
        affectedAgents: JSON.stringify(["agent-1"]),
        createdAt: new Date(),
      },
    ]);

    await expect(
      patchAgent("agent-1", "ws-1", { status: "running" })
    ).rejects.toBeInstanceOf(AgentMutationError);

    const err = await patchAgent("agent-1", "ws-1", { status: "running" }).catch((e) => e);
    expect(err.httpStatus).toBe(409);
    expect(err.message).toMatch(/Harness 尚未激活/);
    expect(mockUpdate).not.toHaveBeenCalled();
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

    const result = await patchAgent("agent-1", "ws-1", { status: "running" });
    expect(result.status).toBe("running");
  });

  it("Harness 为 canary 时启动被阻止", async () => {
    mockFindMany.mockResolvedValue([
      {
        id: "hp-1",
        status: "canary",
        affectedAgents: JSON.stringify(["agent-1"]),
        createdAt: new Date(),
      },
    ]);

    await expect(
      patchAgent("agent-1", "ws-1", { status: "running" })
    ).rejects.toBeInstanceOf(AgentMutationError);
  });

  it("智能体不存在时返回 404", async () => {
    mockFindUnique.mockResolvedValue(null);

    await expect(
      patchAgent("agent-1", "ws-1", { status: "running" })
    ).rejects.toBeInstanceOf(AgentMutationError);

    const err = await patchAgent("agent-1", "ws-1", { status: "running" }).catch((e) => e);
    expect(err.httpStatus).toBe(404);
  });
});
