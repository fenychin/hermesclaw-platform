/**
 * Slack redirect_uri 统一回调单一来源回归测试（2026-11-10 事故红线）
 *
 * 事故：生产 Slack 一键授权，用户已完成 Client ID/Secret 保存与审批，点「一键授权」后
 * Slack 授权页直接报「redirect_uri did not match any configured URIs. Passed URI:
 * https://os.acadai.cn/api/connectors/<connectorId>/oauth/callback」——按实例派生的
 * 回调 URL 带随机 connectorId，Slack App 的 Redirect URLs 逐字匹配，换实例/重建连接器
 * 即失配，且错误发生在 Slack 侧页面，回调不会发生（服务端无从感知）。
 *
 * 红线：发起侧（getSlackRedirectUri）、回调侧（/api/connectors/slack-oauth/callback）、
 * 展示侧（/brain/connectors 页面）必须共用同一实现
 * （lib/connectors/slack-oauth-callback.ts），默认派生 = origin + 统一回调路径；
 * SLACK_REDIRECT_URI 显式覆盖优先；地址不再随 connectorId 变化（新实例零登记）。
 */
import { describe, it, expect, vi, afterEach } from "vitest";

const { getSlackRedirectUri } = await import("@/lib/server/connectors/slack-oauth");
const { getOAuthProvider } = await import("@/lib/server/connectors/oauth-providers");
const { SLACK_UNIFIED_CALLBACK_PATH, buildSlackUnifiedCallbackUri } = await import(
  "@/lib/connectors/slack-oauth-callback"
);

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Slack 统一回调路径 — 单一来源", () => {
  it("[长期红线] 默认派生：http origin → origin + 统一回调路径（与页面展示逐字一致）", () => {
    vi.stubEnv("SLACK_REDIRECT_URI", "");
    expect(getSlackRedirectUri("http://localhost:3000", "conn-real-slack")).toBe(
      "http://localhost:3000/api/connectors/slack-oauth/callback",
    );
    expect(getSlackRedirectUri("http://localhost:3000", "conn-real-slack")).toBe(
      buildSlackUnifiedCallbackUri("http://localhost:3000"),
    );
    expect(SLACK_UNIFIED_CALLBACK_PATH).toBe("/api/connectors/slack-oauth/callback");
  });

  it("[长期红线] https origin（生产反代）同走统一路径", () => {
    vi.stubEnv("SLACK_REDIRECT_URI", "");
    expect(getSlackRedirectUri("https://os.acadai.cn", "conn-real-slack")).toBe(
      "https://os.acadai.cn/api/connectors/slack-oauth/callback",
    );
  });

  it("[长期红线] 新实例零登记：不同 connectorId 派生出完全相同的回调地址", () => {
    vi.stubEnv("SLACK_REDIRECT_URI", "");
    const a = getSlackRedirectUri("https://os.acadai.cn", "61f05096-7d61-4572-8257-00bb6e3a3a4e");
    const b = getSlackRedirectUri("https://os.acadai.cn", "0f0e1d2c-3b4a-4958-8677-6a5b4c3d2e1f");
    expect(a).toBe(b);
    expect(a).not.toContain("61f05096");
  });

  it("[长期红线] SLACK_REDIRECT_URI 显式覆盖优先于 origin 派生（.env.example 契约）", () => {
    // env 封闭性：getSlackRedirectUri 经 getSlackOAuthConfig 读覆盖，而后者在
    // CLIENT_ID/SECRET 缺失时返回 null（覆盖被短路）——无凭据环境必须一并 stub
    vi.stubEnv("SLACK_CLIENT_ID", "123.456");
    vi.stubEnv("SLACK_CLIENT_SECRET", "secret");
    vi.stubEnv("SLACK_REDIRECT_URI", "https://pin.example.com/api/connectors/slack-oauth/callback");
    expect(getSlackRedirectUri("http://localhost:3000", "conn-real-slack")).toBe(
      "https://pin.example.com/api/connectors/slack-oauth/callback",
    );
  });

  it("[长期红线] 发起侧与回调侧共用同一实现：slack provider 的 getRedirectUri 即 getSlackRedirectUri", () => {
    vi.stubEnv("SLACK_REDIRECT_URI", "");
    const origin = "https://os.acadai.cn";
    expect(getOAuthProvider("slack").getRedirectUri(origin, "conn-a")).toBe(
      getSlackRedirectUri(origin, "conn-a"),
    );
  });

  it("[长期红线] origin 带尾斜杠时归一化，不产生双斜杠回调地址", () => {
    vi.stubEnv("SLACK_REDIRECT_URI", "");
    expect(buildSlackUnifiedCallbackUri("https://os.acadai.cn/")).toBe(
      "https://os.acadai.cn/api/connectors/slack-oauth/callback",
    );
  });
});
