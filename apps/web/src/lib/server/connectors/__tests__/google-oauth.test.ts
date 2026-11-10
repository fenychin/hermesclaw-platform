/**
 * Google OAuth 帮助模块单元测试
 *
 * 验证：
 * - 未配置环境变量 → getGoogleOAuthConfig() null / isGoogleOAuthConfigured() false
 * - buildGoogleAuthorizeUrl 正确构造 authorize 链接（client_id / redirect_uri / state / scope / offline+consent）
 * - getGoogleRedirectUri 优先 GOOGLE_OAUTH_REDIRECT_URI，否则派生 origin + 回调路径
 * - exchangeCodeForToken：成功返回 access_token / refresh_token / token_type / scope；失败抛错
 * - getGoogleUserInfo：成功返回 email / name / picture；失败抛错
 */
// @vitest-environment node
import { describe, it, expect, vi, afterEach } from "vitest";

import {
  getGoogleOAuthConfig,
  isGoogleOAuthConfigured,
  getGoogleRedirectUri,
  buildGoogleAuthorizeUrl,
  exchangeCodeForToken,
  getGoogleUserInfo,
} from "../google-oauth";

const CLIENT_ID = "1234567890-abcd.apps.googleusercontent.com";
const CLIENT_SECRET = "GOCSPX-abcdefghijklmnop";
const REDIRECT_URI = "https://os.acadai.cn/api/connectors/conn-real-gmail/oauth/callback";
const DEFAULT_SCOPES =
  "https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/gmail.readonly";

function stubEnv(on: boolean) {
  if (on) {
    vi.stubEnv("GOOGLE_OAUTH_CLIENT_ID", CLIENT_ID);
    vi.stubEnv("GOOGLE_OAUTH_CLIENT_SECRET", CLIENT_SECRET);
    vi.stubEnv("GOOGLE_OAUTH_REDIRECT_URI", REDIRECT_URI);
    vi.stubEnv("GOOGLE_OAUTH_SCOPES", DEFAULT_SCOPES);
  } else {
    vi.stubEnv("GOOGLE_OAUTH_CLIENT_ID", "");
    vi.stubEnv("GOOGLE_OAUTH_CLIENT_SECRET", "");
    vi.stubEnv("GOOGLE_OAUTH_REDIRECT_URI", "");
    vi.stubEnv("GOOGLE_OAUTH_SCOPES", "");
  }
}

function stubFetchJson(payload: Record<string, unknown>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => payload,
    })),
  );
}

function stubFetchError(status: number, payload: Record<string, unknown>) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: false,
      status,
      json: async () => payload,
    })),
  );
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("Google OAuth 配置读取", () => {
  it("未配置环境变量 → getGoogleOAuthConfig() null，isGoogleOAuthConfigured() false", () => {
    stubEnv(false);
    expect(getGoogleOAuthConfig()).toBeNull();
    expect(isGoogleOAuthConfigured()).toBe(false);
  });

  it("齐备 → 返回配置，isGoogleOAuthConfigured() true", () => {
    stubEnv(true);
    const cfg = getGoogleOAuthConfig();
    expect(cfg).not.toBeNull();
    expect(cfg?.clientId).toBe(CLIENT_ID);
    expect(cfg?.clientSecret).toBe(CLIENT_SECRET);
    expect(cfg?.redirectUri).toBe(REDIRECT_URI);
    expect(cfg?.scopes).toBe(DEFAULT_SCOPES);
    expect(isGoogleOAuthConfigured()).toBe(true);
  });

  it("缺 Client Secret → null（两项缺一不可）", () => {
    vi.stubEnv("GOOGLE_OAUTH_CLIENT_ID", CLIENT_ID);
    vi.stubEnv("GOOGLE_OAUTH_CLIENT_SECRET", "");
    expect(getGoogleOAuthConfig()).toBeNull();
  });
});

describe("getGoogleRedirectUri", () => {
  it("优先返回 GOOGLE_OAUTH_REDIRECT_URI", () => {
    stubEnv(true);
    expect(getGoogleRedirectUri("https://os.acadai.cn", "conn-real-gmail")).toBe(REDIRECT_URI);
  });

  it("未配置 GOOGLE_OAUTH_REDIRECT_URI → 派生统一回调路径（2026-11-10 起不再带实例 ID）", () => {
    stubEnv(true);
    vi.stubEnv("GOOGLE_OAUTH_REDIRECT_URI", "");
    expect(getGoogleRedirectUri("https://os.acadai.cn", "conn-real-gmail")).toBe(
      "https://os.acadai.cn/api/connectors/google-oauth/callback",
    );
  });
});

describe("buildGoogleAuthorizeUrl", () => {
  it("正确构造 authorize 链接（client_id / redirect_uri / state / scope / offline+consent）", () => {
    stubEnv(true);
    const url = buildGoogleAuthorizeUrl({
      redirectUri: REDIRECT_URI,
      state: "co_abc123",
      scopes: "https://www.googleapis.com/auth/gmail.send",
    });
    expect(url).toContain("https://accounts.google.com/o/oauth2/v2/auth");
    expect(url).toContain(`client_id=${CLIENT_ID}`);
    expect(url).toContain(`redirect_uri=${encodeURIComponent(REDIRECT_URI)}`);
    expect(url).toContain("state=co_abc123");
    expect(url).toContain("access_type=offline");
    expect(url).toContain("prompt=consent");
    expect(url).toContain("scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fgmail.send");
  });

  it("不传 scopes → 用默认 scope（GOOGLE_OAUTH_SCOPES）", () => {
    stubEnv(true);
    const url = buildGoogleAuthorizeUrl({ redirectUri: REDIRECT_URI, state: "s" });
    const scope = new URL(url).searchParams.get("scope");
    expect(scope).toBe(DEFAULT_SCOPES);
  });

  it("未配置 → 抛错", () => {
    stubEnv(false);
    expect(() => buildGoogleAuthorizeUrl({ redirectUri: REDIRECT_URI, state: "s" })).toThrow(
      /GOOGLE_OAUTH_CLIENT_ID/,
    );
  });
});

describe("exchangeCodeForToken", () => {
  it("用 code 换 access_token + refresh_token 成功，返回 token_type / scope / expiresIn", async () => {
    stubEnv(true);
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        access_token: "ya29.token1",
        refresh_token: "1//refreshx",
        token_type: "Bearer",
        scope: "gmail.send gmail.readonly",
        expires_in: 3600,
      }),
    }));
    vi.stubGlobal("fetch", fetchMock);

    const token = await exchangeCodeForToken("code_1", REDIRECT_URI);
    expect(token.accessToken).toBe("ya29.token1");
    expect(token.refreshToken).toBe("1//refreshx");
    expect(token.tokenType).toBe("Bearer");
    expect(token.scope).toBe("gmail.send gmail.readonly");
    expect(token.expiresIn).toBe(3600);

    // 校验请求体（application/x-www-form-urlencoded）包含 client_id / client_secret / code / redirect_uri
    const [input, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(input)).toContain("https://oauth2.googleapis.com/token");
    expect(init.headers).toEqual({ "Content-Type": "application/x-www-form-urlencoded" });
    const body = new URLSearchParams(String(init.body));
    expect(body.get("client_id")).toBe(CLIENT_ID);
    expect(body.get("client_secret")).toBe(CLIENT_SECRET);
    expect(body.get("code")).toBe("code_1");
    expect(body.get("redirect_uri")).toBe(REDIRECT_URI);
    expect(body.get("grant_type")).toBe("authorization_code");
  });

  it("resp 非 ok → 抛错", async () => {
    stubEnv(true);
    stubFetchError(400, { error: "invalid_grant" });
    await expect(exchangeCodeForToken("bad", REDIRECT_URI)).rejects.toThrow(/400/);
  });

  it("ok 但无 access_token → 抛错", async () => {
    stubEnv(true);
    stubFetchJson({ error: "invalid_client" });
    await expect(exchangeCodeForToken("bad", REDIRECT_URI)).rejects.toThrow(
      /Google 换 token 失败.*invalid_client/,
    );
  });

  it("resp.json() 失败（非 JSON）→ 抛错而非崩溃", async () => {
    stubEnv(true);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => {
          throw new Error("invalid json");
        },
      })),
    );
    await expect(exchangeCodeForToken("bad", REDIRECT_URI)).rejects.toThrow(/Google 换 token 失败/);
  });
});

describe("getGoogleUserInfo", () => {
  it("成功返回 email / name / picture", async () => {
    stubFetchJson({
      email: "user@gmail.com",
      name: "Test User",
      picture: "https://avatar",
    });
    const info = await getGoogleUserInfo("ya29.token1");
    expect(info.email).toBe("user@gmail.com");
    expect(info.name).toBe("Test User");
    expect(info.picture).toBe("https://avatar");
  });

  it("resp 非 ok → 抛错", async () => {
    stubFetchError(401, { error: "invalid_token" });
    await expect(getGoogleUserInfo("bad")).rejects.toThrow(/401/);
  });
});

// ═══ 2026-11-01 override 通道收口（#034，镜像 github #033 用例结构）═══
describe("Google OAuth 用户级凭据 override（#034 收口）", () => {
  const OV = { clientId: "ov-google-id.apps.googleusercontent.com", clientSecret: "ov-google-secret" };

  it("[长期红线] 仅 override、无 env → 配置可用（表单路径不依赖管理员配 env）", () => {
    stubEnv(false);
    const cfg = getGoogleOAuthConfig(OV);
    expect(cfg?.clientId).toBe(OV.clientId);
    expect(cfg?.clientSecret).toBe(OV.clientSecret);
  });

  it("[长期红线] override 优先于 env", () => {
    stubEnv(true);
    const cfg = getGoogleOAuthConfig(OV);
    expect(cfg?.clientId).toBe(OV.clientId);
    expect(cfg?.clientSecret).toBe(OV.clientSecret);
  });

  it("override 空白值 → 回落 env", () => {
    stubEnv(true);
    const cfg = getGoogleOAuthConfig({ clientId: "  ", clientSecret: null });
    expect(cfg?.clientId).toBe(CLIENT_ID);
  });

  it("[长期红线] 仅 override → authorize URL 使用 override 的 client_id（含 access_type=offline）", () => {
    stubEnv(false);
    const url = buildGoogleAuthorizeUrl({ redirectUri: REDIRECT_URI, state: "s-ov", override: OV });
    expect(url).toContain(`client_id=${OV.clientId}`);
    expect(url).toContain("access_type=offline");
    expect(url).toContain("prompt=consent");
  });

  it("[长期红线] 仅 override → 换 token 请求体使用 override 凭据（回调链路收口）", async () => {
    stubEnv(false);
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ access_token: "ya29.ov", refresh_token: "1//ovRT", token_type: "Bearer" }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    const t = await exchangeCodeForToken("code-ov", REDIRECT_URI, OV);
    expect(t.refreshToken).toBe("1//ovRT");
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const body = new URLSearchParams(String(init.body));
    expect(body.get("client_id")).toBe(OV.clientId);
    expect(body.get("client_secret")).toBe(OV.clientSecret);
  });
});
