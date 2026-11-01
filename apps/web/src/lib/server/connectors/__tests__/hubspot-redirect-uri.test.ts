/**
 * HubSpot redirect_uri 统一回调单一来源回归测试（2026-10-31 UIRR #030 追加）
 *
 * 事故：用户本地 http://localhost:3000 发起 HubSpot 一键授权报「重定向 URL
 * 与应用程序的注册重定向 URL 不匹配」——此前按实例派生回调（每新实例都要回
 * HubSpot 后台登记一次）。现对齐 Zoho 统一回调范式。
 *
 * 红线：发起侧（getHubSpotRedirectUri）、回调侧（/api/connectors/hubspot-oauth/
 * callback 路由）、展示侧（/brain/connectors 页面）必须共用同一实现
 * （lib/connectors/hubspot-oauth-callback.ts），默认派生 = origin + 统一回调路径；
 * HUBSPOT_REDIRECT_URI 显式覆盖优先。
 */
import { describe, it, expect, vi, afterEach } from "vitest";

const { getHubSpotRedirectUri } = await import("@/lib/server/connectors/hubspot-oauth");
const { HUBSPOT_UNIFIED_CALLBACK_PATH, buildHubSpotUnifiedCallbackUri } = await import(
  "@/lib/connectors/hubspot-oauth-callback"
);

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("HubSpot 统一回调路径 — 单一来源", () => {
  it("[长期红线] 默认派生：http origin → origin + 统一回调路径（与页面展示逐字一致）", () => {
    expect(getHubSpotRedirectUri("http://localhost:3000", "conn-real-hubspot")).toBe(
      "http://localhost:3000/api/connectors/hubspot-oauth/callback",
    );
    expect(getHubSpotRedirectUri("http://localhost:3000", "conn-real-hubspot")).toBe(
      buildHubSpotUnifiedCallbackUri("http://localhost:3000"),
    );
    expect(HUBSPOT_UNIFIED_CALLBACK_PATH).toBe("/api/connectors/hubspot-oauth/callback");
  });

  it("[长期红线] https origin（生产反代）同走统一路径", () => {
    expect(getHubSpotRedirectUri("https://os.acadai.cn", "conn-real-hubspot")).toBe(
      "https://os.acadai.cn/api/connectors/hubspot-oauth/callback",
    );
  });

  it("[长期红线] HUBSPOT_REDIRECT_URI 显式覆盖优先于 origin 派生（.env.example 契约）", () => {
    // env 封闭性：getHubSpotRedirectUri 经 getHubSpotOAuthConfig 读覆盖，而后者在
    // CLIENT_ID/SECRET 缺失时返回 null（覆盖被短路）——无凭据环境必须一并 stub
    vi.stubEnv("HUBSPOT_CLIENT_ID", "hs-ci-client");
    vi.stubEnv("HUBSPOT_CLIENT_SECRET", "hs-ci-secret");
    vi.stubEnv("HUBSPOT_REDIRECT_URI", "https://os.acadai.cn/api/connectors/hubspot-oauth/callback");
    expect(getHubSpotRedirectUri("http://localhost:3000", "conn-real-hubspot")).toBe(
      "https://os.acadai.cn/api/connectors/hubspot-oauth/callback",
    );
  });
});
