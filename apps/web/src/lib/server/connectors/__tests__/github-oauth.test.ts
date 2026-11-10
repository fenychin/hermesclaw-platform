/**
 * GitHub OAuth App 帮助模块单元测试
 *
 * 验证：
 * - 未配置环境变量 → getGitHubOAuthConfig() null / isGitHubOAuthConfigured() false
 * - buildGitHubAuthorizeUrl 正确构造 authorize 链接（client_id / redirect_uri / state / scope）
 * - getGitHubRedirectUri 优先 GITHUB_REDIRECT_URI，否则派生 origin + 回调路径
 * - exchangeCodeForToken：成功返回 access_token / token_type / scope；失败抛错
 * - getGitHubUserInfo：成功返回 login / avatar；失败抛错
 */
// @vitest-environment node
import { describe, it, expect, vi, afterEach } from "vitest";

import {
  getGitHubOAuthConfig,
  isGitHubOAuthConfigured,
  getGitHubRedirectUri,
  buildGitHubAuthorizeUrl,
  exchangeCodeForToken,
  getGitHubUserInfo,
} from "../github-oauth";

const CLIENT_ID = "Iv1.9fa3ab78cdef1234";
const CLIENT_SECRET = "abc1234567890fedcba9876543210";
const REDIRECT_URI = "https://os.acadai.cn/api/connectors/conn-real-github/oauth/callback";
const DEFAULT_SCOPES = "repo read:org read:user user:email";

function stubEnv(on: boolean) {
  if (on) {
    vi.stubEnv("GITHUB_CLIENT_ID", CLIENT_ID);
    vi.stubEnv("GITHUB_CLIENT_SECRET", CLIENT_SECRET);
    vi.stubEnv("GITHUB_REDIRECT_URI", REDIRECT_URI);
    vi.stubEnv("GITHUB_SCOPES", DEFAULT_SCOPES);
  } else {
    vi.stubEnv("GITHUB_CLIENT_ID", "");
    vi.stubEnv("GITHUB_CLIENT_SECRET", "");
    vi.stubEnv("GITHUB_REDIRECT_URI", "");
    vi.stubEnv("GITHUB_SCOPES", "");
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

describe("GitHub OAuth 配置读取", () => {
  it("未配置环境变量 → getGitHubOAuthConfig() null，isGitHubOAuthConfigured() false", () => {
    stubEnv(false);
    expect(getGitHubOAuthConfig()).toBeNull();
    expect(isGitHubOAuthConfigured()).toBe(false);
  });

  it("齐备 → 返回配置，isGitHubOAuthConfigured() true", () => {
    stubEnv(true);
    const cfg = getGitHubOAuthConfig();
    expect(cfg).not.toBeNull();
    expect(cfg?.clientId).toBe(CLIENT_ID);
    expect(cfg?.clientSecret).toBe(CLIENT_SECRET);
    expect(cfg?.redirectUri).toBe(REDIRECT_URI);
    expect(cfg?.scopes).toBe(DEFAULT_SCOPES);
    expect(isGitHubOAuthConfigured()).toBe(true);
  });

  it("缺 Client Secret → null（两项缺一不可）", () => {
    vi.stubEnv("GITHUB_CLIENT_ID", CLIENT_ID);
    vi.stubEnv("GITHUB_CLIENT_SECRET", "");
    expect(getGitHubOAuthConfig()).toBeNull();
  });

  it("[长期红线] override 优先于 env（#027 泛化收口：用户级 Client 凭据 > 服务端 env）", () => {
    stubEnv(true);
    const cfg = getGitHubOAuthConfig({
      clientId: "Ov23li_override_id",
      clientSecret: "override_secret",
    });
    expect(cfg?.clientId).toBe("Ov23li_override_id");
    expect(cfg?.clientSecret).toBe("override_secret");
    // redirectUri/scopes 仍走 env（凭据覆盖不改变回调与 scope 契约）
    expect(cfg?.redirectUri).toBe(REDIRECT_URI);
    expect(cfg?.scopes).toBe(DEFAULT_SCOPES);
  });

  it("仅 override、无 env → 配置可用（表单路径不依赖管理员配 env）", () => {
    stubEnv(false);
    const cfg = getGitHubOAuthConfig({
      clientId: "Ov23li_override_id",
      clientSecret: "override_secret",
    });
    expect(cfg?.clientId).toBe("Ov23li_override_id");
    expect(cfg?.clientSecret).toBe("override_secret");
  });

  it("override 空白值 → 回落 env", () => {
    stubEnv(true);
    const cfg = getGitHubOAuthConfig({ clientId: "  ", clientSecret: null });
    expect(cfg?.clientId).toBe(CLIENT_ID);
    expect(cfg?.clientSecret).toBe(CLIENT_SECRET);
  });
});

describe("getGitHubRedirectUri", () => {
  it("优先返回 GITHUB_REDIRECT_URI", () => {
    stubEnv(true);
    expect(getGitHubRedirectUri("https://os.acadai.cn", "conn-real-github")).toBe(REDIRECT_URI);
  });

  it("未配置 GITHUB_REDIRECT_URI → 派生统一回调路径（2026-11-10 起不再带实例 ID）", () => {
    stubEnv(true);
    vi.stubEnv("GITHUB_REDIRECT_URI", "");
    expect(getGitHubRedirectUri("https://os.acadai.cn", "conn-real-github")).toBe(
      "https://os.acadai.cn/api/connectors/github-oauth/callback",
    );
  });
});

describe("buildGitHubAuthorizeUrl", () => {
  it("正确构造 authorize 链接（client_id / redirect_uri / state / scope）", () => {
    stubEnv(true);
    const url = buildGitHubAuthorizeUrl({
      redirectUri: REDIRECT_URI,
      state: "co_abc123",
      scopes: "repo",
    });
    expect(url).toContain("https://github.com/login/oauth/authorize");
    expect(url).toContain(`client_id=${CLIENT_ID}`);
    expect(url).toContain(`redirect_uri=${encodeURIComponent(REDIRECT_URI)}`);
    expect(url).toContain("state=co_abc123");
    expect(url).toContain("scope=repo");
  });

  it("不传 scopes → 用默认 scope（GITHUB_SCOPES）", () => {
    stubEnv(true);
    const url = buildGitHubAuthorizeUrl({ redirectUri: REDIRECT_URI, state: "s" });
    // URLSearchParams 将空格编码为 +，解析回读时还原为空格
    const scope = new URL(url).searchParams.get("scope");
    expect(scope).toBe(DEFAULT_SCOPES);
  });

  it("未配置 → 抛错", () => {
    stubEnv(false);
    expect(() =>
      buildGitHubAuthorizeUrl({ redirectUri: REDIRECT_URI, state: "s" }),
    ).toThrow(/GITHUB_CLIENT_ID/);
  });

  it("[长期红线] 仅 override、无 env → authorize URL 使用 override 的 client_id", () => {
    stubEnv(false);
    const url = buildGitHubAuthorizeUrl({
      redirectUri: REDIRECT_URI,
      state: "co_ov1",
      override: { clientId: "Ov23li_override_id", clientSecret: "override_secret" },
    });
    expect(url).toContain("client_id=Ov23li_override_id");
    expect(url).toContain("state=co_ov1");
  });
});

describe("exchangeCodeForToken", () => {
  it("用 code 换 access_token 成功，返回 token_type / scope", async () => {
    stubEnv(true);
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ access_token: "gho_token1", token_type: "bearer", scope: "repo" }),
    }));
    vi.stubGlobal("fetch", fetchMock);

    const token = await exchangeCodeForToken("code_1", REDIRECT_URI);
    expect(token.accessToken).toBe("gho_token1");
    expect(token.tokenType).toBe("bearer");
    expect(token.scope).toBe("repo");

    // 校验请求体包含 client_id / client_secret / code / redirect_uri
    const [input, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(input)).toContain("/login/oauth/access_token");
    const body = JSON.parse(String(init.body));
    expect(body.client_id).toBe(CLIENT_ID);
    expect(body.client_secret).toBe(CLIENT_SECRET);
    expect(body.code).toBe("code_1");
    expect(body.redirect_uri).toBe(REDIRECT_URI);
  });

  it("resp 非 ok → 抛错", async () => {
    stubEnv(true);
    stubFetchError(400, { error: "bad_verification_code" });
    await expect(exchangeCodeForToken("bad", REDIRECT_URI)).rejects.toThrow(/400/);
  });

  it("[长期红线] 仅 override、无 env → 换 token 请求体使用 override 凭据（回调链路收口）", async () => {
    stubEnv(false);
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ access_token: "gho_ov_token", token_type: "bearer", scope: "repo" }),
    }));
    vi.stubGlobal("fetch", fetchMock);

    const token = await exchangeCodeForToken("code_ov", REDIRECT_URI, {
      clientId: "Ov23li_override_id",
      clientSecret: "override_secret",
    });
    expect(token.accessToken).toBe("gho_ov_token");

    const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.client_id).toBe("Ov23li_override_id");
    expect(body.client_secret).toBe("override_secret");
  });

  it("ok 但无 access_token → 抛错", async () => {
    stubEnv(true);
    stubFetchJson({ error: "incorrect_client_credentials" });
    await expect(exchangeCodeForToken("bad", REDIRECT_URI)).rejects.toThrow(
      /GitHub 换 token 失败.*incorrect_client_credentials/,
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
    await expect(exchangeCodeForToken("bad", REDIRECT_URI)).rejects.toThrow(/GitHub 换 token 失败/);
  });
});

describe("getGitHubUserInfo", () => {
  it("成功返回 login / name / email / avatarUrl", async () => {
    stubFetchJson({
      login: "octocat",
      name: "The Octocat",
      email: "octocat@github.com",
      avatar_url: "https://avatar",
    });
    const info = await getGitHubUserInfo("gho_token1");
    expect(info.login).toBe("octocat");
    expect(info.name).toBe("The Octocat");
    expect(info.email).toBe("octocat@github.com");
    expect(info.avatarUrl).toBe("https://avatar");
  });

  it("resp 非 ok → 抛错", async () => {
    stubFetchError(403, { message: "rate limit" });
    await expect(getGitHubUserInfo("bad")).rejects.toThrow(/403/);
  });
});
