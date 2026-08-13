/**
 * E2E 冒烟测试：登录 admin → 调 redeem-url → 验证返回结构
 *
 * 1) GET /api/auth/csrf 拿 csrfToken cookie + token
 * 2) POST /api/auth/callback/credentials 登录拿 session cookie
 * 3) GET /api/governance/invite-tokens/{tokenId}/redeem-url 验证返回
 */
const path = require("path");
process.chdir(path.resolve(__dirname, "..", ".."));
const projectRoot = path.resolve(__dirname, "..", "..", "..");
require("dotenv").config({ path: path.resolve(process.cwd(), ".env") });
require("dotenv").config({
  path: path.resolve(process.cwd(), ".env.local"),
  override: true,
});
require("dotenv").config({
  path: path.resolve(process.cwd(), "apps/web/.env"),
});
require("dotenv").config({
  path: path.resolve(process.cwd(), "apps/web/.env.local"),
  override: true,
});

const BASE = "http://localhost:3000";
const tokenId = process.argv[2] || "tok-test-c867c6f9f8cc";
const adminEmail = process.argv[3] || "admin@hermesclaw.ai";
const adminPassword = process.argv[4] || "admin123456";

function parseSetCookie(headers) {
  const out = {};
  // Node 22 fetch: getSetCookie() returns array of "name=value; Path=/; ..."
  let arr = [];
  if (typeof headers.getSetCookie === "function") {
    try {
      arr = headers.getSetCookie();
    } catch (_) {
      arr = [];
    }
  }
  if (arr.length === 0) {
    const raw = headers.get("set-cookie");
    if (raw) {
      // 多 set-cookie 在 Node fetch 中可能合并成一个字符串
      arr = raw.split(/,(?=\s*[A-Za-z0-9_-]+=)/);
    }
  }
  for (const c of arr) {
    const [pair] = c.split(";");
    const eqIdx = pair.indexOf("=");
    if (eqIdx < 0) continue;
    const k = pair.slice(0, eqIdx).trim();
    const v = pair.slice(eqIdx + 1);
    out[k] = v;
  }
  return out;
}

function cookieHeader(jar) {
  return Object.entries(jar)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
}

(async () => {
  try {
    // 1) 拿 csrf
    const csrfRes = await fetch(`${BASE}/api/auth/csrf`);
    const csrfJson = await csrfRes.json();
    const csrfToken = csrfJson.csrfToken;
    const csrfCookies = parseSetCookie(csrfRes.headers);
    console.log("[1] CSRF:", csrfToken?.slice(0, 16) + "...");

    // 2) 登录
    const loginBody = new URLSearchParams({
      email: adminEmail,
      password: adminPassword,
      csrfToken,
      callbackUrl: `${BASE}/`,
      json: "true",
    });
    const loginRes = await fetch(`${BASE}/api/auth/callback/credentials`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Cookie: cookieHeader(csrfCookies),
      },
      body: loginBody.toString(),
      redirect: "manual",
    });
    const loginCookies = parseSetCookie(loginRes.headers);
    Object.assign(csrfCookies, loginCookies);
    const sessionToken = loginCookies["authjs.session-token"];
    console.log("[2] Login status:", loginRes.status);
    console.log("    session-token:", sessionToken?.slice(0, 16) + "...");

    if (!sessionToken) {
      console.error("No session token — login failed");
      process.exit(2);
    }

    // 3) 调 redeem-url 接口
    const headers = {
      Cookie: cookieHeader(csrfCookies),
      Accept: "application/json",
    };
    const r = await fetch(
      `${BASE}/api/governance/invite-tokens/${encodeURIComponent(tokenId)}/redeem-url`,
      { headers },
    );
    const j = await r.json().catch(() => null);
    console.log("[3] GET redeem-url status:", r.status);
    console.log("    body:", JSON.stringify(j, null, 2));

    if (r.status === 200 && j?.success && j?.redeemUrl) {
      console.log("\n[PASS] redeem-url 接口工作正常，URL 已解密");
    } else if (r.status === 410 && j?.error === "TOKEN_NOT_RESURFACABLE") {
      console.log("\n[WARN] Token 创建时未加密存储（expected for seed-test 直接 INSERT）");
    } else {
      console.log("\n[FAIL] 接口未返回正确结构");
    }

    // 4) 顺便验证 GET /api/governance/invite-campaigns 返回 email 字段
    const listRes = await fetch(`${BASE}/api/governance/invite-campaigns`, {
      headers,
    });
    const listJson = await listRes.json().catch(() => null);
    console.log("[4] GET list status:", listRes.status);
    if (listJson?.campaigns?.[0]?.tokens?.[0]) {
      const firstToken = listJson.campaigns.flatMap((c) => c.tokens)[0];
      console.log("    first token keys:", Object.keys(firstToken));
      console.log("    has email field:", "email" in firstToken);
      console.log("    first token sample:", JSON.stringify(firstToken, null, 2));
    }
  } catch (e) {
    console.error("ERR", e.message, e.stack);
    process.exit(1);
  }
})();
