/**
 * S-C1 修复回归测试（2026-08-29 预览版发布阻断项）
 *
 * 漏洞：buildWorkspaceContext 在缓存未命中路径上把客户端可控的
 * x-workspace-id 头直接作为 workspaceId 信任源：
 *   1. 无 session 时 → workspaceId = header 值 + role=VIEWER（跨租户只读越权）
 *   2. 有 session 但 membership=null 时 → 仅打日志，未回滚 header 值
 * 修复：初始值一律 "default"，仅在 DB 验证 membership 后才允许指向 header workspace。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { buildWorkspaceContext } from "@/lib/workspace";

vi.mock("@/lib/auth", () => ({
  auth: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    workspaceMember: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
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

  it("无 session + 伪造 header → 强制回退 default，不得越权读取 header 指向的 workspace", async () => {
    vi.mocked(auth).mockResolvedValue(null as any);

    const ctx = await buildWorkspaceContext(makeRequest("victim-workspace"));

    expect(ctx.workspaceId).toBe("default");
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

  it("有 session 但无任何 membership → 回退 default（修复前会保留 header 值）", async () => {
    vi.mocked(auth).mockResolvedValue({
      user: { id: "user-2", role: "user", mustChangePassword: false },
    } as any);
    vi.mocked(prisma.workspaceMember.findUnique).mockResolvedValue(null as any);
    vi.mocked(prisma.workspaceMember.findMany).mockResolvedValue([] as any);

    const ctx = await buildWorkspaceContext(makeRequest("victim-workspace"));

    expect(ctx.workspaceId).toBe("default");
    expect(ctx.role).toBe("VIEWER");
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
