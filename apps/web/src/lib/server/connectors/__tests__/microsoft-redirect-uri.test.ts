/**
 * Microsoft（Outlook）redirect_uri 统一回调单一来源回归测试（2026-11-10 事故红线）
 *
 * 事故类：按实例派生回调 URL 带随机 UUID，Entra 应用注册的重定向 URI 逐字匹配，
 * 换/重建连接器即失配（AADSTS50011 redirect_uri mismatch）。
 * 现对齐统一回调范式（固定路径 + state 反查 connectorId）。
 */
import { describe, it, expect, vi, afterEach } from "vitest";

const { getMicrosoftRedirectUri } = await import("@/lib/server/connectors/microsoft-oauth");
const { getOAuthProvider } = await import("@/lib/server/connectors/oauth-providers");
const { MICROSOFT_UNIFIED_CALLBACK_PATH, buildMicrosoftUnifiedCallbackUri } = await import(
  "@/lib/connectors/microsoft-oauth-callback"
);

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Microsoft（Outlook）统一回调路径 — 单一来源", () => {
  it("[长期红线] 默认派生：origin + 统一回调路径（与页面展示逐字一致）", () => {
    vi.stubEnv("MS_AUTH_REDIRECT_URI", "");
    expect(getMicrosoftRedirectUri("http://localhost:3000", "conn-real-outlook")).toBe(
      "http://localhost:3000/api/connectors/microsoft-oauth/callback",
    );
    expect(getMicrosoftRedirectUri("https://os.acadai.cn", "conn-real-outlook")).toBe(
      buildMicrosoftUnifiedCallbackUri("https://os.acadai.cn"),
    );
    expect(MICROSOFT_UNIFIED_CALLBACK_PATH).toBe("/api/connectors/microsoft-oauth/callback");
  });

  it("[长期红线] 新实例零登记：不同 connectorId 派生出完全相同的回调地址", () => {
    vi.stubEnv("MS_AUTH_REDIRECT_URI", "");
    expect(getMicrosoftRedirectUri("https://os.acadai.cn", "conn-a")).toBe(
      getMicrosoftRedirectUri("https://os.acadai.cn", "conn-b"),
    );
  });

  it("[长期红线] MS_AUTH_REDIRECT_URI 显式覆盖优先于 origin 派生", () => {
    vi.stubEnv("MS_AUTH_CLIENT_ID", "ci-client-id");
    vi.stubEnv("MS_AUTH_CLIENT_SECRET", "ci-secret");
    vi.stubEnv("MS_AUTH_REDIRECT_URI", "https://pin.example.com/api/connectors/microsoft-oauth/callback");
    expect(getMicrosoftRedirectUri("http://localhost:3000", "conn-real-outlook")).toBe(
      "https://pin.example.com/api/connectors/microsoft-oauth/callback",
    );
  });

  it("[长期红线] 发起侧与回调侧共用同一实现：outlook provider 的 getRedirectUri 即 getMicrosoftRedirectUri", () => {
    vi.stubEnv("MS_AUTH_REDIRECT_URI", "");
    const origin = "https://os.acadai.cn";
    expect(getOAuthProvider("outlook").getRedirectUri(origin, "conn-a")).toBe(
      getMicrosoftRedirectUri(origin, "conn-a"),
    );
  });

  it("[长期红线] origin 带尾斜杠时归一化，不产生双斜杠回调地址", () => {
    vi.stubEnv("MS_AUTH_REDIRECT_URI", "");
    expect(buildMicrosoftUnifiedCallbackUri("https://os.acadai.cn/")).toBe(
      "https://os.acadai.cn/api/connectors/microsoft-oauth/callback",
    );
  });
});
