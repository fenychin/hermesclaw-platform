import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  fetchExternal: vi.fn(),
}));

vi.mock("@/lib/server/outbound-proxy", () => ({
  fetchExternal: mocks.fetchExternal,
}));

import { sendChannelReply } from "../outbound";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/**
 * Slack 出站回归（2026-11-11）
 *
 * 锁定：chat.postMessage + Bearer botToken + channel/text；
 * Slack 习惯 HTTP 200 + ok:false，必须按 ok 字段判失败。
 */
describe("Slack 出站", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("[长期红线] 调用 chat.postMessage 并携带 Bearer token", async () => {
    mocks.fetchExternal.mockResolvedValueOnce(json({ ok: true, ts: "1700000000.1" }));

    const result = await sendChannelReply({
      channel: "slack",
      credentials: { botToken: "xoxb-test", signingSecret: "s" },
      receiveIdType: "chat_id",
      target: "C123",
      text: "回复内容",
    });

    expect(result.ok).toBe(true);
    expect(mocks.fetchExternal).toHaveBeenCalledTimes(1);
    const [url, init] = mocks.fetchExternal.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://slack.com/api/chat.postMessage");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer xoxb-test");
    expect(JSON.parse(String(init.body))).toEqual({ channel: "C123", text: "回复内容" });
  });

  it("HTTP 200 + ok:false 视为失败（不得假成功）", async () => {
    mocks.fetchExternal.mockResolvedValueOnce(json({ ok: false, error: "channel_not_found" }));

    const result = await sendChannelReply({
      channel: "slack",
      credentials: { botToken: "xoxb-test", signingSecret: "s" },
      receiveIdType: "chat_id",
      target: "C404",
      text: "回复内容",
    });

    expect(result.ok).toBe(false);
    expect(result.error).toContain("channel_not_found");
  });

  it("缺少 botToken 时快速失败，不发网络请求", async () => {
    const result = await sendChannelReply({
      channel: "slack",
      credentials: { signingSecret: "s" },
      receiveIdType: "chat_id",
      target: "C123",
      text: "x",
    });
    expect(result.ok).toBe(false);
    expect(mocks.fetchExternal).not.toHaveBeenCalled();
  });
});
