/**
 * GitHub redirect_uri 统一回调单一来源回归测试（2026-11-10 事故红线）
 *
 * 事故类：按实例派生回调 URL（/api/connectors/{connectorId}/oauth/callback）带随机
 * UUID，而 GitHub OAuth App 只有一个 Authorization callback URL 字段（无列表）——
 * 多实例无法同时登记，重建连接器后旧登记立即失配，授权页报 redirect_uri 不匹配。
 * 现对齐 Zoho / HubSpot / Slack 统一回调范式（固定路径 + state 反查 connectorId）。
 *
 * 红线：发起侧 / 回调侧 / 展示侧共用同一实现（lib/connectors/github-oauth-callback.ts）；
 * GITHUB_REDIRECT_URI 显式覆盖优先；地址不再随 connectorId 变化（新实例零登记）。
 */
import { describe, it, expect, vi, afterEach } from "vitest";

const { getGitHubRedirectUri } = await import("@/lib/server/connectors/github-oauth");
const { getOAuthProvider } = await import("@/lib/server/connectors/oauth-providers");
const { GITHUB_UNIFIED_CALLBACK_PATH, buildGitHubUnifiedCallbackUri } = await import(
  "@/lib/connectors/github-oauth-callback"
);

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("GitHub 统一回调路径 — 单一来源", () => {
  it("[长期红线] 默认派生：origin + 统一回调路径（与页面展示逐字一致）", () => {
    vi.stubEnv("GITHUB_REDIRECT_URI", "");
    expect(getGitHubRedirectUri("http://localhost:3000", "conn-real-github")).toBe(
      "http://localhost:3000/api/connectors/github-oauth/callback",
    );
    expect(getGitHubRedirectUri("https://os.acadai.cn", "conn-real-github")).toBe(
      buildGitHubUnifiedCallbackUri("https://os.acadai.cn"),
    );
    expect(GITHUB_UNIFIED_CALLBACK_PATH).toBe("/api/connectors/github-oauth/callback");
  });

  it("[长期红线] 新实例零登记：不同 connectorId 派生出完全相同的回调地址", () => {
    vi.stubEnv("GITHUB_REDIRECT_URI", "");
    expect(getGitHubRedirectUri("https://os.acadai.cn", "conn-a")).toBe(
      getGitHubRedirectUri("https://os.acadai.cn", "conn-b"),
    );
  });

  it("[长期红线] GITHUB_REDIRECT_URI 显式覆盖优先于 origin 派生", () => {
    vi.stubEnv("GITHUB_CLIENT_ID", "Ov23li-ci");
    vi.stubEnv("GITHUB_CLIENT_SECRET", "ci-secret");
    vi.stubEnv("GITHUB_REDIRECT_URI", "https://pin.example.com/api/connectors/github-oauth/callback");
    expect(getGitHubRedirectUri("http://localhost:3000", "conn-real-github")).toBe(
      "https://pin.example.com/api/connectors/github-oauth/callback",
    );
  });

  it("[长期红线] 发起侧与回调侧共用同一实现：github provider 的 getRedirectUri 即 getGitHubRedirectUri", () => {
    vi.stubEnv("GITHUB_REDIRECT_URI", "");
    const origin = "https://os.acadai.cn";
    expect(getOAuthProvider("github").getRedirectUri(origin, "conn-a")).toBe(
      getGitHubRedirectUri(origin, "conn-a"),
    );
  });

  it("[长期红线] origin 带尾斜杠时归一化，不产生双斜杠回调地址", () => {
    vi.stubEnv("GITHUB_REDIRECT_URI", "");
    expect(buildGitHubUnifiedCallbackUri("https://os.acadai.cn/")).toBe(
      "https://os.acadai.cn/api/connectors/github-oauth/callback",
    );
  });
});
