import { describe, it, expect, vi, beforeEach } from "vitest";
import { GET } from "../route";

// mock server-only（Next.js 包，Vite 无法直接解析；env.ts 依赖它）
vi.mock("server-only", () => ({}));

// mock agent-wizard-service（POST 专用，GET 不使用；mock 以断开 env.ts → server-only 导入链）
vi.mock("@/lib/server/agent-wizard-service", () => ({
  createAgentFromWizard: vi.fn(),
  AgentWizardServiceError: class extends Error {},
}));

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

// mock workspace
vi.mock("@/lib/workspace", async () => {
  const actual = await vi.importActual<typeof import("@/lib/workspace-roles")>("@/lib/workspace-roles");
  return {
    ...actual,
    buildWorkspaceContext: vi.fn(() =>
      Promise.resolve({
        workspaceId: "ws-test-123",
        role: "ADMIN",
        userId: "u-test-123",
      })
    ),
    ForbiddenError: class extends Error {},
  };
});

const mockFindMany = vi.fn();
const mockGroupBy = vi.fn();
const mockSkillBindingFindMany = vi.fn();
const mockHarnessProposalCount = vi.fn();

// mock prisma
vi.mock("@/lib/prisma", () => ({
  prisma: {
    agent: {
      findMany: (...args: any[]) => mockFindMany(...args),
    },
    workflowRun: {
      groupBy: (...args: any[]) => mockGroupBy(...args),
    },
    skillBinding: {
      findMany: (...args: any[]) => mockSkillBindingFindMany(...args),
    },
    // P0-5：新增 harnessProposal.count mock（用于查询 pending skill_binding 提案）
    harnessProposal: {
      count: (...args: any[]) => mockHarnessProposalCount(...args),
    },
  },
}));

vi.mock("@/lib/server/agent-serializer", () => ({
  serializeAgent: (agent: any) => agent,
}));

vi.mock("@/lib/server/audit", () => ({
  actorFromSession: vi.fn(() => Promise.resolve("admin@hermesclaw.ai")),
  writeAuditLog: vi.fn(() => Promise.resolve({})),
}));

describe("GET /api/agents", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFindMany.mockResolvedValue([]);
    mockGroupBy.mockResolvedValue([]);
    // P0-5：默认无 pending 提案，无 bindSkills-only Agent
    mockHarnessProposalCount.mockResolvedValue(0);
  });

  it("无 skillId 时按 workspaceId 查询", async () => {
    const req = new Request("http://localhost/api/agents");
    const res = await GET(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(mockFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { workspaceId: "ws-test-123" },
      })
    );
  });

  it("有 skillId 时通过 SkillBinding 过滤 Agent", async () => {
    mockSkillBindingFindMany.mockResolvedValue([
      { agentId: "agent-1" },
      { agentId: "agent-2" },
    ]);
    // P0-5：mockFindMany 被调用两次
    // 第一次：查询所有 Agent 的 bindSkills（用于检测 bindSkills-only Agent）
    // 第二次：查询正式绑定的 Agent（返回给前端）
    mockFindMany
      .mockResolvedValueOnce([
        { id: "agent-1", bindSkills: JSON.stringify(["skill-1"]) },
        { id: "agent-2", bindSkills: JSON.stringify(["skill-1"]) },
      ])
      .mockResolvedValueOnce([
        { id: "agent-1", name: "Agent A" },
        { id: "agent-2", name: "Agent B" },
      ]);

    const req = new Request("http://localhost/api/agents?skillId=skill-1");
    const res = await GET(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(mockSkillBindingFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { skillId: "skill-1", workspaceId: "ws-test-123" },
        select: { agentId: true },
      })
    );
    expect(mockFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          workspaceId: "ws-test-123",
          id: { in: ["agent-1", "agent-2"] },
        },
      })
    );
    expect(body.data.agents).toHaveLength(2);
    // P0-5：返回三种绑定状态数据
    expect(body.data.pendingProposalCount).toBe(0);
    expect(body.data.unapprovedAgentCount).toBe(0);
  });

  it("skillId 无绑定时返回空数组", async () => {
    mockSkillBindingFindMany.mockResolvedValue([]);
    // P0-5：即便无 SkillBinding，仍会查询 agent.findMany 检查 bindSkills-only
    mockFindMany.mockResolvedValue([]);

    const req = new Request("http://localhost/api/agents?skillId=skill-empty");
    const res = await GET(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.agents).toEqual([]);
    // P0-5：无 SkillBinding 时，第二次 agent.findMany（查正式绑定）不被调用
    // 但第一次 agent.findMany（查 bindSkills-only）会被调用
    expect(mockFindMany).toHaveBeenCalledTimes(1);
  });

  it("P0-5：skillId 查询时返回 pendingProposalCount 与 unapprovedAgentCount", async () => {
    // 验证三种绑定状态数据正确返回
    mockSkillBindingFindMany.mockResolvedValue([
      { agentId: "agent-1" }, // 正式绑定
    ]);
    // 第一次 findMany：查询所有 Agent 的 bindSkills
    // agent-2 在 bindSkills JSON 引用 skill-1 但不在 SkillBinding 表中 → unapproved
    mockFindMany
      .mockResolvedValueOnce([
        { id: "agent-1", bindSkills: JSON.stringify(["skill-1"]) },
        { id: "agent-2", bindSkills: JSON.stringify(["skill-1"]) },
      ])
      // 第二次 findMany：查询正式绑定的 Agent
      .mockResolvedValueOnce([
        { id: "agent-1", name: "Agent A" },
      ]);
    // 1 个 pending 提案
    mockHarnessProposalCount.mockResolvedValue(2);

    const req = new Request("http://localhost/api/agents?skillId=skill-1");
    const res = await GET(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.agents).toHaveLength(1);
    expect(body.data.pendingProposalCount).toBe(2);
    expect(body.data.unapprovedAgentCount).toBe(1); // agent-2 是 bindSkills-only
  });

  it("P0-5：无 skillId 时不返回 pendingProposalCount / unapprovedAgentCount", async () => {
    const req = new Request("http://localhost/api/agents");
    const res = await GET(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.agents).toEqual([]);
    // 无 skillId 时不返回 P0-5 字段
    expect(body.data.pendingProposalCount).toBeUndefined();
    expect(body.data.unapprovedAgentCount).toBeUndefined();
    // harnessProposal.count 也不应被调用
    expect(mockHarnessProposalCount).not.toHaveBeenCalled();
  });
});
