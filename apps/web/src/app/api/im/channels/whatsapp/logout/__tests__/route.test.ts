/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  findMany: vi.fn(),
  deleteAccount: vi.fn(async () => ({})),
  logoutWhatsApp: vi.fn(async () => {}),
  actorFromSession: vi.fn(async () => "admin@test"),
  writeAuditLog: vi.fn(async () => ({})),
  buildWorkspaceContext: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    imChannelAccount: {
      findMany: mocks.findMany,
      delete: mocks.deleteAccount,
    },
  },
}));

vi.mock("@/lib/workspace", () => ({
  buildWorkspaceContext: mocks.buildWorkspaceContext,
  ForbiddenError: class ForbiddenError extends Error {},
  requireWritable: vi.fn(),
}));

vi.mock("@/lib/server/audit", () => ({
  actorFromSession: mocks.actorFromSession,
  writeAuditLog: mocks.writeAuditLog,
}));

vi.mock("@/lib/server/im/whatsapp-qr-login", () => ({
  logoutWhatsApp: mocks.logoutWhatsApp,
  whatsAppQrHttpStatus: () => 503,
  WhatsAppQrUnavailableError: class WhatsAppQrUnavailableError extends Error {
    reason = "gateway_disabled" as const;
  },
}));

import { POST } from "../route";

function request(body: Record<string, unknown>) {
  return new Request("http://localhost/api/im/channels/whatsapp/logout", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function jsonData(res: Response): Promise<any> {
  const json = await res.json();
  return json?.data ?? json;
}

describe("POST /api/im/channels/whatsapp/logout", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.deleteAccount.mockResolvedValue({});
  });

  it("[长期红线] ADMIN + force：跨工作区清理全部 WhatsApp 个人入口行", async () => {
    mocks.buildWorkspaceContext.mockResolvedValue({
      workspaceId: "ws-1",
      role: "ADMIN",
      userId: "u-1",
    });
    mocks.findMany.mockResolvedValue([
      { id: "acc-1", workspaceId: "ws-1" },
      { id: "acc-2", workspaceId: "ws-2" },
    ]);

    const res = await POST(request({ confirm: true, force: true }));
    expect(res.status).toBe(200);
    const body = await jsonData(res);
    expect(body.loggedOut).toBe(true);
    expect(body.force).toBe(true);
    expect(body.cleanedRows).toBe(2);
    expect(mocks.logoutWhatsApp).toHaveBeenCalledTimes(1);
    expect(mocks.deleteAccount).toHaveBeenCalledTimes(2);
    expect(mocks.writeAuditLog).toHaveBeenCalledTimes(2);
    const firstAudit = mocks.writeAuditLog.mock.calls[0][0] as any;
    expect(firstAudit.riskLevel).toBe("high");
    expect(firstAudit.contextSnapshot.action).toBe("qr.logout.force");
  });

  it("[长期红线] 非 ADMIN 不能 force（防止踢掉其他工作区全局账号）", async () => {
    mocks.buildWorkspaceContext.mockResolvedValue({
      workspaceId: "ws-1",
      role: "MEMBER",
      userId: "u-1",
    });
    mocks.findMany.mockResolvedValue([{ id: "acc-2", workspaceId: "ws-2" }]);

    const res = await POST(request({ confirm: true, force: true }));
    expect(res.status).toBe(403);
    expect(mocks.logoutWhatsApp).not.toHaveBeenCalled();
  });

  it("[长期红线] 普通解绑遇到外部工作区行：403 并提示管理员强制断开", async () => {
    mocks.buildWorkspaceContext.mockResolvedValue({
      workspaceId: "ws-1",
      role: "MEMBER",
      userId: "u-1",
    });
    mocks.findMany.mockResolvedValue([{ id: "acc-2", workspaceId: "ws-2" }]);

    const res = await POST(request({ confirm: true }));
    expect(res.status).toBe(403);
    const body = await jsonData(res);
    expect(body.error).toContain("强制断开");
    expect(mocks.logoutWhatsApp).not.toHaveBeenCalled();
  });

  it("成员解绑本工作区自己的账号：正常执行且只删本区行", async () => {
    mocks.buildWorkspaceContext.mockResolvedValue({
      workspaceId: "ws-1",
      role: "MEMBER",
      userId: "u-1",
    });
    mocks.findMany.mockResolvedValue([{ id: "acc-1", workspaceId: "ws-1" }]);

    const res = await POST(request({ confirm: true }));
    expect(res.status).toBe(200);
    const body = await jsonData(res);
    expect(body.cleanedRows).toBe(1);
    expect(mocks.logoutWhatsApp).toHaveBeenCalledTimes(1);
    expect(mocks.deleteAccount).toHaveBeenCalledWith({ where: { id: "acc-1" } });
  });

  it("[长期红线] ADMIN 普通解绑遇到外部行也要求 force（避免留下外部孤儿行）", async () => {
    mocks.buildWorkspaceContext.mockResolvedValue({
      workspaceId: "ws-1",
      role: "ADMIN",
      userId: "u-1",
    });
    mocks.findMany.mockResolvedValue([
      { id: "acc-1", workspaceId: "ws-1" },
      { id: "acc-2", workspaceId: "ws-2" },
    ]);

    const res = await POST(request({ confirm: true, force: false }));
    expect(res.status).toBe(403);
    expect(mocks.logoutWhatsApp).not.toHaveBeenCalled();
    expect(mocks.deleteAccount).not.toHaveBeenCalled();
  });
});
