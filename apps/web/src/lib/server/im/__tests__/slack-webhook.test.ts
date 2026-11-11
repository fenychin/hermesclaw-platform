import { describe, it, expect } from "vitest";
import crypto from "crypto";
import {
  SLACK_SIGNATURE_WINDOW_SEC,
  SlackChannelAdapter,
  verifySlackSignature,
} from "../slack-webhook";

/**
 * Slack Events API 回归（2026-11-11）
 *
 * 背景：Slack 此前只有 OAuth + MCP 出站，个人 IM 网格保存 Token 后
 * 入站/出站均未接线（假闭环）。本测试锁定：
 * - v0 签名 + 5 分钟时间窗（防重放）
 * - url_verification 握手
 * - message / app_mention 解析与 Bot 自发消息过滤
 * - team_id 归属校验
 */

const SIGNING_SECRET = "slack-signing-secret";

function sign(rawBody: string, timestamp: number): string {
  return `v0=${crypto
    .createHmac("sha256", SIGNING_SECRET)
    .update(`v0:${timestamp}:${rawBody}`, "utf8")
    .digest("hex")}`;
}

describe("Slack 签名校验", () => {
  const now = 1_700_000_000;
  const body = JSON.stringify({ type: "event_callback" });

  it("[长期红线] 合法 v0 签名通过，篡改 body/过期时间戳拒绝", () => {
    const ts = String(now);
    expect(
      verifySlackSignature({
        signingSecret: SIGNING_SECRET,
        timestamp: ts,
        signature: sign(body, now),
        rawBody: body,
        nowSec: now,
      }),
    ).toBe(true);
    expect(
      verifySlackSignature({
        signingSecret: SIGNING_SECRET,
        timestamp: ts,
        signature: sign(body, now),
        rawBody: body + " ",
        nowSec: now,
      }),
    ).toBe(false);
    expect(
      verifySlackSignature({
        signingSecret: SIGNING_SECRET,
        timestamp: String(now - SLACK_SIGNATURE_WINDOW_SEC - 1),
        signature: sign(body, now - SLACK_SIGNATURE_WINDOW_SEC - 1),
        rawBody: body,
        nowSec: now,
      }),
    ).toBe(false);
  });

  it("缺少签名/时间戳/密钥一律 fail-closed", () => {
    expect(
      verifySlackSignature({
        signingSecret: "",
        timestamp: String(now),
        signature: sign(body, now),
        rawBody: body,
        nowSec: now,
      }),
    ).toBe(false);
    expect(
      verifySlackSignature({
        signingSecret: SIGNING_SECRET,
        timestamp: undefined,
        signature: sign(body, now),
        rawBody: body,
        nowSec: now,
      }),
    ).toBe(false);
    expect(
      verifySlackSignature({
        signingSecret: SIGNING_SECRET,
        timestamp: String(now),
        signature: undefined,
        rawBody: body,
        nowSec: now,
      }),
    ).toBe(false);
  });
});

describe("SlackChannelAdapter", () => {
  const adapter = new SlackChannelAdapter({
    botToken: "xoxb-test",
    signingSecret: SIGNING_SECRET,
    teamId: "T123",
    botUserId: "UBOT",
  });

  it("[长期红线] url_verification 回显 challenge", () => {
    const message = adapter.parseIncomingMessage({
      type: "url_verification",
      challenge: "challenge-token",
    });
    expect(message.messageType).toBe("url_verification");
    expect(message.text).toBe("challenge-token");
  });

  it("[长期红线] message 事件解析为 channel + sender + 文本", () => {
    const message = adapter.parseIncomingMessage({
      type: "event_callback",
      team_id: "T123",
      event_id: "Ev123",
      event: {
        type: "message",
        channel: "C123",
        user: "U123",
        text: "你好 ORRIX",
        ts: "1700000000.000100",
        client_msg_id: "cmid-1",
      },
    });
    expect(message).toMatchObject({
      channelType: "slack",
      senderId: "U123",
      chatId: "C123",
      messageId: "cmid-1",
      messageType: "text",
      text: "你好 ORRIX",
    });
  });

  it("app_mention 去掉 <@BOT> 前缀", () => {
    const message = adapter.parseIncomingMessage({
      type: "event_callback",
      team_id: "T123",
      event: {
        type: "app_mention",
        channel: "C123",
        user: "U123",
        text: "<@UBOT> 查一下订单",
        ts: "1700000000.000200",
      },
    });
    expect(message.text).toBe("查一下订单");
  });

  it("[长期红线] 过滤 Bot 自发消息 / 子类型 / 跨 team 事件", () => {
    expect(() =>
      adapter.parseIncomingMessage({
        type: "event_callback",
        team_id: "T123",
        event: { type: "message", channel: "C1", user: "UBOT", text: "self", ts: "1" },
      }),
    ).toThrow();
    expect(() =>
      adapter.parseIncomingMessage({
        type: "event_callback",
        team_id: "T123",
        event: { type: "message", channel: "C1", user: "U1", text: "x", subtype: "bot_message" },
      }),
    ).toThrow();
    expect(() =>
      adapter.parseIncomingMessage({
        type: "event_callback",
        team_id: "T_OTHER",
        event: { type: "message", channel: "C1", user: "U1", text: "x", ts: "1" },
      }),
    ).toThrow();
  });

  it("buildSendPayload 生成 chat.postMessage 所需 channel/text", () => {
    expect(adapter.buildSendPayload("C123", "回复")).toMatchObject({
      channel: "C123",
      text: "回复",
    });
  });
});
