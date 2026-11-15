/**
 * Notion redirect_uri 统一回调单一来源回归测试（2026-11-10 事故红线）
 *
 * 事故类：按实例派生回调 URL 带随机 UUID，Notion Integration 的 Redirect URIs
 * 逐字匹配，换/重建连接器即失配。现对齐统一回调范式（固定路径 + state 反查 connectorId）。
 */
import { describe, it, expect, vi, afterEach } from "vitest";

const { getNotionRedirectUri } = await import("@/lib/server/connectors/notion-oauth");
const { getOAuthProvider } = await import("@/lib/server/connectors/oauth-providers");
const { NOTION_UNIFIED_CALLBACK_PATH, buildNotionUnifiedCallbackUri } = await import(
  "@/lib/connectors/notion-oauth-callback"
);

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("Notion 统一回调路径 — 单一来源", () => {
  it("[长期红线] 默认派生：origin + 统一回调路径（与页面展示逐字一致）", () => {
    vi.stubEnv("NOTION_REDIRECT_URI", "");
    expect(getNotionRedirectUri("http://localhost:3000", "conn-real-notion")).toBe(
      "http://localhost:3000/api/connectors/notion-oauth/callback",
    );
    expect(getNotionRedirectUri("https://os.acadai.cn", "conn-real-notion")).toBe(
      buildNotionUnifiedCallbackUri("https://os.acadai.cn"),
    );
    expect(NOTION_UNIFIED_CALLBACK_PATH).toBe("/api/connectors/notion-oauth/callback");
  });

  it("[长期红线] 新实例零登记：不同 connectorId 派生出完全相同的回调地址", () => {
    vi.stubEnv("NOTION_REDIRECT_URI", "");
    expect(getNotionRedirectUri("https://os.acadai.cn", "conn-a")).toBe(
      getNotionRedirectUri("https://os.acadai.cn", "conn-b"),
    );
  });

  it("[长期红线] NOTION_REDIRECT_URI 显式覆盖优先于 origin 派生", () => {
    vi.stubEnv("NOTION_CLIENT_ID", "ci-client");
    vi.stubEnv("NOTION_CLIENT_SECRET", "secret_ci");
    vi.stubEnv("NOTION_REDIRECT_URI", "https://pin.example.com/api/connectors/notion-oauth/callback");
    expect(getNotionRedirectUri("http://localhost:3000", "conn-real-notion")).toBe(
      "https://pin.example.com/api/connectors/notion-oauth/callback",
    );
  });

  it("[长期红线] 发起侧与回调侧共用同一实现：notion provider 的 getRedirectUri 即 getNotionRedirectUri", () => {
    vi.stubEnv("NOTION_REDIRECT_URI", "");
    const origin = "https://os.acadai.cn";
    expect(getOAuthProvider("notion").getRedirectUri(origin, "conn-a")).toBe(
      getNotionRedirectUri(origin, "conn-a"),
    );
  });

  it("[长期红线] origin 带尾斜杠时归一化，不产生双斜杠回调地址", () => {
    vi.stubEnv("NOTION_REDIRECT_URI", "");
    expect(buildNotionUnifiedCallbackUri("https://os.acadai.cn/")).toBe(
      "https://os.acadai.cn/api/connectors/notion-oauth/callback",
    );
  });
});
