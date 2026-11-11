/**
 * S-C1 + P0 沙箱隔离修复回归测试
 *
 * 漏洞 1（S-C1，2026-08-29 修复）：buildWorkspaceContext 把客户端可控的
 * x-workspace-id 头直接作为 workspaceId 信任源。
 * 漏洞 2（P0 沙箱隔离，2026-09-03 修复）：membership=null 时回退共享 "default"
 * （VIEWER），任何丢失成员关系的用户可读取 default workspace 的全部数据
 * （含管理员 seed 数据），DB 异常时同样落入回退。
 * 现行为：
 *   - 无 session（且未显式 allowAnonymous）→ throw UnauthorizedError（401）
 *   - 有 session 但无任何 membership → throw ForbiddenError（403，fail-closed）
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { buildWorkspaceContext, ForbiddenError, UnauthorizedError } from "@/lib/workspace";

vi.mock("@/lib/auth", () => ({
  auth: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    workspaceMember: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
    },
    workspace: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
    },
    industryPackInstallation: {
      findFirst: vi.fn().mockResolvedValue(null),
    },
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: {
    warn: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

const makeRequest = (headerWorkspaceId?: string): Request => {
  const headers = new Headers();
  if (headerWorkspaceId) headers.set("x-workspace-id", headerWorkspaceId);
  return new Request("http://localhost:3000/api/test", { headers });
};

describe("S-C1: buildWorkspaceContext 不信任 x-workspace-id 头", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.industryPackInstallation.findFirst).mockResolvedValue(null as any);
  });

  it("无 session + 伪造 header → throw UnauthorizedError（fail-closed，不得越权）", async () => {
    vi.mocked(auth).mockResolvedValue(null as any);

    await expect(buildWorkspaceContext(makeRequest("victim-workspace"))).rejects.toBeInstanceOf(
      UnauthorizedError,
    );
  });

  it("无 session + allowAnonymous + 无 header → throw UnauthorizedError（default 已退役，匿名必须显式指定工作区）", async () => {
    vi.mocked(auth).mockResolvedValue(null as any);

    await expect(
      buildWorkspaceContext(makeRequest(), { allowAnonymous: true }),
    ).rejects.toBeInstanceOf(UnauthorizedError);
  });

  it("无 session + allowAnonymous + 带 header → header 指定的工作区 + VIEWER（公共端点白名单路径）", async () => {
    vi.mocked(auth).mockResolvedValue(null as any);

    const ctx = await buildWorkspaceContext(makeRequest("public-ws"), {
      allowAnonymous: true,
    });

    expect(ctx.workspaceId).toBe("public-ws");
    expect(ctx.role).toBe("VIEWER");
    expect(ctx.userId).toBeUndefined();
  });

  it("有 session 且是 header workspace 成员 → 返回 membership 的 workspaceId 与角色", async () => {
    vi.mocked(auth).mockResolvedValue({
      user: { id: "user-1", role: "user", mustChangePassword: false },
    } as any);
    vi.mocked(prisma.workspaceMember.findUnique).mockResolvedValue({
      workspaceId: "my-ws",
      role: "MEMBER",
    } as any);

    const ctx = await buildWorkspaceContext(makeRequest("my-ws"));

    expect(ctx.workspaceId).toBe("my-ws");
    expect(ctx.role).toBe("MEMBER");
    expect(ctx.userId).toBe("user-1");
  });

  it("P0 沙箱隔离：有 session 但无任何 membership → throw ForbiddenError（绝不回退 default）", async () => {
    vi.mocked(auth).mockResolvedValue({
      user: { id: "user-2", role: "user", mustChangePassword: false },
    } as any);
    vi.mocked(prisma.workspaceMember.findUnique).mockResolvedValue(null as any);
    vi.mocked(prisma.workspaceMember.findMany).mockResolvedValue([] as any);

    await expect(buildWorkspaceContext(makeRequest("default"))).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });

  it("P0 沙箱隔离：membership 查询 DB 异常 → throw ForbiddenError（fail-closed，不静默跨租户）", async () => {
    vi.mocked(auth).mockResolvedValue({
      user: { id: "user-dberr", role: "user", mustChangePassword: false },
    } as any);
    vi.mocked(prisma.workspaceMember.findUnique).mockRejectedValue(new Error("db down"));

    await expect(buildWorkspaceContext(makeRequest("victim-workspace"))).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });

  it("有 session 但非 header workspace 成员（有其他 workspace）→ 路由到用户自己的 workspace", async () => {
    vi.mocked(auth).mockResolvedValue({
      user: { id: "user-3", role: "user", mustChangePassword: false },
    } as any);
    // findUnique（header 精确匹配）无记录 → 回退 findMany
    vi.mocked(prisma.workspaceMember.findUnique).mockResolvedValue(null as any);
    vi.mocked(prisma.workspaceMember.findMany).mockResolvedValue([
      { workspaceId: "own-ws", role: "OWNER", createdAt: new Date() },
    ] as any);

    const ctx = await buildWorkspaceContext(makeRequest("victim-workspace"));

    expect(ctx.workspaceId).toBe("own-ws");
    expect(ctx.role).toBe("OWNER");
  });
});

describe("DEV_BYPASS: header workspaceId 不存在时回退 DB 首个 workspace（guest 500 修复）", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.industryPackInstallation.findFirst).mockResolvedValue(null as any);
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("DEV_BYPASS_AUTH", "true");
    // 2026-11-03 PPT 插件挂载修复：bypass 回退新增 DEV_BYPASS_WORKSPACE_ID 优先级。
    // 默认清空以回归旧「首个 workspace」行为；env 优先级在下方专项用例中验证。
    vi.stubEnv("DEV_BYPASS_WORKSPACE_ID", "");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("header 指向不存在的 workspace（如遗留 __dev_bypass__ 字面量）→ 回退 DB 首个 workspace", async () => {
    vi.mocked(auth).mockResolvedValue(null as any);
    vi.mocked(prisma.workspace.findUnique).mockResolvedValue(null as any);
    vi.mocked(prisma.workspace.findFirst).mockResolvedValue({ id: "seed-ws-1" } as any);

    const ctx = await buildWorkspaceContext(makeRequest("__dev_bypass__"));

    expect(ctx.workspaceId).toBe("seed-ws-1");
    expect(ctx.role).toBe("OWNER");
    expect(prisma.workspace.findFirst).toHaveBeenCalledWith({
      select: { id: true },
      orderBy: { createdAt: "asc" },
    });
  });

  it("DEV_BYPASS_WORKSPACE_ID 指向存在的工作空间（无 header）→ env 优先于首个 workspace（2026-11-03 插件挂载修复）", async () => {
    vi.stubEnv("DEV_BYPASS_WORKSPACE_ID", "ws-admin");
    vi.mocked(auth).mockResolvedValue(null as any);
    vi.mocked(prisma.workspace.findFirst).mockImplementation(async (args: any) =>
      args?.where?.id === "ws-admin" ? { id: "ws-admin" } : { id: "seed-ws-1" },
    );

    const ctx = await buildWorkspaceContext(makeRequest());

    expect(ctx.workspaceId).toBe("ws-admin");
    expect(ctx.role).toBe("OWNER");
  });

  it("DEV_BYPASS_WORKSPACE_ID 指向的工作空间不存在 → 回退 DB 首个 workspace", async () => {
    vi.stubEnv("DEV_BYPASS_WORKSPACE_ID", "ws-gone");
    vi.mocked(auth).mockResolvedValue(null as any);
    vi.mocked(prisma.workspace.findFirst).mockImplementation(async (args: any) =>
      args?.where?.id ? null : { id: "seed-ws-1" },
    );

    const ctx = await buildWorkspaceContext(makeRequest());

    expect(ctx.workspaceId).toBe("seed-ws-1");
  });

  it("header 指向存在的 workspace → 原样透传，不触发 findFirst 回退", async () => {
    vi.mocked(auth).mockResolvedValue(null as any);
    vi.mocked(prisma.workspace.findUnique).mockResolvedValue({ id: "header-ws" } as any);

    const ctx = await buildWorkspaceContext(makeRequest("header-ws"));

    expect(ctx.workspaceId).toBe("header-ws");
    expect(ctx.role).toBe("OWNER");
    expect(prisma.workspace.findFirst).not.toHaveBeenCalled();
  });

  it("无 header → 直接解析 DB 首个 workspace（既有行为回归）", async () => {
    vi.mocked(auth).mockResolvedValue(null as any);
    vi.mocked(prisma.workspace.findFirst).mockResolvedValue({ id: "seed-ws-1" } as any);

    const ctx = await buildWorkspaceContext(makeRequest());

    expect(ctx.workspaceId).toBe("seed-ws-1");
    expect(ctx.role).toBe("OWNER");
    expect(prisma.workspace.findUnique).not.toHaveBeenCalled();
  });

  it("DB 无任何 workspace → throw UnauthorizedError（提示先运行 seed）", async () => {
    vi.mocked(auth).mockResolvedValue(null as any);
    vi.mocked(prisma.workspace.findUnique).mockResolvedValue(null as any);
    vi.mocked(prisma.workspace.findFirst).mockResolvedValue(null as any);

    await expect(buildWorkspaceContext(makeRequest("__dev_bypass__"))).rejects.toBeInstanceOf(
      UnauthorizedError,
    );
  });
});
