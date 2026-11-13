/* eslint-disable @typescript-eslint/no-explicit-any */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  saveOpenClaw: vi.fn(),
  disconnect: vi.fn(),
  ensureLoaded: vi.fn(),
  resolveChannelCredentials: vi.fn(),
}));

vi.mock("@/lib/server/api-handler", () => ({
  withRBAC: (handler: any, _role: string) => {
    return async (req: Request, _ctx: any, routeContext: any) =>
      handler(req, { workspaceId: "ws-1", role: "MEMBER", userId: "u-1" }, routeContext);
  },
}));

vi.mock("@/lib/server/im/channel-accounts", () => ({
  resolveChannelCredentials: mocks.resolveChannelCredentials,
}));

// store（importOriginal 展开真实 normalizeWhatsappTarget 时）顶层 import prisma/logger，mock 掉
vi.mock("@/lib/prisma", () => ({ prisma: {} }));
vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

// normalizeWhatsappTarget 用真实实现（importOriginal 展开），
// 路由层的保存归一化行为（本机号自动补区号 / 第三方号码强制 E.164）由此保持真实覆盖；
// saveOpenClaw/disconnect/ensureLoaded 为外部副作用，mock 掉。
vi.mock("@/lib/server/notification-channels/store", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/server/notification-channels/store")>();
  return {
    ...actual,
    saveOpenClaw: mocks.saveOpenClaw,
    disconnect: mocks.disconnect,
    ensureLoaded: mocks.ensureLoaded,
  };
});

import { POST, DELETE } from "../route";

function request(body: Record<string, unknown>, method = "POST") {
  return new Request("http://localhost/api/notification-channels/openclaw", {
    method,
    headers: { "Content-Type": "application/json" },
    body: method === "DELETE" ? undefined : JSON.stringify(body),
  });
}

function routeContext(type = "openclaw") {
  return { params: Promise.resolve({ type }) };
}

describe("POST /api/notification-channels/[type] — WhatsApp 投递门禁", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.ensureLoaded.mockResolvedValue(undefined);
    mocks.saveOpenClaw.mockReturnValue({
      type: "openclaw",
      status: "connected",
      externalId: "whatsapp",
      channelTarget: "+14155238886",
    });
  });

  it("[长期红线] WhatsApp 未在 IM 渠道接入 → 409，不写假 connected", async () => {
    mocks.resolveChannelCredentials.mockResolvedValue(null);

    const res = await POST(request({ channel: "whatsapp", target: "+14155238886" }), null, routeContext());
    expect(res.status).toBe(409);
    expect(mocks.saveOpenClaw).not.toHaveBeenCalled();
  });

  it("[长期红线] WhatsApp 账号 disabled（凭据解析返回 null）→ 409", async () => {
    mocks.resolveChannelCredentials.mockResolvedValue(null);

    const res = await POST(request({ channel: "whatsapp", target: "+14155238886" }), null, routeContext());
    expect(res.status).toBe(409);
    expect(mocks.saveOpenClaw).not.toHaveBeenCalled();
  });

  it("WhatsApp 已接入 + E.164 目标 → 保存成功", async () => {
    mocks.resolveChannelCredentials.mockResolvedValue({ phone: "+8618578793222" });

    const res = await POST(request({ channel: "whatsapp", target: "+14155238886" }), null, routeContext());
    expect(res.status).toBe(200);
    expect(mocks.resolveChannelCredentials).toHaveBeenCalledWith("ws-1", "whatsapp");
    expect(mocks.saveOpenClaw).toHaveBeenCalledWith("ws-1", "whatsapp", "+14155238886");
  });

  it("WhatsApp 目标不是手机号 → 400（不触发凭据解析）", async () => {
    const res = await POST(request({ channel: "whatsapp", target: "abc" }), null, routeContext());
    expect(res.status).toBe(400);
    expect(mocks.resolveChannelCredentials).not.toHaveBeenCalled();
  });

  it("[v3.00.27 闭环] 本机号缺区号（如 18578793222）→ 自动归一化为账号 E.164 后保存", async () => {
    // 用户投诉场景：填了无区号本机号，网关拼错 JID 静默丢消息
    mocks.resolveChannelCredentials.mockResolvedValue({ phone: "+8618578793222" });

    const res = await POST(request({ channel: "whatsapp", target: "18578793222" }), null, routeContext());
    expect(res.status).toBe(200);
    expect(mocks.saveOpenClaw).toHaveBeenCalledWith("ws-1", "whatsapp", "+8618578793222");
  });

  it("[v3.00.27 闭环] 完整国际数字缺 +（如 8618578793222）→ 归一化补 + 保存", async () => {
    mocks.resolveChannelCredentials.mockResolvedValue({ phone: "+8618578793222" });

    const res = await POST(request({ channel: "whatsapp", target: "8618578793222" }), null, routeContext());
    expect(res.status).toBe(200);
    expect(mocks.saveOpenClaw).toHaveBeenCalledWith("ws-1", "whatsapp", "+8618578793222");
  });

  it("[v3.00.27 闭环] 第三方号码缺区号且无法推断 → 400 明确拒绝（不静默保存坏目标）", async () => {
    mocks.resolveChannelCredentials.mockResolvedValue({ phone: "+8618578793222" });

    const res = await POST(request({ channel: "whatsapp", target: "14155238886" }), null, routeContext());
    expect(res.status).toBe(400);
    expect(mocks.saveOpenClaw).not.toHaveBeenCalled();
  });

  it("Telegram 等其它海外渠道不受 WhatsApp 门禁影响", async () => {
    const res = await POST(request({ channel: "telegram", target: "123456789" }), null, routeContext());
    expect(res.status).toBe(200);
    expect(mocks.resolveChannelCredentials).not.toHaveBeenCalled();
    expect(mocks.saveOpenClaw).toHaveBeenCalledWith("ws-1", "telegram", "123456789");
  });
});

describe("DELETE /api/notification-channels/[type] — 断开通知渠道（v3.00.27 闭环修复）", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.ensureLoaded.mockResolvedValue(undefined);
    mocks.disconnect.mockReturnValue({ type: "feishu", status: "disconnected" });
  });

  it("[长期红线] 已连接渠道 DELETE → 200 且调用 store.disconnect（修复 405 请进不出）", async () => {
    const res = await DELETE(request({}, "DELETE"), null, routeContext("feishu"));
    expect(res.status).toBe(200);
    expect(mocks.ensureLoaded).toHaveBeenCalledWith("ws-1");
    expect(mocks.disconnect).toHaveBeenCalledWith("ws-1", "feishu");
  });

  it("[长期红线] openclaw 渠道 DELETE → 断开投递配置", async () => {
    const res = await DELETE(request({}, "DELETE"), null, routeContext("openclaw"));
    expect(res.status).toBe(200);
    expect(mocks.disconnect).toHaveBeenCalledWith("ws-1", "openclaw");
  });

  it("不支持的渠道类型 → 400", async () => {
    const res = await DELETE(request({}, "DELETE"), null, routeContext("sms"));
    expect(res.status).toBe(400);
    expect(mocks.disconnect).not.toHaveBeenCalled();
  });
});
