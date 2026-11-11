/**
 * HubSpot PKCE 单测（2026-10-31 UIRR #030 追加）
 *
 * 事故：HubSpot 新建应用强制 PKCE，授权请求缺 code_challenge 报
 * 「缺少 code challenge 参数。此授权请求需要 PKCE」。
 * 锁定：challenge = BASE64URL(SHA256(verifier)) 确定性、授权 URL 参数、
 * token 交换携带 code_verifier、provider requiresPkce 标志。
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { createHash } from "node:crypto";

const { createPkcePair } = await import("@/lib/connectors/pkce");
const { buildHubSpotAuthorizeUrl, exchangeCodeForToken } = await import(
  "@/lib/server/connectors/hubspot-oauth"
);
const { getOAuthProvider } = await import("@/lib/server/connectors/oauth-providers");

const CLIENT = { clientId: "hs-pkce-client", clientSecret: "hs-pkce-secret" };

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("createPkcePair — RFC 7636 S256", () => {
  it("[长期红线] challenge = BASE64URL(SHA256(verifier))，verifier ≥43 字符且 url-safe", () => {
    const { verifier, challenge } = createPkcePair();
    expect(verifier.length).toBeGreaterThanOrEqual(43);
    expect(verifier).toMatch(/^[A-Za-z0-9_-]+$/);
    const expected = createHash("sha256").update(verifier, "utf-8").digest("base64url");
    expect(challenge).toBe(expected);
    // 两次生成不重随机
    expect(createPkcePair().verifier).not.toBe(verifier);
  });
});

describe("buildHubSpotAuthorizeUrl — PKCE 参数", () => {
  it("[长期红线] 携带 codeChallenge → URL 含 code_challenge + code_challenge_method=S256", () => {
    const url = buildHubSpotAuthorizeUrl({
      redirectUri: "http://localhost:3000/api/connectors/hubspot-oauth/callback",
      state: "st-1",
      override: CLIENT,
      codeChallenge: "test-challenge-abc",
    });
    expect(url).toContain("code_challenge=test-challenge-abc");
    expect(url).toContain("code_challenge_method=S256");
  });

  it("未带 codeChallenge → URL 不含 PKCE 参数（其他平台不受影响）", () => {
    const url = buildHubSpotAuthorizeUrl({
      redirectUri: "http://localhost:3000/cb",
      state: "st-2",
      override: CLIENT,
    });
    expect(url).not.toContain("code_challenge");
  });
});

describe("exchangeCodeForToken — code_verifier 回传", () => {
  it("[长期红线] 携带 codeVerifier → token 请求 form 含 code_verifier", async () => {
    vi.stubEnv("HUBSPOT_CLIENT_ID", "");
    vi.stubEnv("HUBSPOT_CLIENT_SECRET", "");
    const fetchMock = vi.fn(async () =>
      jsonResponse({ access_token: "at-pkce", refresh_token: "rt-pkce" }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await exchangeCodeForToken("code-1", "http://localhost:3000/cb", CLIENT, "my-verifier");
    const body = String((fetchMock.mock.calls[0]![1] as RequestInit).body);
    expect(body).toContain(`code_verifier=${encodeURIComponent("my-verifier")}`);
    expect(body).toContain("grant_type=authorization_code");
  });

  it("provider 标志：hubspot.requiresPkce = true", async () => {
    const provider = getOAuthProvider("hubspot");
    expect(provider.requiresPkce).toBe(true);
  });
});

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}
