/**
 * 微信扫码登录纯函数单元测试（决策 2A：mock 通道 / 真实通道切换）
 *
 * 验证：
 * - isWechatConfigured：需同时配置 CLIENT_ID + CLIENT_SECRET
 * - isWechatMock 各分支：
 *     WECHAT_PROVIDER=wechat + 已配置 → 真实通道（非 mock）
 *     WECHAT_PROVIDER=mock           → mock（即使已配置真实凭证）
 *     未配置 + 非生产环境            → mock（开发兜底）
 *     未配置 + 生产环境              → 不 mock（fail-closed，防误用）
 * - buildWechatQrConnectUrl 正确拼接 qrconnect 地址
 * - isWechatStateExpired 过期判定
 */
// @vitest-environment node
import { describe, it, expect, vi, afterEach } from "vitest";

import {
  isWechatConfigured,
  isWechatMock,
  buildWechatQrConnectUrl,
  isWechatStateExpired,
} from "../wechat";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv("NODE_ENV", "test");
});

describe("isWechatConfigured", () => {
  it("同时配置 ID + SECRET → true", () => {
    vi.stubEnv("WECHAT_CLIENT_ID", "wx-test");
    vi.stubEnv("WECHAT_CLIENT_SECRET", "secret");
    expect(isWechatConfigured()).toBe(true);
  });

  it("缺任一 → false", () => {
    vi.stubEnv("WECHAT_CLIENT_ID", "");
    vi.stubEnv("WECHAT_CLIENT_SECRET", "secret");
    expect(isWechatConfigured()).toBe(false);
    vi.stubEnv("WECHAT_CLIENT_ID", "wx-test");
    vi.stubEnv("WECHAT_CLIENT_SECRET", "");
    expect(isWechatConfigured()).toBe(false);
  });
});

describe("isWechatMock", () => {
  it("WECHAT_PROVIDER=wechat + 已配置 → 真实通道（非 mock）", () => {
    vi.stubEnv("WECHAT_PROVIDER", "wechat");
    vi.stubEnv("WECHAT_CLIENT_ID", "wx-test");
    vi.stubEnv("WECHAT_CLIENT_SECRET", "secret");
    vi.stubEnv("NODE_ENV", "production");
    expect(isWechatMock()).toBe(false);
  });

  it("WECHAT_PROVIDER=mock → mock（即使已配置真实凭证）", () => {
    vi.stubEnv("WECHAT_PROVIDER", "mock");
    vi.stubEnv("WECHAT_CLIENT_ID", "wx-test");
    vi.stubEnv("WECHAT_CLIENT_SECRET", "secret");
    expect(isWechatMock()).toBe(true);
  });

  it("未配置 + 非生产环境 → mock（开发兜底）", () => {
    vi.stubEnv("WECHAT_PROVIDER", "");
    vi.stubEnv("WECHAT_CLIENT_ID", "");
    vi.stubEnv("WECHAT_CLIENT_SECRET", "");
    vi.stubEnv("NODE_ENV", "development");
    expect(isWechatMock()).toBe(true);
  });

  it("未配置 + 生产环境 → 不 mock（fail-closed，禁止误开模拟通道）", () => {
    vi.stubEnv("WECHAT_PROVIDER", "");
    vi.stubEnv("WECHAT_CLIENT_ID", "");
    vi.stubEnv("WECHAT_CLIENT_SECRET", "");
    vi.stubEnv("NODE_ENV", "production");
    expect(isWechatMock()).toBe(false);
  });
});

describe("buildWechatQrConnectUrl", () => {
  it("正确拼接 appid / redirect_uri / scope / state 参数", () => {
    vi.stubEnv("WECHAT_CLIENT_ID", "wx-app-id");
    const url = buildWechatQrConnectUrl("https://example.com/api/auth/wechat/callback", "abc123");
    expect(url).toContain("https://open.weixin.qq.com/connect/qrconnect?");
    expect(url).toContain("appid=wx-app-id");
    expect(url).toContain("redirect_uri=https%3A%2F%2Fexample.com%2Fapi%2Fauth%2Fwechat%2Fcallback");
    expect(url).toContain("response_type=code");
    expect(url).toContain("scope=snsapi_login");
    expect(url).toContain("state=abc123");
    expect(url.endsWith("#wechat_redirect")).toBe(true);
  });
});

describe("isWechatStateExpired", () => {
  it("未来过期时间 → 未过期", () => {
    expect(isWechatStateExpired(new Date(Date.now() + 60_000))).toBe(false);
  });

  it("已过期时间 → 过期", () => {
    expect(isWechatStateExpired(new Date(Date.now() - 1000))).toBe(true);
  });
});
