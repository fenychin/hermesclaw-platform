import { describe, it, expect, vi, beforeEach } from "vitest";
import { GET } from "../route";

// 2026-08-29 审计收敛：路由加 requireGlobalAdmin 后以 User.role === "admin"
// （小写，大小写敏感）判定；用可变状态按用例切换会话角色
const mockAuthState = vi.hoisted(() => ({ role: "admin" as string | undefined }));

// mock auth
vi.mock("@/lib/auth", () => ({
  auth: vi.fn(async () => ({
    user: {
      email: "admin@hermesclaw.ai",
      role: mockAuthState.role,
    },
  })),
}));

// mock logger
vi.mock("@/lib/logger", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

// mock buildWorkspaceContext + 保留 hasMinRole 真实实现（api-handler 依赖）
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
const mockCount = vi.fn();

// mock prisma
vi.mock("@/lib/prisma", () => ({
  prisma: {
    auditLog: {
      findMany: (...args: any[]) => mockFindMany(...args),
      count: (...args: any[]) => mockCount(...args),
    },
    $transaction: vi.fn((promises: any[]) => Promise.all(promises)),
  },
}));

describe("GET /api/audit API 路由测试", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAuthState.role = "admin";
    mockFindMany.mockResolvedValue([
      {
        id: "audit-1",
        actor: "admin@example.com",
        action: "agent.create",
        targetType: "agent",
        targetId: "agent-1",
        triggeredBy: "user",
        status: "success",
        createdAt: new Date("2026-06-06T12:00:00Z"),
      },
    ]);
    mockCount.mockResolvedValue(100);
  });

  it("默认参数时正确加载并进行 workspaceId 隔离", async () => {
    const req = new Request("http://localhost/api/audit");
    const res = await GET(req);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.success).toBe(true);
    expect(body.data.logs).toHaveLength(1);
    expect(body.data.total).toBe(100);

    // 默认分页
    expect(mockFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { workspaceId: "ws-test-123" },
        skip: 0,
        take: 100,
        orderBy: { createdAt: "desc" },
      })
    );
  });

  it("正确处理 page 和 limit 分页参数", async () => {
    const req = new Request("http://localhost/api/audit?page=3&limit=20");
    await GET(req);

    expect(mockFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        skip: 40,
        take: 20,
      })
    );
  });

  it("支持对 riskLevel / actor / action / status / targetType 的精准过滤", async () => {
    const req = new Request(
      "http://localhost/api/audit?riskLevel=high&actor=admin@example.com&status=success"
    );
    await GET(req);

    expect(mockFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          workspaceId: "ws-test-123",
          riskLevel: "high",
          actor: "admin@example.com",
          status: "success",
        }),
      })
    );
  });

  it("支持 query 参数进行多字段模糊匹配", async () => {
    const req = new Request("http://localhost/api/audit?query=create");
    await GET(req);

    expect(mockFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          workspaceId: "ws-test-123",
          OR: [
            { actor: { contains: "create" } },
            { action: { contains: "create" } },
            { targetType: { contains: "create" } },
            { detail: { contains: "create" } },
          ],
        }),
      })
    );
  });

  it("当数据库抛错时安全返回 500 错误响应", async () => {
    mockFindMany.mockRejectedValue(new Error("Connection refused"));
    const req = new Request("http://localhost/api/audit");
    const res = await GET(req);
    const body = await res.json();

    expect(res.status).toBe(500);
    expect(body.success).toBe(false);
    expect(body.error).toBe("服务器内部错误");
  });

  // 2026-08-29 审计收敛：审计日志仅全局管理员可读
  it("非全局管理员（role=member）读取审计日志被 403 拒绝且不触达数据库", async () => {
    mockAuthState.role = "member";
    const req = new Request("http://localhost/api/audit");
    const res = await GET(req);
    const body = await res.json();

    expect(res.status).toBe(403);
    expect(body.success).toBe(false);
    expect(body.error).toBe("RBAC_DENIED");
    expect(mockFindMany).not.toHaveBeenCalled();
  });

  it("requireGlobalAdmin 判定大小写敏感（role=ADMIN 大写被拒，防 workspace 角色绕过）", async () => {
    mockAuthState.role = "ADMIN";
    const req = new Request("http://localhost/api/audit");
    const res = await GET(req);
    const body = await res.json();

    expect(res.status).toBe(403);
    expect(body.success).toBe(false);
    expect(body.error).toBe("RBAC_DENIED");
  });
});
