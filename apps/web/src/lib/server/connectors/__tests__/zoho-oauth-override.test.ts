/**
 * Zoho 用户级凭据 override 单测（2026-10-07 简化配置流程）
 *
 * 场景：服务端 env 未配置 ZOHO_OAUTH_* 时，用户在连接器表单填 Client ID/Secret
 * （ConnectorSetup 解密后传入 override），即可完成一键授权 —— Refresh Token 由
 * 回调自动换取。以下用例锁定 override 优先级与缺失行为。
 */
import { describe, it, expect, vi, afterEach } from "vitest";

const { getZohoOAuthConfigWithOverride, buildZohoAuthorizeUrl, exchangeZohoCodeForToken } =
  await import("@/lib/server/connectors/zoho-oauth");

const USER = { clientId: "1000.USERLEVELCLIENTID", clientSecret: "user-secret-abc" };

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("getZohoOAuthConfigWithOverride — 凭据优先级", () => {
  it("[长期红线] env 未配置 + 用户 override 存在 → override 生效（用户只填 2 个字段即可授权）", () => {
    vi.stubEnv("ZOHO_OAUTH_CLIENT_ID", "");
    vi.stubEnv("ZOHO_OAUTH_CLIENT_SECRET", "");
    const cfg = getZohoOAuthConfigWithOverride(USER);
    expect(cfg?.clientId).toBe(USER.clientId);
    expect(cfg?.clientSecret).toBe(USER.clientSecret);
  });

  it("[长期红线] env 与 override 同时存在 → override 优先（用户级凭据覆盖全局）", () => {
    vi.stubEnv("ZOHO_OAUTH_CLIENT_ID", "1000.ENVLEVELID");
    vi.stubEnv("ZOHO_OAUTH_CLIENT_SECRET", "env-secret");
    const cfg = getZohoOAuthConfigWithOverride(USER);
    expect(cfg?.clientId).toBe(USER.clientId);
  });

  it("[长期红线] 两者均缺失 → null（调用方报错引导用户填表单）", () => {
    vi.stubEnv("ZOHO_OAUTH_CLIENT_ID", "");
    vi.stubEnv("ZOHO_OAUTH_CLIENT_SECRET", "");
    expect(getZohoOAuthConfigWithOverride({})).toBeNull();
    expect(getZohoOAuthConfigWithOverride({ clientId: "only-id" })).toBeNull();
  });
});

describe("buildZohoAuthorizeUrl / exchangeZohoCodeForToken — override 透传", () => {
  it("[长期红线] env 未配置时用 override 构造授权 URL（含用户 client_id 与 offline consent）", () => {
    vi.stubEnv("ZOHO_OAUTH_CLIENT_ID", "");
    vi.stubEnv("ZOHO_OAUTH_CLIENT_SECRET", "");
    const url = buildZohoAuthorizeUrl({
      redirectUri: "https://os.acadai.cn/api/connectors/x/oauth/callback",
      state: "st-123",
      defaultScopes: "ZohoMail.messages.ALL,ZohoMail.accounts.READ",
      override: USER,
    });
    expect(url).toContain("client_id=1000.USERLEVELCLIENTID");
    expect(url).toContain("access_type=offline");
    expect(url).toContain("prompt=consent");
    expect(url).toContain("state=st-123");
  });

  it("[长期红线] env 未配置时用 override 换 token（form 提交用户凭据）", async () => {
    vi.stubEnv("ZOHO_OAUTH_CLIENT_ID", "");
    vi.stubEnv("ZOHO_OAUTH_CLIENT_SECRET", "");
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          access_token: "at-1",
          refresh_token: "rt-1",
          token_type: "Bearer",
          expires_in: "3600",
          api_domain: "https://www.zohoapis.com",
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const t = await exchangeZohoCodeForToken("code-1", "https://cb", USER);
    expect(t.refreshToken).toBe("rt-1");
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = String(init.body);
    expect(body).toContain(`client_id=${encodeURIComponent(USER.clientId)}`);
    expect(body).toContain(`client_secret=${encodeURIComponent(USER.clientSecret)}`);
  });

  it("无任何凭据时换 token 抛出可读错误（不再暴露 env 变量名给终端用户）", async () => {
    vi.stubEnv("ZOHO_OAUTH_CLIENT_ID", "");
    vi.stubEnv("ZOHO_OAUTH_CLIENT_SECRET", "");
    await expect(exchangeZohoCodeForToken("code-1", "https://cb")).rejects.toThrow(
      /未保存 Client 凭据/,
    );
  });
});

describe("accountsUrlOverride — 实例级数据中心（国际版/中国版全打通）", () => {
  const REDIRECT = "https://os.acadai.cn/api/connectors/x/oauth/callback";

  it("[长期红线] DC=COM override → 授权 URL 打到 accounts.zoho.com（即使 env 指向 .com.cn）", () => {
    vi.stubEnv("ZOHO_OAUTH_CLIENT_ID", "");
    vi.stubEnv("ZOHO_OAUTH_CLIENT_SECRET", "");
    vi.stubEnv("ZOHO_OAUTH_ACCOUNTS_URL", "https://accounts.zoho.com.cn");
    const url = buildZohoAuthorizeUrl({
      redirectUri: REDIRECT,
      state: "s",
      defaultScopes: "ZohoMail.accounts.READ",
      override: { ...USER, accountsUrlOverride: "https://accounts.zoho.com" },
    });
    expect(url.startsWith("https://accounts.zoho.com/oauth/v2/auth")).toBe(true);
    expect(url).not.toContain("zoho.com.cn");
  });

  it("[长期红线] 无 accountsUrlOverride → 回退 env（中国版端点）", () => {
    vi.stubEnv("ZOHO_OAUTH_CLIENT_ID", "");
    vi.stubEnv("ZOHO_OAUTH_CLIENT_SECRET", "");
    vi.stubEnv("ZOHO_OAUTH_ACCOUNTS_URL", "https://accounts.zoho.com.cn");
    const url = buildZohoAuthorizeUrl({
      redirectUri: REDIRECT,
      state: "s",
      defaultScopes: "ZohoMail.accounts.READ",
      override: USER,
    });
    expect(url.startsWith("https://accounts.zoho.com.cn/oauth/v2/auth")).toBe(true);
  });
});
