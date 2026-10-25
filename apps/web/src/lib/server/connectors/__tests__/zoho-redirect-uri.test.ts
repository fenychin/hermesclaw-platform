/**
 * Zoho redirect_uri 派生单一来源回归测试（2026-10-12 事故红线）
 *
 * 事故：本地 http://localhost:3000 发起 Zoho 一键授权报「无效的重定向URL」——
 * 统一回调改造（f21bda83）后，redirect_uri 在 start 路由 / 回调 handler /
 * 前端展示页三处各自硬编码，且 getZohoRedirectUri 的 env 覆盖契约被架空、
 * 回退值仍指向已废弃的按实例路径。任何一处漂移 = Zoho 强校验失配。
 *
 * 红线：发起侧、回调侧、展示侧必须共用同一实现（lib/connectors/zoho-oauth-callback.ts），
 * 默认派生 = origin + 统一回调路径；ZOHO_OAUTH_REDIRECT_URI 显式覆盖优先。
 */
import { describe, it, expect, vi, afterEach } from "vitest";

const { getZohoRedirectUri } = await import("@/lib/server/connectors/zoho-oauth");
const { getOAuthProvider } = await import("@/lib/server/connectors/oauth-providers");
const { ZOHO_UNIFIED_CALLBACK_PATH, buildZohoUnifiedCallbackUri } = await import(
  "@/lib/connectors/zoho-oauth-callback"
);

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Zoho 统一回调路径 — 单一来源", () => {
  it("[长期红线] 默认派生：http origin → origin + 统一回调路径（本地入口与页面展示逐字一致）", () => {
    expect(getZohoRedirectUri("http://localhost:3000", "conn-real-zoho-mail")).toBe(
      "http://localhost:3000/api/connectors/zoho-oauth/callback",
    );
  });

  it("[长期红线] 默认派生：https origin（生产反代）同走统一路径", () => {
    expect(getZohoRedirectUri("https://os.acadai.cn", "conn-real-zoho-crm")).toBe(
      "https://os.acadai.cn/api/connectors/zoho-oauth/callback",
    );
  });

  it("[长期红线] ZOHO_OAUTH_REDIRECT_URI 显式覆盖优先于 origin 派生（.env.example 文档化契约）", () => {
    // 环境封闭性修复：getZohoRedirectUri 经 getZohoOAuthConfig 读覆盖值，
    // 而后者在 CLIENT_ID/SECRET 缺失时直接返回 null（覆盖被短路）——
    // 无 Zoho 凭据的本地/CI 环境必须一并 stub，否则本用例环境依赖性失败。
    vi.stubEnv("ZOHO_OAUTH_CLIENT_ID", "test-client-id");
    vi.stubEnv("ZOHO_OAUTH_CLIENT_SECRET", "test-client-secret");
    vi.stubEnv("ZOHO_OAUTH_REDIRECT_URI", "https://pin.example.com/api/connectors/zoho-oauth/callback");
    expect(getZohoRedirectUri("http://localhost:3000", "conn-x")).toBe(
      "https://pin.example.com/api/connectors/zoho-oauth/callback",
    );
  });

  it("[长期红线] 发起侧与回调侧共用同一实现：zoho-crm / zoho-mail provider 的 getRedirectUri 即 getZohoRedirectUri", () => {
    // 结构性保证 start/callback 两侧逐字一致（e529116d 同类事故不可复发）
    const origin = "http://localhost:3000";
    expect(getOAuthProvider("zoho-mail").getRedirectUri(origin, "conn-a")).toBe(
      getZohoRedirectUri(origin, "conn-a"),
    );
    expect(getOAuthProvider("zoho-crm").getRedirectUri(origin, "conn-b")).toBe(
      getZohoRedirectUri(origin, "conn-b"),
    );
  });

  it("[长期红线] 前端展示侧共享常量与服务端派生同源（禁止任何一侧重新硬编码）", () => {
    expect(buildZohoUnifiedCallbackUri("http://localhost:3000")).toBe(
      getZohoRedirectUri("http://localhost:3000", "conn-x"),
    );
    expect(ZOHO_UNIFIED_CALLBACK_PATH).toBe("/api/connectors/zoho-oauth/callback");
  });

  it("[长期红线] origin 带尾斜杠时归一化，不产生双斜杠回调地址", () => {
    expect(buildZohoUnifiedCallbackUri("https://os.acadai.cn/")).toBe(
      "https://os.acadai.cn/api/connectors/zoho-oauth/callback",
    );
  });
});
