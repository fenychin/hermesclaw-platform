/**
 * Google（Gmail）redirect_uri 统一回调单一来源回归测试（2026-11-10 事故红线）
 *
 * 事故类：按实例派生回调 URL 带随机 UUID，Google OAuth 客户端的「已获授权的
 * 重定向 URI」逐字匹配，换/重建连接器即失配（redirect_uri_mismatch）。
 * 现对齐统一回调范式（固定路径 + state 反查 connectorId）。
 */
import { describe, it, expect, vi, afterEach } from "vitest";

const { getGoogleRedirectUri } = await import("@/lib/server/connectors/google-oauth");
const { getOAuthProvider } = await import("@/lib/server/connectors/oauth-providers");
const { GOOGLE_UNIFIED_CALLBACK_PATH, buildGoogleUnifiedCallbackUri } = await import(
  "@/lib/connectors/google-oauth-callback"
);

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Google（Gmail）统一回调路径 — 单一来源", () => {
  it("[长期红线] 默认派生：origin + 统一回调路径（与页面展示逐字一致）", () => {
    vi.stubEnv("GOOGLE_OAUTH_REDIRECT_URI", "");
    expect(getGoogleRedirectUri("http://localhost:3000", "conn-real-gmail")).toBe(
      "http://localhost:3000/api/connectors/google-oauth/callback",
    );
    expect(getGoogleRedirectUri("https://os.acadai.cn", "conn-real-gmail")).toBe(
      buildGoogleUnifiedCallbackUri("https://os.acadai.cn"),
    );
    expect(GOOGLE_UNIFIED_CALLBACK_PATH).toBe("/api/connectors/google-oauth/callback");
  });

  it("[长期红线] 新实例零登记：不同 connectorId 派生出完全相同的回调地址", () => {
    vi.stubEnv("GOOGLE_OAUTH_REDIRECT_URI", "");
    expect(getGoogleRedirectUri("https://os.acadai.cn", "conn-a")).toBe(
      getGoogleRedirectUri("https://os.acadai.cn", "conn-b"),
    );
  });

  it("[长期红线] GOOGLE_OAUTH_REDIRECT_URI 显式覆盖优先于 origin 派生", () => {
    vi.stubEnv("GOOGLE_OAUTH_CLIENT_ID", "ci.apps.googleusercontent.com");
    vi.stubEnv("GOOGLE_OAUTH_CLIENT_SECRET", "ci-secret");
    vi.stubEnv("GOOGLE_OAUTH_REDIRECT_URI", "https://pin.example.com/api/connectors/google-oauth/callback");
    expect(getGoogleRedirectUri("http://localhost:3000", "conn-real-gmail")).toBe(
      "https://pin.example.com/api/connectors/google-oauth/callback",
    );
  });

  it("[长期红线] 发起侧与回调侧共用同一实现：gmail provider 的 getRedirectUri 即 getGoogleRedirectUri", () => {
    vi.stubEnv("GOOGLE_OAUTH_REDIRECT_URI", "");
    const origin = "https://os.acadai.cn";
    expect(getOAuthProvider("gmail").getRedirectUri(origin, "conn-a")).toBe(
      getGoogleRedirectUri(origin, "conn-a"),
    );
  });

  it("[长期红线] origin 带尾斜杠时归一化，不产生双斜杠回调地址", () => {
    vi.stubEnv("GOOGLE_OAUTH_REDIRECT_URI", "");
    expect(buildGoogleUnifiedCallbackUri("https://os.acadai.cn/")).toBe(
      "https://os.acadai.cn/api/connectors/google-oauth/callback",
    );
  });
});
