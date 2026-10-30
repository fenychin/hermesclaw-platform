/**
 * OAuth provider 分发器单元测试
 *
 * 验证：
 * - OAUTH_REGISTRY_TYPES 白名单与前端一致（前后端共享单一真相源模块，8 通道）
 * - isOAuthRegistryType 判定正确
 * - getOAuthProvider 按 registryType 返回对应 provider，未知类型抛错
 * - getOAuthConfig 未配置平台环境变量时返回 null
 * - provider.exchangeCodeForToken 统一映射 access_token / refresh_token / token_type / scope
 * - provider.getUserInfo 统一归一化 login / email / name / avatarUrl
 * - 2026-10-30：slack / notion / hubspot 一键授权通道接入
 */
// @vitest-environment node
import { describe, it, expect, vi, afterEach } from "vitest";

import {
  OAUTH_REGISTRY_TYPES,
  isOAuthRegistryType,
  getOAuthProvider,
  getOAuthConfig,
} from "../oauth-providers";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("OAUTH_REGISTRY_TYPES 白名单", () => {
  it("包含 8 个已接入通道（前后端共享 oauth-registry-types.ts 单一真相源）", () => {
    expect(OAUTH_REGISTRY_TYPES).toEqual([
      "github",
      "gmail",
      "outlook",
      "slack",
      "notion",
      "hubspot",
      "zoho-crm",
      "zoho-mail",
    ]);
  });

  it("不包含未接入 / 已下线的 registryType", () => {
    expect(OAUTH_REGISTRY_TYPES).not.toContain("stripe");
    expect(OAUTH_REGISTRY_TYPES).not.toContain("code-executor");
    expect(OAUTH_REGISTRY_TYPES).not.toContain("sendgrid");
  });
});

describe("isOAuthRegistryType", () => {
  it("已接入 → true", () => {
    expect(isOAuthRegistryType("github")).toBe(true);
    expect(isOAuthRegistryType("gmail")).toBe(true);
    expect(isOAuthRegistryType("outlook")).toBe(true);
    expect(isOAuthRegistryType("slack")).toBe(true);
    expect(isOAuthRegistryType("notion")).toBe(true);
    expect(isOAuthRegistryType("hubspot")).toBe(true);
    expect(isOAuthRegistryType("zoho-crm")).toBe(true);
    expect(isOAuthRegistryType("zoho-mail")).toBe(true);
  });

  it("未接入 / 已下线 / 空串 → false", () => {
    expect(isOAuthRegistryType("stripe")).toBe(false);
    expect(isOAuthRegistryType("code-executor")).toBe(false);
    expect(isOAuthRegistryType("")).toBe(false);
  });
});

describe("getOAuthProvider", () => {
  it("github → GitHub provider", () => {
    const p = getOAuthProvider("github");
    expect(p.displayName).toBe("GitHub");
    expect(typeof p.isConfigured).toBe("function");
    expect(typeof p.buildAuthorizeUrl).toBe("function");
    expect(typeof p.exchangeCodeForToken).toBe("function");
    expect(typeof p.getUserInfo).toBe("function");
  });

  it("gmail → Gmail(Google) provider", () => {
    const p = getOAuthProvider("gmail");
    expect(p.displayName).toBe("Gmail");
  });

  it("outlook → Microsoft Graph provider", () => {
    const p = getOAuthProvider("outlook");
    expect(p.displayName).toBe("Microsoft Graph");
  });

  it("zoho-crm / zoho-mail → Zoho provider（共用 env，scope 不同）", () => {
    const crm = getOAuthProvider("zoho-crm");
    expect(crm.displayName).toBe("Zoho CRM");
    const mail = getOAuthProvider("zoho-mail");
    expect(mail.displayName).toBe("Zoho Mail");
  });

  it("2026-10-30 新通道：slack / notion / hubspot provider 就位", () => {
    expect(getOAuthProvider("slack").displayName).toBe("Slack");
    expect(getOAuthProvider("notion").displayName).toBe("Notion");
    expect(getOAuthProvider("hubspot").displayName).toBe("HubSpot");
  });

  it("未知 registryType → 抛错", () => {
    expect(() => getOAuthProvider("stripe")).toThrow(/未知的 OAuth registryType/);
    expect(() => getOAuthProvider("")).toThrow(/未知的 OAuth registryType/);
  });
});

describe("getOAuthConfig", () => {
  it("未配置平台环境变量 → 返回 null", () => {
    vi.stubEnv("GITHUB_CLIENT_ID", "");
    vi.stubEnv("GOOGLE_OAUTH_CLIENT_ID", "");
    vi.stubEnv("MS_AUTH_CLIENT_ID", "");
    vi.stubEnv("GITHUB_CLIENT_SECRET", "");
    vi.stubEnv("GOOGLE_OAUTH_CLIENT_SECRET", "");
    vi.stubEnv("MS_AUTH_CLIENT_SECRET", "");
    vi.stubEnv("ZOHO_OAUTH_CLIENT_ID", "");
    vi.stubEnv("ZOHO_OAUTH_CLIENT_SECRET", "");
    vi.stubEnv("SLACK_CLIENT_ID", "");
    vi.stubEnv("SLACK_CLIENT_SECRET", "");
    vi.stubEnv("NOTION_CLIENT_ID", "");
    vi.stubEnv("NOTION_CLIENT_SECRET", "");
    vi.stubEnv("HUBSPOT_CLIENT_ID", "");
    vi.stubEnv("HUBSPOT_CLIENT_SECRET", "");
    expect(getOAuthConfig("github")).toBeNull();
    expect(getOAuthConfig("gmail")).toBeNull();
    expect(getOAuthConfig("outlook")).toBeNull();
    expect(getOAuthConfig("zoho-crm")).toBeNull();
    expect(getOAuthConfig("zoho-mail")).toBeNull();
    expect(getOAuthConfig("slack")).toBeNull();
    expect(getOAuthConfig("notion")).toBeNull();
    expect(getOAuthConfig("hubspot")).toBeNull();
  });

  it("Github 齐备 → 返回配置", () => {
    vi.stubEnv("GITHUB_CLIENT_ID", "Iv1.abc");
    vi.stubEnv("GITHUB_CLIENT_SECRET", "secret");
    expect(getOAuthConfig("github")).not.toBeNull();
  });

  it("Google 齐备 → 返回配置", () => {
    vi.stubEnv("GOOGLE_OAUTH_CLIENT_ID", "abc.apps.googleusercontent.com");
    vi.stubEnv("GOOGLE_OAUTH_CLIENT_SECRET", "secret");
    expect(getOAuthConfig("gmail")).not.toBeNull();
  });

  it("Microsoft 齐备 → 返回配置", () => {
    vi.stubEnv("MS_AUTH_CLIENT_ID", "00000000-0000-0000-0000-000000000001");
    vi.stubEnv("MS_AUTH_CLIENT_SECRET", "secret");
    expect(getOAuthConfig("outlook")).not.toBeNull();
  });
});

describe("provider 统一 token 映射", () => {
  it("gmail 映射 access_token / refresh_token / token_type / scope", async () => {
    vi.stubEnv("GOOGLE_OAUTH_CLIENT_ID", "abc.apps.googleusercontent.com");
    vi.stubEnv("GOOGLE_OAUTH_CLIENT_SECRET", "secret");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          access_token: "ya29.token",
          refresh_token: "1//refresh",
          token_type: "Bearer",
          scope: "gmail.send",
        }),
      })),
    );
    const p = getOAuthProvider("gmail");
    const t = await p.exchangeCodeForToken("code_1", "https://os.acadai.cn/callback");
    expect(t.accessToken).toBe("ya29.token");
    expect(t.refreshToken).toBe("1//refresh");
    expect(t.tokenType).toBe("Bearer");
    expect(t.scope).toBe("gmail.send");
    expect(t.expiresIn).toBeUndefined();
  });

  it("github 不产生 refresh_token（GitHub 无 refresh token）", async () => {
    vi.stubEnv("GITHUB_CLIENT_ID", "Iv1.abc");
    vi.stubEnv("GITHUB_CLIENT_SECRET", "secret");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ access_token: "gho_token", token_type: "bearer", scope: "repo" }),
      })),
    );
    const p = getOAuthProvider("github");
    const t = await p.exchangeCodeForToken("code_1", "https://os.acadai.cn/callback");
    expect(t.accessToken).toBe("gho_token");
    expect(t.refreshToken).toBeUndefined();
  });
});

describe("provider 统一用户信息归一化", () => {
  it("github 归一化 login / name / email / avatarUrl", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          login: "octocat",
          name: "The Octocat",
          email: "octocat@github.com",
          avatar_url: "https://avatar",
        }),
      })),
    );
    const u = await getOAuthProvider("github").getUserInfo("gho_token");
    expect(u.login).toBe("octocat");
    expect(u.name).toBe("The Octocat");
    expect(u.email).toBe("octocat@github.com");
    expect(u.avatarUrl).toBe("https://avatar");
  });

  it("microsoft 归一化 email / displayName→name（不显示 login）", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          displayName: "Test User",
          userPrincipalName: "user@example.com",
          mail: "user@example.com",
        }),
      })),
    );
    const u = await getOAuthProvider("outlook").getUserInfo("eyJh.eyJi.eyJj");
    expect(u.email).toBe("user@example.com");
    expect(u.name).toBe("Test User");
    expect(u.login).toBeUndefined();
  });
});

describe("Zoho provider（zoho-crm / zoho-mail）", () => {
  it("授权 URL 指向 accounts.zoho.com 且 scope 按通道区分（逗号分隔）", () => {
    vi.stubEnv("ZOHO_OAUTH_CLIENT_ID", "1000.TESTCLIENT");
    vi.stubEnv("ZOHO_OAUTH_CLIENT_SECRET", "secret");
    // 隔离本机/生产 env 的数据中心覆盖（.env.local 可能配 .com.cn），锁定默认区断言
    vi.stubEnv("ZOHO_OAUTH_ACCOUNTS_URL", "");
    const state = "co_test123";
    const redirectUri = "https://os.acadai.cn/api/connectors/conn-real-zoho-crm/oauth/callback";

    const crmUrl = getOAuthProvider("zoho-crm").buildAuthorizeUrl({ redirectUri, state });
    expect(crmUrl).toContain("https://accounts.zoho.com/oauth/v2/auth?");
    expect(crmUrl).toContain(encodeURIComponent("ZohoCRM.modules.ALL,ZohoCRM.settings.READ"));
    expect(crmUrl).toContain("access_type=offline");
    expect(crmUrl).toContain("prompt=consent");

    const mailUrl = getOAuthProvider("zoho-mail").buildAuthorizeUrl({
      redirectUri: "https://os.acadai.cn/api/connectors/conn-real-zoho-mail/oauth/callback",
      state,
    });
    expect(mailUrl).toContain(encodeURIComponent("ZohoMail.messages.ALL,ZohoMail.accounts.READ"));
  });

  it("数据中心端点可通过 ZOHO_OAUTH_ACCOUNTS_URL 覆盖（如欧洲区）", () => {
    vi.stubEnv("ZOHO_OAUTH_CLIENT_ID", "1000.TESTCLIENT");
    vi.stubEnv("ZOHO_OAUTH_CLIENT_SECRET", "secret");
    vi.stubEnv("ZOHO_OAUTH_ACCOUNTS_URL", "https://accounts.zoho.eu/");
    const url = getOAuthProvider("zoho-crm").buildAuthorizeUrl({
      redirectUri: "https://os.acadai.cn/api/connectors/x/oauth/callback",
      state: "s",
    });
    expect(url).toContain("https://accounts.zoho.eu/oauth/v2/auth?");
  });

  it("回调 URL：默认 origin + 统一回调路径（2026-10-07 起，state 反查连接器），env 覆盖优先", () => {
    vi.stubEnv("ZOHO_OAUTH_CLIENT_ID", "1000.TESTCLIENT");
    vi.stubEnv("ZOHO_OAUTH_CLIENT_SECRET", "secret");
    const p = getOAuthProvider("zoho-mail");
    expect(p.getRedirectUri("https://os.acadai.cn", "conn-real-zoho-mail")).toBe(
      "https://os.acadai.cn/api/connectors/zoho-oauth/callback",
    );
    vi.stubEnv("ZOHO_OAUTH_REDIRECT_URI", "https://os.acadai.cn/api/connectors/custom/oauth/callback");
    expect(p.getRedirectUri("https://os.acadai.cn", "conn-real-zoho-mail")).toBe(
      "https://os.acadai.cn/api/connectors/custom/oauth/callback",
    );
  });

  it("code 换 token 映射 access_token / refresh_token / expires_in / api_domain", async () => {
    vi.stubEnv("ZOHO_OAUTH_CLIENT_ID", "1000.TESTCLIENT");
    vi.stubEnv("ZOHO_OAUTH_CLIENT_SECRET", "secret");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          access_token: "1000.zoho.token",
          refresh_token: "1000.refresh",
          token_type: "Bearer",
          scope: "ZohoCRM.modules.ALL",
          expires_in: "3600",
          api_domain: "https://www.zohoapis.com",
        }),
      })),
    );
    const t = await getOAuthProvider("zoho-crm").exchangeCodeForToken(
      "code_1",
      "https://os.acadai.cn/api/connectors/conn-real-zoho-crm/oauth/callback",
    );
    expect(t.accessToken).toBe("1000.zoho.token");
    expect(t.refreshToken).toBe("1000.refresh");
    expect(t.tokenType).toBe("Bearer");
    expect(t.expiresIn).toBe(3600);
  });

  it("Zoho 换 token 失败时抛出含 error 的错误", async () => {
    vi.stubEnv("ZOHO_OAUTH_CLIENT_ID", "1000.TESTCLIENT");
    vi.stubEnv("ZOHO_OAUTH_CLIENT_SECRET", "secret");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 400,
        json: async () => ({ error: "invalid_code" }),
      })),
    );
    await expect(
      getOAuthProvider("zoho-crm").exchangeCodeForToken("bad", "https://x/cb"),
    ).rejects.toThrow(/Zoho 换 token 失败 400: invalid_code/);
  });

  it("未配置 ZOHO_OAUTH_* 时 isConfigured=false（前端降级为手动填凭据）", () => {
    vi.stubEnv("ZOHO_OAUTH_CLIENT_ID", "");
    vi.stubEnv("ZOHO_OAUTH_CLIENT_SECRET", "");
    expect(getOAuthProvider("zoho-crm").isConfigured()).toBe(false);
    expect(getOAuthProvider("zoho-mail").isConfigured()).toBe(false);
  });
});

describe("Slack provider（2026-10-30 接入）", () => {
  it("授权 URL 指向 slack.com/oauth/v2/authorize 且携带默认 bot scopes", () => {
    vi.stubEnv("SLACK_CLIENT_ID", "123.456");
    vi.stubEnv("SLACK_CLIENT_SECRET", "secret");
    const url = getOAuthProvider("slack").buildAuthorizeUrl({
      redirectUri: "https://os.acadai.cn/api/connectors/conn-real-slack/oauth/callback",
      state: "co_test",
    });
    expect(url).toContain("https://slack.com/oauth/v2/authorize?");
    expect(url).toContain("client_id=123.456");
    expect(url).toContain(encodeURIComponent("chat:write"));
  });

  it("code 换 token 映射 bot access_token（Slack 无 refresh token）", async () => {
    vi.stubEnv("SLACK_CLIENT_ID", "123.456");
    vi.stubEnv("SLACK_CLIENT_SECRET", "secret");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          access_token: "xoxb-token",
          token_type: "bot",
          scope: "chat:write,channels:read",
          team: { name: "Acme" },
        }),
      })),
    );
    const t = await getOAuthProvider("slack").exchangeCodeForToken(
      "code_1",
      "https://os.acadai.cn/cb",
    );
    expect(t.accessToken).toBe("xoxb-token");
    expect(t.tokenType).toBe("bot");
    expect(t.refreshToken).toBeUndefined();
  });

  it("Slack 返回 ok=false 时抛出含 error 的错误", async () => {
    vi.stubEnv("SLACK_CLIENT_ID", "123.456");
    vi.stubEnv("SLACK_CLIENT_SECRET", "secret");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ ok: false, error: "invalid_code" }),
      })),
    );
    await expect(
      getOAuthProvider("slack").exchangeCodeForToken("bad", "https://x/cb"),
    ).rejects.toThrow(/Slack 换 token 失败 200: invalid_code/);
  });
});

describe("Notion provider（2026-10-30 接入）", () => {
  it("code 换 token 走 Basic 认证并映射 workspace 信息", async () => {
    vi.stubEnv("NOTION_CLIENT_ID", "client-abc");
    vi.stubEnv("NOTION_CLIENT_SECRET", "secret_abc");
    const fetchMock = vi.fn(async (_url: string | URL, init?: RequestInit) => ({
      ok: true,
      status: 200,
      json: async () => ({
        access_token: "secret_token",
        token_type: "bearer",
        workspace_name: "Acme HQ",
      }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    const t = await getOAuthProvider("notion").exchangeCodeForToken(
      "code_1",
      "https://os.acadai.cn/cb",
    );
    expect(t.accessToken).toBe("secret_token");
    expect(t.tokenType).toBe("bearer");
    // Notion 要求 Basic base64(client_id:client_secret)
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect((init.headers as Record<string, string>).Authorization).toBe(
      `Basic ${Buffer.from("client-abc:secret_abc").toString("base64")}`,
    );
  });

  it("Notion 换 token 失败时抛出含 error 的错误", async () => {
    vi.stubEnv("NOTION_CLIENT_ID", "client-abc");
    vi.stubEnv("NOTION_CLIENT_SECRET", "secret_abc");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 400,
        json: async () => ({ error: "invalid_grant" }),
      })),
    );
    await expect(
      getOAuthProvider("notion").exchangeCodeForToken("bad", "https://x/cb"),
    ).rejects.toThrow(/Notion 换 token 失败 400/);
  });
});

describe("HubSpot provider（2026-10-30 接入）", () => {
  it("授权 URL 指向 app.hubspot.com/oauth/authorize 且携带 CRM scopes", () => {
    vi.stubEnv("HUBSPOT_CLIENT_ID", "hs-client");
    vi.stubEnv("HUBSPOT_CLIENT_SECRET", "secret");
    const url = getOAuthProvider("hubspot").buildAuthorizeUrl({
      redirectUri: "https://os.acadai.cn/api/connectors/conn-real-hubspot/oauth/callback",
      state: "co_test",
    });
    expect(url).toContain("https://app.hubspot.com/oauth/authorize?");
    expect(url).toContain(encodeURIComponent("crm.objects.contacts.read"));
  });

  it("code 换 token 映射 access_token / refresh_token / expires_in", async () => {
    vi.stubEnv("HUBSPOT_CLIENT_ID", "hs-client");
    vi.stubEnv("HUBSPOT_CLIENT_SECRET", "secret");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          access_token: "eyJ.hubspot",
          refresh_token: "hs-refresh",
          token_type: "bearer",
          expires_in: 1800,
        }),
      })),
    );
    const t = await getOAuthProvider("hubspot").exchangeCodeForToken(
      "code_1",
      "https://os.acadai.cn/cb",
    );
    expect(t.accessToken).toBe("eyJ.hubspot");
    expect(t.refreshToken).toBe("hs-refresh");
    expect(t.expiresIn).toBe(1800);
  });

  it("未配置 HUBSPOT_* 时 isConfigured=false（前端降级为手动填 Private App Token）", () => {
    vi.stubEnv("HUBSPOT_CLIENT_ID", "");
    vi.stubEnv("HUBSPOT_CLIENT_SECRET", "");
    expect(getOAuthProvider("hubspot").isConfigured()).toBe(false);
  });
});
