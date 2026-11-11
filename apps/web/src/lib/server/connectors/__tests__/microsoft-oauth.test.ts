/**
 * Microsoft Graph OAuth 帮助模块单元测试
 *
 * 验证：
 * - 未配置环境变量 → getMicrosoftOAuthConfig() null / isMicrosoftOAuthConfigured() false
 * - buildMicrosoftAuthorizeUrl 正确构造 authorize 链接（client_id / redirect_uri / state / scope / tenant）
 * - getMicrosoftRedirectUri 优先 MS_AUTH_REDIRECT_URI，否则派生 origin + 回调路径
 * - exchangeCodeForToken：成功返回 access_token / refresh_token / token_type / scope；失败抛错
 * - getMicrosoftUserInfo：成功返回 email / displayName / userPrincipalName；失败抛错
 */
// @vitest-environment node
import { describe, it, expect, vi, afterEach } from "vitest";

import {
  getMicrosoftOAuthConfig,
  isMicrosoftOAuthConfigured,
  getMicrosoftRedirectUri,
  buildMicrosoftAuthorizeUrl,
  exchangeCodeForToken,
  getMicrosoftUserInfo,
} from "../microsoft-oauth";

const CLIENT_ID = "00000000-0000-0000-0000-000000000001";
const CLIENT_SECRET = "ms_secret_abcdefghijklmnop";
const TENANT_ID = "common";
const REDIRECT_URI = "https://os.acadai.cn/api/connectors/conn-real-outlook/oauth/callback";
const DEFAULT_SCOPES =
  "openid profile email Mail.Read Mail.Send Calendars.Read Contacts.Read offline_access";

function stubEnv(on: boolean) {
  if (on) {
    vi.stubEnv("MS_AUTH_CLIENT_ID", CLIENT_ID);
    vi.stubEnv("MS_AUTH_CLIENT_SECRET", CLIENT_SECRET);
    vi.stubEnv("MS_AUTH_TENANT_ID", TENANT_ID);
    vi.stubEnv("MS_AUTH_REDIRECT_URI", REDIRECT_URI);
    vi.stubEnv("MS_AUTH_SCOPES", DEFAULT_SCOPES);
  } else {
    vi.stubEnv("MS_AUTH_CLIENT_ID", "");
    vi.stubEnv("MS_AUTH_CLIENT_SECRET", "");
    vi.stubEnv("MS_AUTH_TENANT_ID", "");
    vi.stubEnv("MS_AUTH_REDIRECT_URI", "");
    vi.stubEnv("MS_AUTH_SCOPES", "");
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

describe("Microsoft OAuth 配置读取", () => {
  it("未配置环境变量 → getMicrosoftOAuthConfig() null，isMicrosoftOAuthConfigured() false", () => {
    stubEnv(false);
    expect(getMicrosoftOAuthConfig()).toBeNull();
    expect(isMicrosoftOAuthConfigured()).toBe(false);
  });

  it("齐备 → 返回配置，isMicrosoftOAuthConfigured() true", () => {
    stubEnv(true);
    const cfg = getMicrosoftOAuthConfig();
    expect(cfg).not.toBeNull();
    expect(cfg?.clientId).toBe(CLIENT_ID);
    expect(cfg?.clientSecret).toBe(CLIENT_SECRET);
    expect(cfg?.tenantId).toBe(TENANT_ID);
    expect(cfg?.redirectUri).toBe(REDIRECT_URI);
    expect(cfg?.scopes).toBe(DEFAULT_SCOPES);
    expect(isMicrosoftOAuthConfigured()).toBe(true);
  });

  it("缺 Client Secret → null（两项缺一不可）", () => {
    vi.stubEnv("MS_AUTH_CLIENT_ID", CLIENT_ID);
    vi.stubEnv("MS_AUTH_CLIENT_SECRET", "");
    expect(getMicrosoftOAuthConfig()).toBeNull();
  });

  it("未配置 Tenant ID → 默认 common", () => {
    vi.stubEnv("MS_AUTH_CLIENT_ID", CLIENT_ID);
    vi.stubEnv("MS_AUTH_CLIENT_SECRET", CLIENT_SECRET);
    vi.stubEnv("MS_AUTH_TENANT_ID", "");
    expect(getMicrosoftOAuthConfig()?.tenantId).toBe("common");
  });
});

describe("getMicrosoftRedirectUri", () => {
  it("优先返回 MS_AUTH_REDIRECT_URI", () => {
    stubEnv(true);
    expect(getMicrosoftRedirectUri("https://os.acadai.cn", "conn-real-outlook")).toBe(REDIRECT_URI);
  });

  it("未配置 MS_AUTH_REDIRECT_URI → 派生统一回调路径（2026-11-10 起不再带实例 ID）", () => {
    stubEnv(true);
    vi.stubEnv("MS_AUTH_REDIRECT_URI", "");
    expect(getMicrosoftRedirectUri("https://os.acadai.cn", "conn-real-outlook")).toBe(
      "https://os.acadai.cn/api/connectors/microsoft-oauth/callback",
    );
  });
});

describe("buildMicrosoftAuthorizeUrl", () => {
  it("正确构造 authorize 链接（tenant / client_id / redirect_uri / state / scope）", () => {
    stubEnv(true);
    const url = buildMicrosoftAuthorizeUrl({
      redirectUri: REDIRECT_URI,
      state: "co_abc123",
      scopes: "Mail.Read Mail.Send offline_access",
    });
    expect(url).toContain(
      "https://login.microsoftonline.com/common/oauth2/v2.0/authorize",
    );
    expect(url).toContain(`client_id=${CLIENT_ID}`);
    expect(url).toContain(`redirect_uri=${encodeURIComponent(REDIRECT_URI)}`);
    expect(url).toContain("state=co_abc123");
    expect(url).toContain("response_mode=query");
    // URLSearchParams 将空格编码为 +，解析回读时还原为空格
    expect(new URL(url).searchParams.get("scope")).toBe("Mail.Read Mail.Send offline_access");
  });

  it("指定租户 ID → 使用该租户端点", () => {
    stubEnv(true);
    vi.stubEnv("MS_AUTH_TENANT_ID", "42c02f11-1111-2222-3333-444455556666");
    const url = buildMicrosoftAuthorizeUrl({ redirectUri: REDIRECT_URI, state: "s" });
    expect(url).toContain(
      "https://login.microsoftonline.com/42c02f11-1111-2222-3333-444455556666/oauth2/v2.0/authorize",
    );
  });

  it("不传 scopes → 用默认 scope（MS_AUTH_SCOPES）", () => {
    stubEnv(true);
    const url = buildMicrosoftAuthorizeUrl({ redirectUri: REDIRECT_URI, state: "s" });
    const scope = new URL(url).searchParams.get("scope");
    expect(scope).toBe(DEFAULT_SCOPES);
  });

  it("未配置 → 抛错", () => {
    stubEnv(false);
    expect(() => buildMicrosoftAuthorizeUrl({ redirectUri: REDIRECT_URI, state: "s" })).toThrow(
      /MS_AUTH_CLIENT_ID/,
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
        access_token: "eyJh.eyJi.eyJj",
        refresh_token: "M.R3_BAY.-refresh",
        token_type: "Bearer",
        scope: "Mail.Read Mail.Send offline_access",
        expires_in: 3600,
      }),
    }));
    vi.stubGlobal("fetch", fetchMock);

    const token = await exchangeCodeForToken("code_1", REDIRECT_URI);
    expect(token.accessToken).toBe("eyJh.eyJi.eyJj");
    expect(token.refreshToken).toBe("M.R3_BAY.-refresh");
    expect(token.tokenType).toBe("Bearer");
    expect(token.scope).toBe("Mail.Read Mail.Send offline_access");
    expect(token.expiresIn).toBe(3600);

    // 校验请求体（application/x-www-form-urlencoded）包含 client_id / client_secret / code / redirect_uri / scope
    const [input, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(input)).toContain(
      "https://login.microsoftonline.com/common/oauth2/v2.0/token",
    );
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
    stubFetchError(401, { error: "invalid_client" });
    await expect(exchangeCodeForToken("bad", REDIRECT_URI)).rejects.toThrow(/401/);
  });

  it("ok 但无 access_token → 抛错", async () => {
    stubEnv(true);
    stubFetchJson({ error: "invalid_grant" });
    await expect(exchangeCodeForToken("bad", REDIRECT_URI)).rejects.toThrow(
      /Microsoft 换 token 失败.*invalid_grant/,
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
    await expect(exchangeCodeForToken("bad", REDIRECT_URI)).rejects.toThrow(/Microsoft 换 token 失败/);
  });
});

describe("getMicrosoftUserInfo", () => {
  it("成功返回 email / displayName / userPrincipalName", async () => {
    stubFetchJson({
      displayName: "Test User",
      userPrincipalName: "user@example.com",
      mail: "user@example.com",
      id: "user-id-1",
    });
    const info = await getMicrosoftUserInfo("eyJh.eyJi.eyJj");
    expect(info.displayName).toBe("Test User");
    expect(info.userPrincipalName).toBe("user@example.com");
    expect(info.email).toBe("user@example.com");
  });

  it("mail 为空 → email 回退到 userPrincipalName", async () => {
    stubFetchJson({
      displayName: "Test User",
      userPrincipalName: "user@example.com",
    });
    const info = await getMicrosoftUserInfo("t");
    expect(info.email).toBe("user@example.com");
  });

  it("resp 非 ok → 抛错", async () => {
    stubFetchError(403, { error: { code: "Forbidden" } });
    await expect(getMicrosoftUserInfo("bad")).rejects.toThrow(/403/);
  });
});

// ═══ 2026-11-01 override 通道收口（#034，镜像 github #033 用例结构）═══
describe("Microsoft OAuth 用户级凭据 override（#034 收口）", () => {
  const OV = { clientId: "ov-ms-id", clientSecret: "ov-ms-secret" };

  it("[长期红线] 仅 override、无 env → 配置可用", () => {
    stubEnv(false);
    const cfg = getMicrosoftOAuthConfig(OV);
    expect(cfg?.clientId).toBe(OV.clientId);
    expect(cfg?.clientSecret).toBe(OV.clientSecret);
  });

  it("[长期红线] override 优先于 env", () => {
    stubEnv(true);
    const cfg = getMicrosoftOAuthConfig(OV);
    expect(cfg?.clientId).toBe(OV.clientId);
  });

  it("[长期红线] 仅 override → authorize URL 使用 override 的 client_id", () => {
    stubEnv(false);
    const url = buildMicrosoftAuthorizeUrl({ redirectUri: REDIRECT_URI, state: "s-ov", override: OV });
    expect(url).toContain(`client_id=${OV.clientId}`);
  });

  it("[长期红线] 仅 override → 换 token 请求体使用 override 凭据", async () => {
    stubEnv(false);
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ access_token: "Ew.ov", refresh_token: "M.R3_ov", token_type: "Bearer" }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    const t = await exchangeCodeForToken("code-ov", REDIRECT_URI, OV);
    expect(t.refreshToken).toBe("M.R3_ov");
    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const body = new URLSearchParams(String(init.body));
    expect(body.get("client_id")).toBe(OV.clientId);
    expect(body.get("client_secret")).toBe(OV.clientSecret);
  });
});
