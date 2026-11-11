/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  findUnique: vi.fn(),
  saveOpenClaw: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    imChannelAccount: { findUnique: mocks.findUnique },
  },
}));

vi.mock("@/lib/server/api-handler", () => ({
  withRBAC: (handler: any, _role: string) => {
    return async (req: Request, _ctx: any, routeContext: any) =>
      handler(req, { workspaceId: "ws-1", role: "MEMBER", userId: "u-1" }, routeContext);
  },
}));

vi.mock("@/lib/server/notification-channels/store", () => ({
  saveOpenClaw: mocks.saveOpenClaw,
}));

import { POST } from "../route";

function request(body: Record<string, unknown>) {
  return new Request("http://localhost/api/notification-channels/openclaw", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function routeContext() {
  return { params: Promise.resolve({ type: "openclaw" }) };
}

describe("POST /api/notification-channels/[type] — WhatsApp 投递门禁", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.saveOpenClaw.mockReturnValue({
      type: "openclaw",
      status: "connected",
      externalId: "whatsapp",
      channelTarget: "+14155238886",
    });
  });

  it("[长期红线] WhatsApp 未在 IM 渠道接入 → 409，不写假 connected", async () => {
    mocks.findUnique.mockResolvedValue(null);

    const res = await POST(request({ channel: "whatsapp", target: "+14155238886" }), null, routeContext());
    expect(res.status).toBe(409);
    expect(mocks.saveOpenClaw).not.toHaveBeenCalled();
  });

  it("[长期红线] WhatsApp 账号存在但 disabled → 409", async () => {
    mocks.findUnique.mockResolvedValue({ enabled: false });

    const res = await POST(request({ channel: "whatsapp", target: "+14155238886" }), null, routeContext());
    expect(res.status).toBe(409);
    expect(mocks.saveOpenClaw).not.toHaveBeenCalled();
  });

  it("WhatsApp 已接入 + E.164 目标 → 保存成功", async () => {
    mocks.findUnique.mockResolvedValue({ enabled: true });

    const res = await POST(request({ channel: "whatsapp", target: "+14155238886" }), null, routeContext());
    expect(res.status).toBe(200);
    expect(mocks.findUnique).toHaveBeenCalledWith({
      where: {
        workspaceId_channel_purpose: {
          workspaceId: "ws-1",
          channel: "whatsapp",
          purpose: "personal",
        },
      },
      select: { enabled: true },
    });
    expect(mocks.saveOpenClaw).toHaveBeenCalledWith("ws-1", "whatsapp", "+14155238886");
  });

  it("WhatsApp 目标不是 E.164 → 400", async () => {
    const res = await POST(request({ channel: "whatsapp", target: "abc" }), null, routeContext());
    expect(res.status).toBe(400);
    expect(mocks.findUnique).not.toHaveBeenCalled();
  });

  it("Telegram 等其它海外渠道不受 WhatsApp 门禁影响", async () => {
    const res = await POST(request({ channel: "telegram", target: "123456789" }), null, routeContext());
    expect(res.status).toBe(200);
    expect(mocks.findUnique).not.toHaveBeenCalled();
    expect(mocks.saveOpenClaw).toHaveBeenCalledWith("ws-1", "telegram", "123456789");
  });
});
