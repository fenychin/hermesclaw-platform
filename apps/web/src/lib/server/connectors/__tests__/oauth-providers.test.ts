/**
 * OAuth provider 分发器单元测试
 *
 * 验证：
 * - OAUTH_REGISTRY_TYPES 白名单与前端一致（github / gmail / outlook）
 * - isOAuthRegistryType 判定正确
 * - getOAuthProvider 按 registryType 返回对应 provider，未知类型抛错
 * - getOAuthConfig 未配置平台环境变量时返回 null
 * - provider.exchangeCodeForToken 统一映射 access_token / refresh_token / token_type / scope
 * - provider.getUserInfo 统一归一化 login / email / name / avatarUrl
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
  it("包含 github / gmail / outlook（与前端 page.tsx 保持一致）", () => {
    expect(OAUTH_REGISTRY_TYPES).toEqual(["github", "gmail", "outlook"]);
  });

  it("不包含未接入的 registryType", () => {
    expect(OAUTH_REGISTRY_TYPES).not.toContain("slack");
    expect(OAUTH_REGISTRY_TYPES).not.toContain("notion");
  });
});

describe("isOAuthRegistryType", () => {
  it("已接入 → true", () => {
    expect(isOAuthRegistryType("github")).toBe(true);
    expect(isOAuthRegistryType("gmail")).toBe(true);
    expect(isOAuthRegistryType("outlook")).toBe(true);
  });

  it("未接入 / 空串 → false", () => {
    expect(isOAuthRegistryType("slack")).toBe(false);
    expect(isOAuthRegistryType("")).toBe(false);
    expect(isOAuthRegistryType("code-executor")).toBe(false);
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

  it("未知 registryType → 抛错", () => {
    expect(() => getOAuthProvider("slack")).toThrow(/未知的 OAuth registryType/);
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
    expect(getOAuthConfig("github")).toBeNull();
    expect(getOAuthConfig("gmail")).toBeNull();
    expect(getOAuthConfig("outlook")).toBeNull();
    expect(getOAuthConfig("slack")).toBeNull();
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
