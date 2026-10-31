/**
 * Zoho Mail REST 执行器单测（2026-10-30 UIRR #028）
 *
 * 锁定行为：
 *   - 端点推导优先级（env 显式覆盖 > 持久化 accountsUrl > ZOHO_DC 映射 > env accounts > 默认）
 *   - 401 自动刷新重试链（刷新 → 合并写回 → 重试成功）
 *   - 刷新写回【合并】语义（保留 Client 凭据等其他键 —— 回调整写覆盖的回归锚点）
 *   - accounts 只读验连 / send 发信的 payload 形态与 ActionReceipt / 审计
 *   - 隐私红线：审计与回执不含邮件正文 / 主题 / 收件人地址 / token 值
 */
import { describe, it, expect, vi, afterEach, beforeAll } from "vitest";

import {
  deriveMailApiBase,
  resolveZohoMailApiBase,
  loadZohoMailAuth,
  listZohoMailAccounts,
  sendZohoMail,
} from "../zoho-mail-connector";
import { encryptCredential, decryptCredential } from "@/lib/server/crypto";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 与 zoho-oauth-override.test.ts 同款 prisma 局部替换范式
const prisma = (await import("@/lib/prisma")).prisma as any;

/**
 * 环境隔离：本机/部署机可能设置 ZOHO_* 真实 env（如中国版 DC 端点），
 * 必须整体清空，否则端点推导与 fetch mock 路由会被真实环境污染。
 */
const ISOLATED_ENVS: Array<[string, string]> = [
  ["SECRETS_ENCRYPTION_KEY", "test-encryption-key-0123456789abcdef-32!"],
  ["ZOHO_OAUTH_CLIENT_ID", ""],
  ["ZOHO_OAUTH_CLIENT_SECRET", ""],
  ["ZOHO_OAUTH_ACCOUNTS_URL", ""],
  ["ZOHO_MAIL_API_BASE_URL", ""],
];

beforeAll(() => {
  for (const [k, v] of ISOLATED_ENVS) vi.stubEnv(k, v);
});

afterEach(() => {
  vi.unstubAllEnvs();
  for (const [k, v] of ISOLATED_ENVS) vi.stubEnv(k, v);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ── prisma 局部替换工具（与 zoho-oauth-override.test.ts 同范式） ──
function patchPrisma() {
  const originals = {
    findUnique: prisma.connectorSetup.findUnique,
    updateMany: prisma.connectorSetup.updateMany,
    receiptCreate: prisma.actionReceipt.create,
  };
  const updateMany = vi.fn(async () => ({ count: 1 }));
  const receiptCreate = vi.fn(async () => ({}));
  prisma.connectorSetup.updateMany = updateMany;
  prisma.actionReceipt.create = receiptCreate;
  return {
    updateMany,
    receiptCreate,
    restore() {
      prisma.connectorSetup.findUnique = originals.findUnique;
      prisma.connectorSetup.updateMany = originals.updateMany;
      prisma.actionReceipt.create = originals.receiptCreate;
    },
  };
}

/** 构造加密凭据 JSON（模拟 ConnectorSetup 落库形态） */
async function makeCreds(extra: Record<string, string> = {}) {
  return JSON.stringify({
    accessToken: await encryptCredential("expired-token"),
    refreshToken: await encryptCredential("rt-user-1"),
    ...extra,
  });
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

describe("deriveMailApiBase / resolveZohoMailApiBase — 端点推导", () => {
  it("[长期红线] accounts → mail 域名替换（国际版与中国版）", () => {
    expect(deriveMailApiBase("https://accounts.zoho.com")).toBe("https://mail.zoho.com");
    expect(deriveMailApiBase("https://accounts.zoho.com.cn")).toBe("https://mail.zoho.com.cn");
  });

  it("[长期红线] env ZOHO_MAIL_API_BASE_URL 显式覆盖优先（含尾斜杠清理）", () => {
    vi.stubEnv("ZOHO_MAIL_API_BASE_URL", "https://mail.zoho.eu/");
    expect(resolveZohoMailApiBase("https://accounts.zoho.com", "COM")).toBe("https://mail.zoho.eu");
  });

  it("[长期红线] 持久化 accountsUrl 次优先（防 env 漂移）", () => {
    vi.stubEnv("ZOHO_MAIL_API_BASE_URL", "");
    expect(resolveZohoMailApiBase("https://accounts.zoho.eu", null)).toBe("https://mail.zoho.eu");
  });

  it("[长期红线] ZOHO_DC 解密映射：COM=国际版 / 其他=中国版", () => {
    vi.stubEnv("ZOHO_MAIL_API_BASE_URL", "");
    vi.stubEnv("ZOHO_OAUTH_ACCOUNTS_URL", "");
    expect(resolveZohoMailApiBase(null, "COM")).toBe("https://mail.zoho.com");
    expect(resolveZohoMailApiBase(null, "CN")).toBe("https://mail.zoho.com.cn");
  });

  it("全部缺省 → mail.zoho.com", () => {
    vi.stubEnv("ZOHO_MAIL_API_BASE_URL", "");
    vi.stubEnv("ZOHO_OAUTH_ACCOUNTS_URL", "");
    expect(resolveZohoMailApiBase(null, null)).toBe("https://mail.zoho.com");
  });
});

describe("loadZohoMailAuth — 凭据装载", () => {
  it("[长期红线] 解密 access/refresh token 并推导端点", async () => {
    const patched = patchPrisma();
    try {
      prisma.connectorSetup.findUnique = async () => ({
        encryptedCredentials: await makeCreds(),
      });
      const auth = await loadZohoMailAuth("ws1", "conn1");
      expect(auth.accessToken).toBe("expired-token");
      expect(auth.refreshToken).toBe("rt-user-1");
      expect(auth.mailApiBase).toBe("https://mail.zoho.com");
    } finally {
      patched.restore();
    }
  });

  it("缺少 ConnectorSetup / accessToken 时报可读错误（引导重新授权）", async () => {
    const patched = patchPrisma();
    try {
      prisma.connectorSetup.findUnique = async () => null;
      await expect(loadZohoMailAuth("ws1", "conn1")).rejects.toThrow(/请先在连接器页完成/);

      prisma.connectorSetup.findUnique = async () => ({
        encryptedCredentials: JSON.stringify({ other: "x" }),
      });
      await expect(loadZohoMailAuth("ws1", "conn1")).rejects.toThrow(/access_token/);
    } finally {
      patched.restore();
    }
  });
});

describe("listZohoMailAccounts — 只读验连 + 401 自动刷新", () => {
  it("[长期红线] 401 → 刷新 → 合并写回（保留 Client 凭据键）→ 重试成功", async () => {
    const patched = patchPrisma();
    vi.stubEnv("ZOHO_OAUTH_CLIENT_ID", "");
    vi.stubEnv("ZOHO_OAUTH_CLIENT_SECRET", "");
    vi.stubEnv("ZOHO_MAIL_API_BASE_URL", "");
    vi.stubEnv("ZOHO_OAUTH_ACCOUNTS_URL", "");
    try {
      prisma.connectorSetup.findUnique = async () => ({
        encryptedCredentials: await makeCreds({
          ZOHO_MAIL_CLIENT_ID: await encryptCredential("1000.USERCLIENT"),
          ZOHO_MAIL_CLIENT_SECRET: await encryptCredential("user-secret"),
        }),
      });

      const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
        if (url.includes("/api/accounts") && !url.includes("/oauth")) {
          const auth = String(new Headers(init?.headers).get("Authorization"));
          if (auth.includes("expired-token")) return new Response("unauthorized", { status: 401 });
          return jsonResponse({ data: [{ account_id: "acc-1", primary: true, email: "me@corp.com" }] });
        }
        if (url === "https://accounts.zoho.com/oauth/v2/token") {
          return jsonResponse({ access_token: "at-new", token_type: "Bearer", expires_in: 3600 });
        }
        return new Response("not found", { status: 404 });
      });
      vi.stubGlobal("fetch", fetchMock);

      const { accounts } = await listZohoMailAccounts({
        workspaceId: "ws1",
        connectorId: "conn1",
        workflowRunId: "run-1",
      });

      expect(accounts).toEqual([
        { accountId: "acc-1", displayName: undefined, email: "me@corp.com", primary: true },
      ]);

      // 刷新请求使用用户级 Client 凭据（ConnectorSetup 解密）
      const tokenCall = fetchMock.mock.calls.find(
        ([u]) => String(u) === "https://accounts.zoho.com/oauth/v2/token",
      );
      expect(tokenCall).toBeTruthy();
      const tokenBody = String((tokenCall![1] as RequestInit).body);
      expect(tokenBody).toContain("grant_type=refresh_token");
      expect(tokenBody).toContain(`client_id=${encodeURIComponent("1000.USERCLIENT")}`);

      // 合并写回：保留 ZOHO_MAIL_CLIENT_ID 等键，新 token 加密落库，端点锚定持久化
      expect(patched.updateMany).toHaveBeenCalledTimes(1);
      const written = JSON.parse(
        patched.updateMany.mock.calls[0][0].data.encryptedCredentials as string,
      ) as Record<string, string>;
      expect(written.ZOHO_MAIL_CLIENT_ID).toBeTruthy();
      expect(await decryptCredential(written.accessToken)).toBe("at-new");
      expect(written.accountsUrl).toBe("https://accounts.zoho.com");
      // 2026-10-31（#029）：mailApiBase 不再持久化（由 accountsUrl 确定性推导）
      // 成功回执落库（storeReceipt 经 prisma create：入参包裹在 data 里）
      expect(patched.receiptCreate).toHaveBeenCalledTimes(1);
      const receiptArg = patched.receiptCreate.mock.calls[0][0].data;
      expect(receiptArg.outcome).toBe("success");
      expect(receiptArg.response).toEqual({ accountCount: 1 });
    } finally {
      patched.restore();
    }
  });

  it("[长期红线] 裸数组响应形态（Zoho 部分数据中心）正常解析", async () => {
    const patched = patchPrisma();
    try {
      prisma.connectorSetup.findUnique = async () => ({
        encryptedCredentials: await makeCreds({ accessToken: await encryptCredential("at-ok") }),
      });
      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          jsonResponse([{ account_id: "acc-9", primary: true, emailAddribute: "me@corp.com" }]),
        ),
      );
      const { accounts } = await listZohoMailAccounts({
        workspaceId: "ws1",
        connectorId: "conn1",
      });
      expect(accounts).toEqual([
        { accountId: "acc-9", displayName: undefined, email: "me@corp.com", primary: true },
      ]);
    } finally {
      patched.restore();
    }
  });

  it("[长期红线] {accounts:[...]} 响应形态 + emailAddribute 字段兜底", async () => {
    const patched = patchPrisma();
    try {
      prisma.connectorSetup.findUnique = async () => ({
        encryptedCredentials: await makeCreds({ accessToken: await encryptCredential("at-ok") }),
      });
      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          jsonResponse({
            accounts: [{ accountId: "acc-7", primary: false, emailAddribute: "me@corp.com" }],
          }),
        ),
      );
      const { accounts } = await listZohoMailAccounts({
        workspaceId: "ws1",
        connectorId: "conn1",
      });
      expect(accounts[0]!.accountId).toBe("acc-7");
      expect(accounts[0]!.email).toBe("me@corp.com");
    } finally {
      patched.restore();
    }
  });

  it("[长期红线] 200 携带业务错误对象 → 可读错误 + 失败回执（含响应摘要，不再 .map 崩溃）", async () => {
    const patched = patchPrisma();
    try {
      prisma.connectorSetup.findUnique = async () => ({
        encryptedCredentials: await makeCreds({ accessToken: await encryptCredential("at-ok") }),
      });
      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          jsonResponse({ code: "AUTHENTICATION_FAILURE", message: "Invalid token", data: { foo: 1 } }),
        ),
      );
      await expect(
        listZohoMailAccounts({ workspaceId: "ws1", connectorId: "conn1" }),
      ).rejects.toThrow(/AUTHENTICATION_FAILURE/);
      expect(patched.receiptCreate).toHaveBeenCalledTimes(1);
      const failReceipt = patched.receiptCreate.mock.calls[0][0].data;
      expect(failReceipt.outcome).toBe("failure");
      expect(failReceipt.errorCode).toBe("ZOHO_ACCOUNTS_UNRECOGNIZED");
    } finally {
      patched.restore();
    }
  });

  it("[长期红线] 刷新成功但重试仍 401 → 失败回执 + 可读错误（引导重新授权，不暴露内部细节）", async () => {
    const patched = patchPrisma();
    try {
      // 凭据含用户级 Client 凭据：refresh 才能成功，走到「重试仍 401」分支
      prisma.connectorSetup.findUnique = async () => ({
        encryptedCredentials: await makeCreds({
          ZOHO_MAIL_CLIENT_ID: await encryptCredential("1000.USERCLIENT"),
          ZOHO_MAIL_CLIENT_SECRET: await encryptCredential("user-secret"),
        }),
      });
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) =>
          url.includes("/oauth")
            ? jsonResponse({ access_token: "at-new", token_type: "Bearer", expires_in: 3600 })
            : new Response("unauthorized", { status: 401 }),
        ),
      );
      await expect(
        listZohoMailAccounts({ workspaceId: "ws1", connectorId: "conn1" }),
      ).rejects.toThrow(/重新完成授权/);
      // 刷新已发生并持久化；最终失败补失败回执（入参包裹在 data 里）
      expect(patched.updateMany).toHaveBeenCalledTimes(1);
      expect(patched.receiptCreate).toHaveBeenCalledTimes(1);
      const failReceipt = patched.receiptCreate.mock.calls[0][0].data;
      expect(failReceipt.outcome).toBe("failure");
      expect(failReceipt.errorCode).toBe("ZOHO_HTTP_401");
    } finally {
      patched.restore();
    }
  });

  it("[长期红线] 刷新本身失败（refresh_token 无效）→ 可读错误引导重新授权", async () => {
    const patched = patchPrisma();
    try {
      prisma.connectorSetup.findUnique = async () => ({
        encryptedCredentials: await makeCreds(),
      });
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) =>
          url.includes("/oauth")
            ? jsonResponse({ error: "invalid_refresh_token" }, 400)
            : new Response("unauthorized", { status: 401 }),
        ),
      );
      await expect(
        listZohoMailAccounts({ workspaceId: "ws1", connectorId: "conn1" }),
      ).rejects.toThrow(/重新完成授权/);
      // 刷新失败发生在 HTTP 结果处理之前：无回执落库
      expect(patched.receiptCreate).not.toHaveBeenCalled();
    } finally {
      patched.restore();
    }
  });
});

describe("sendZohoMail — 发信", () => {
  function stubHappyPath() {
    return vi.fn(async (url: string, _init?: RequestInit) => {
      if (url.endsWith("/api/accounts")) {
        return jsonResponse({
          data: [{ account_id: "acc-1", primary: true, email: "me@corp.com" }],
        });
      }
      if (url.includes("/api/accounts/acc-1/messages")) {
        return jsonResponse({ data: { messageId: "zm-001" } });
      }
      return new Response("not found", { status: 404 });
    });
  }

  it("[长期红线] 发信 payload 形态（fromAddress 取主账户 / mailFormat=html / messageId 解析）", async () => {
    const patched = patchPrisma();
    vi.stubEnv("ZOHO_MAIL_API_BASE_URL", "");
    vi.stubEnv("ZOHO_OAUTH_ACCOUNTS_URL", "");
    try {
      prisma.connectorSetup.findUnique = async () => ({
        encryptedCredentials: await makeCreds({ accessToken: await encryptCredential("at-ok") }),
      });
      const fetchMock = stubHappyPath();
      vi.stubGlobal("fetch", fetchMock);

      const result = await sendZohoMail({
        workspaceId: "ws1",
        connectorId: "conn1",
        to: [{ address: "buyer@example.com", name: "买家" }],
        cc: [{ address: "cc@example.com" }],
        subject: "报价单",
        bodyHtml: "<p>hello</p>",
        workflowRunId: "run-9",
      });

      expect(result.fromAddress).toBe("me@corp.com");
      expect(result.messageId).toBe("zm-001");
      expect(result.recipientCount).toBe(1);
      expect(result.receiptId).toMatch(/^rcpt-zoho-/);

      const sendCall = fetchMock.mock.calls.find(([u]) =>
        String(u).includes("/api/accounts/acc-1/messages"),
      )!;
      const body = JSON.parse(String((sendCall[1] as RequestInit).body)) as Record<string, unknown>;
      expect(body.fromAddress).toBe("me@corp.com");
      expect(body.to).toEqual([{ address: "buyer@example.com", name: "买家" }]);
      expect(body.cc).toEqual([{ address: "cc@example.com" }]);
      expect(body.subject).toBe("报价单");
      expect(body.content).toBe("<p>hello</p>");
      expect(body.mailFormat).toBe("html");

      // 隐私红线：回执 response 不含正文/主题/收件人地址（入参包裹在 data 里）
      const receiptArg = patched.receiptCreate.mock.calls.at(-1)![0].data;
      expect(receiptArg.outcome).toBe("success");
      const receiptStr = JSON.stringify(receiptArg.response);
      expect(receiptStr).not.toContain("hello");
      expect(receiptStr).not.toContain("报价单");
      expect(receiptStr).not.toContain("buyer@example.com");
    } finally {
      patched.restore();
    }
  });

  it("[长期红线] 参数缺失快速失败（不发请求、不落回执）", async () => {
    const patched = patchPrisma();
    vi.stubGlobal("fetch", vi.fn());
    try {
      await expect(
        sendZohoMail({
          workspaceId: "ws1",
          connectorId: "conn1",
          to: [],
          subject: "s",
          bodyHtml: "<p>x</p>",
        }),
      ).rejects.toThrow(/收件人/);
      await expect(
        sendZohoMail({
          workspaceId: "ws1",
          connectorId: "conn1",
          to: [{ address: "a@b.com" }],
          subject: "  ",
          bodyHtml: "<p>x</p>",
        }),
      ).rejects.toThrow(/subject/);
      expect(patched.receiptCreate).not.toHaveBeenCalled();
    } finally {
      patched.restore();
    }
  });

  it("[长期红线] HTTP 403 → 失败回执（ZOHO_HTTP_403）+ 可读错误", async () => {
    const patched = patchPrisma();
    vi.stubEnv("ZOHO_MAIL_API_BASE_URL", "");
    vi.stubEnv("ZOHO_OAUTH_ACCOUNTS_URL", "");
    try {
      prisma.connectorSetup.findUnique = async () => ({
        encryptedCredentials: await makeCreds({ accessToken: await encryptCredential("at-ok") }),
      });
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) =>
          url.endsWith("/api/accounts")
            ? jsonResponse({ data: [{ account_id: "acc-1", primary: true, email: "me@corp.com" }] })
            : new Response("forbidden", { status: 403 }),
        ),
      );
      await expect(
        sendZohoMail({
          workspaceId: "ws1",
          connectorId: "conn1",
          to: [{ address: "a@b.com" }],
          subject: "s",
          bodyHtml: "<p>x</p>",
        }),
      ).rejects.toThrow(/权限不足/);
      expect(patched.receiptCreate).toHaveBeenCalledTimes(2); // accounts 成功 + send 失败
      const failReceipt = patched.receiptCreate.mock.calls.at(-1)![0].data;
      expect(failReceipt.outcome).toBe("failure");
      expect(failReceipt.errorCode).toBe("ZOHO_HTTP_403");
    } finally {
      patched.restore();
    }
  });
});
