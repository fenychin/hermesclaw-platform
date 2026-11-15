/**
 * /api/diagnosis/proposals/[id] 路由契约测试（历史方案库 U/D 增删改查）
 *
 * 覆盖：GET 详情 / PATCH 重命名 / DELETE 删除 / 跨 workspace 404 防枚举
 */

import { describe, expect, it, vi, beforeEach } from "vitest";
import { GET, PATCH, DELETE } from "../route";

const findFirstMock = vi.fn();
const updateMock = vi.fn();
const deleteMock = vi.fn();

vi.mock("@/lib/workspace", () => ({
  buildWorkspaceContext: vi.fn(() =>
    Promise.resolve({ workspaceId: "ws-test", role: "OWNER", userId: "u-test" }),
  ),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    compassProposal: {
      findFirst: (...args: unknown[]) => findFirstMock(...args),
      update: (...args: unknown[]) => updateMock(...args),
      delete: (...args: unknown[]) => deleteMock(...args),
    },
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

function ctx(): { params: Promise<{ id: string }> } {
  return { params: Promise.resolve({ id: "prop-1" }) };
}

beforeEach(() => {
  findFirstMock.mockReset();
  updateMock.mockReset();
  deleteMock.mockReset();
});

describe("/api/diagnosis/proposals/[id]", () => {
  it("GET：命中返回全文记录", async () => {
    findFirstMock.mockReturnValue({ id: "prop-1", planMarkdown: "# 方案" });
    const res = await GET(new Request("http://localhost/x"), ctx());
    expect(res.status).toBe(200);
    const body = (await res.json()) as { proposal: { id: string } };
    expect(body.proposal.id).toBe("prop-1");
    // workspace 隔离过滤生效
    const arg = findFirstMock.mock.calls[0][0] as { where: { workspaceId: string } };
    expect(arg.where.workspaceId).toBe("ws-test");
  });

  it("GET：跨 workspace / 不存在 → 404 防枚举", async () => {
    findFirstMock.mockReturnValue(null);
    const res = await GET(new Request("http://localhost/x"), ctx());
    expect(res.status).toBe(404);
  });

  it("PATCH：重命名成功（标题 trim 后落库）", async () => {
    findFirstMock.mockReturnValue({ id: "prop-1" });
    updateMock.mockReturnValue({ id: "prop-1", title: "新标题" });
    const res = await PATCH(
      new Request("http://localhost/x", {
        method: "PATCH",
        body: JSON.stringify({ title: "  新标题  " }),
      }),
      ctx(),
    );
    expect(res.status).toBe(200);
    const arg = updateMock.mock.calls[0][0] as { where: { id: string }; data: { title: string } };
    expect(arg.where.id).toBe("prop-1");
    expect(arg.data.title).toBe("新标题");
  });

  it("PATCH：空标题 → 400", async () => {
    const res = await PATCH(
      new Request("http://localhost/x", {
        method: "PATCH",
        body: JSON.stringify({ title: "   " }),
      }),
      ctx(),
    );
    expect(res.status).toBe(400);
    expect(updateMock).not.toHaveBeenCalled();
  });

  it("PATCH：跨 workspace → 404 且不执行更新", async () => {
    findFirstMock.mockReturnValue(null);
    const res = await PATCH(
      new Request("http://localhost/x", {
        method: "PATCH",
        body: JSON.stringify({ title: "改" }),
      }),
      ctx(),
    );
    expect(res.status).toBe(404);
    expect(updateMock).not.toHaveBeenCalled();
  });

  it("DELETE：删除成功；跨 workspace → 404 且不执行删除", async () => {
    findFirstMock.mockReturnValue({ id: "prop-1" });
    deleteMock.mockResolvedValue({ title: "测试方案", country: "hk", packageMode: "growth_4x" });
    const res = await DELETE(new Request("http://localhost/x", { method: "DELETE" }), ctx());
    expect(res.status).toBe(200);
    expect(deleteMock).toHaveBeenCalledTimes(1);

    findFirstMock.mockReturnValue(null);
    const res2 = await DELETE(new Request("http://localhost/x", { method: "DELETE" }), ctx());
    expect(res2.status).toBe(404);
    expect(deleteMock).toHaveBeenCalledTimes(1);
  });
});
