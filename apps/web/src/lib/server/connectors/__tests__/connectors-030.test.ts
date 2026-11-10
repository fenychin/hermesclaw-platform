/**
 * UIRR #030 三连接器执行器单测（HubSpot / WhatsApp / Alibaba RFQ）—— 2026-10-31
 *
 * 锁定行为：
 *   - HubSpot：contacts 解析 + 401 自动刷新（合并持久化）+ 缺凭据可读错误
 *   - WhatsApp：verify 号码自动发现（一键化核心）+ send payload 形态 + 缺 Token 错误
 *   - Alibaba RFQ：签名参数确定性（ASCII 排序拼接 + MD5 大写）+ 网关调用 + 业务错误识别
 */
import { describe, it, expect, vi, afterEach, beforeAll } from "vitest";
import crypto from "crypto";
import { encryptCredential, decryptCredential } from "@/lib/server/crypto";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 与 zoho-oauth-override.test.ts 同款 prisma 局部替换范式
const prisma = (await import("@/lib/prisma")).prisma as any;

const ISOLATED_ENVS: Array<[string, string]> = [
  ["SECRETS_ENCRYPTION_KEY", "test-encryption-key-0123456789abcdef-32!"],
  ["HUBSPOT_CLIENT_ID", ""],
  ["HUBSPOT_CLIENT_SECRET", ""],
  ["WHATSAPP_ACCESS_TOKEN", ""],
  ["WHATSAPP_PHONE_NUMBER_ID", ""],
  ["WHATSAPP_BASE_URL", ""],
  ["ALIBABA_APP_KEY", ""],
  ["ALIBABA_APP_SECRET", ""],
  ["ALIBABA_ACCESS_TOKEN", ""],
  ["ALIBABA_API_BASE_URL", ""],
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

function patchPrisma() {
  const originals = {
    findUnique: prisma.connectorSetup.findUnique,
    updateMany: prisma.connectorSetup.updateMany,
    update: prisma.connectorSetup.update,
    receiptCreate: prisma.actionReceipt.create,
  };
  const updateMany = vi.fn(async () => ({ count: 1 }));
  const update = vi.fn(async () => ({}));
  const receiptCreate = vi.fn(async () => ({}));
  prisma.connectorSetup.updateMany = updateMany;
  prisma.connectorSetup.update = update;
  prisma.actionReceipt.create = receiptCreate;
  return {
    updateMany,
    update,
    receiptCreate,
    restore() {
      prisma.connectorSetup.findUnique = originals.findUnique;
      prisma.connectorSetup.updateMany = originals.updateMany;
      prisma.connectorSetup.update = originals.update;
      prisma.actionReceipt.create = originals.receiptCreate;
    },
  };
}

async function makeCreds(extra: Record<string, string> = {}) {
  return JSON.stringify({
    accessToken: await encryptCredential("at-old"),
    ...extra,
  });
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

// ============================================================
// HubSpot
// ============================================================

describe("hubspot-connector", () => {
  it("[长期红线] contacts 解析（Bearer 头 + properties 摘要）+ 成功回执", async () => {
    const patched = patchPrisma();
    try {
      prisma.connectorSetup.findUnique = async () => ({
        encryptedCredentials: await makeCreds(),
      });
      const fetchMock = vi.fn(async (url: string) => {
        if (url.includes("/crm/v3/objects/contacts")) {
          return jsonResponse({
            total: 42,
            results: [
              { id: "101", properties: { email: "a@b.com", firstname: "三", lastname: "张" } },
              { id: "102", properties: { email: "c@d.com" } },
            ],
          });
        }
        return new Response("not found", { status: 404 });
      });
      vi.stubGlobal("fetch", fetchMock);

      const { listHubSpotContacts } = await import("../hubspot-connector");
      const { total, contacts } = await listHubSpotContacts({
        workspaceId: "ws1",
        connectorId: "conn1",
      });
      expect(total).toBe(42);
      expect(contacts[0]).toEqual({ id: "101", email: "a@b.com", name: "三 张" });
      expect(contacts[1]!.name).toBeUndefined();
      const call = fetchMock.mock.calls[0]!;
      expect(String(call[0])).toContain("https://api.hubapi.com/crm/v3/objects/contacts");
      const headers = new Headers((call[1] as RequestInit).headers);
      expect(headers.get("Authorization")).toBe("Bearer at-old");
      expect(patched.receiptCreate).toHaveBeenCalledTimes(1);
      expect(patched.receiptCreate.mock.calls[0][0].data.outcome).toBe("success");
    } finally {
      patched.restore();
    }
  });

  it("[长期红线] 401 → refresh → 合并持久化 → 重试成功", async () => {
    const patched = patchPrisma();
    try {
      prisma.connectorSetup.findUnique = async () => ({
        encryptedCredentials: await makeCreds({
          refreshToken: await encryptCredential("rt-hs"),
          HUBSPOT_CLIENT_ID: await encryptCredential("hs-client"),
          HUBSPOT_CLIENT_SECRET: await encryptCredential("hs-secret"),
        }),
      });
      const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
        if (url.includes("/crm/v3/objects/contacts")) {
          const auth = String(new Headers(init?.headers).get("Authorization"));
          if (auth.includes("at-old")) return new Response("expired", { status: 401 });
          return jsonResponse({ total: 0, results: [] });
        }
        if (url === "https://api.hubapi.com/oauth/v1/token") {
          const body = String(init?.body);
          expect(body).toContain("grant_type=refresh_token");
          expect(body).toContain(`client_id=${encodeURIComponent("hs-client")}`);
          return jsonResponse({ access_token: "at-new-hs", refresh_token: "rt-hs-2" });
        }
        return new Response("not found", { status: 404 });
      });
      vi.stubGlobal("fetch", fetchMock);

      const { listHubSpotContacts } = await import("../hubspot-connector");
      const { contacts } = await listHubSpotContacts({ workspaceId: "ws1", connectorId: "conn1" });
      expect(contacts).toEqual([]);
      const written = JSON.parse(
        patched.updateMany.mock.calls[0][0].data.encryptedCredentials as string,
      ) as Record<string, string>;
      expect(await decryptCredential(written.accessToken)).toBe("at-new-hs");
      expect(written.HUBSPOT_CLIENT_ID).toBeTruthy();
    } finally {
      patched.restore();
    }
  });

  it("缺少授权 → 可读错误引导一键授权", async () => {
    const patched = patchPrisma();
    try {
      prisma.connectorSetup.findUnique = async () => null;
      const { listHubSpotContacts } = await import("../hubspot-connector");
      await expect(
        listHubSpotContacts({ workspaceId: "ws1", connectorId: "conn1" }),
      ).rejects.toThrow(/跳转授权/);
    } finally {
      patched.restore();
    }
  });
});

// ============================================================
// WhatsApp
// ============================================================

describe("whatsapp-connector", () => {
  it("[长期红线] verify 号码自动发现（一键化核心：仅 Token 即连通）", async () => {
    const patched = patchPrisma();
    try {
      prisma.connectorSetup.findUnique = async () => ({
        encryptedCredentials: JSON.stringify({
          WHATSAPP_ACCESS_TOKEN: await encryptCredential("wa-token"),
        }),
      });
      const fetchMock = vi.fn(async (url: string) => {
        if (url.includes("/me/whatsapp_business_accounts")) {
          return jsonResponse({ data: [{ id: "waba-1", name: "My WABA" }] });
        }
        if (url.includes("/waba-1/phone_numbers")) {
          return jsonResponse({ data: [{ id: "pn-9", display_phone_number: "+8613800000000" }] });
        }
        if (url.includes("/pn-9?fields=")) {
          return jsonResponse({
            display_phone_number: "+8613800000000",
            verified_name: "外贸小店",
            quality_rating: "GREEN",
            account_mode: "LIVE",
          });
        }
        return new Response("not found", { status: 404 });
      });
      vi.stubGlobal("fetch", fetchMock);

      const { verifyWhatsAppConnection } = await import("../whatsapp-connector");
      const result = await verifyWhatsAppConnection({ workspaceId: "ws1", connectorId: "conn1" });
      expect(result.phoneNumberId).toBe("pn-9");
      expect(result.verifiedName).toBe("外贸小店");
      expect(result.qualityRating).toBe("GREEN");
      expect(result.discovered).toBe(true);
      expect(patched.receiptCreate.mock.calls[0][0].data.outcome).toBe("success");
    } finally {
      patched.restore();
    }
  });

  it("[长期红线] send payload 形态（messaging_product/to/text）+ 隐私口径回执", async () => {
    const patched = patchPrisma();
    try {
      prisma.connectorSetup.findUnique = async () => ({
        encryptedCredentials: JSON.stringify({
          WHATSAPP_ACCESS_TOKEN: await encryptCredential("wa-token"),
          WHATSAPP_PHONE_NUMBER_ID: await encryptCredential("pn-9"),
        }),
      });
      const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
        if (url.endsWith("/pn-9/messages")) {
          return jsonResponse({ messages: [{ id: "wamid.abc" }] });
        }
        return new Response("not found", { status: 404 });
      });
      vi.stubGlobal("fetch", fetchMock);

      const { sendWhatsAppMessage } = await import("../whatsapp-connector");
      const result = await sendWhatsAppMessage({
        workspaceId: "ws1",
        connectorId: "conn1",
        to: "+86 138-0000-0000",
        message: "您好，这是报价单",
      });
      expect(result.phoneNumberId).toBe("pn-9");
      expect(result.to).toBe("8613800000000");
      expect(result.messageId).toBe("wamid.abc");
      const body = JSON.parse(String((fetchMock.mock.calls[0]![1] as RequestInit).body)) as Record<string, unknown>;
      expect(body.messaging_product).toBe("whatsapp");
      expect(body.to).toBe("8613800000000");
      expect((body.text as Record<string, unknown>).body).toBe("您好，这是报价单");
      // 隐私口径：回执不含正文/收件人号码
      const receiptStr = JSON.stringify(patched.receiptCreate.mock.calls[0][0].data.response);
      expect(receiptStr).not.toContain("报价单");
      expect(receiptStr).not.toContain("8613800000000");
    } finally {
      patched.restore();
    }
  });

  it("缺 Token → 可读错误（一键化指引）", async () => {
    const patched = patchPrisma();
    try {
      prisma.connectorSetup.findUnique = async () => null;
      const { verifyWhatsAppConnection } = await import("../whatsapp-connector");
      await expect(
        verifyWhatsAppConnection({ workspaceId: "ws1", connectorId: "conn1" }),
      ).rejects.toThrow(/1 个字段|长期 Token/);
    } finally {
      patched.restore();
    }
  });
});

// ============================================================
// WhatsApp 保存前预校验（2026-11-10：假成功修复）
// ============================================================

describe("whatsapp-connector / verifyWhatsAppCredentials", () => {
  it("[长期红线] setup 预校验：一个 Token 自动发现电话号码 ID + WABA ID", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("/me/whatsapp_business_accounts")) {
        return jsonResponse({ data: [{ id: "waba-1", name: "My WABA" }] });
      }
      if (url.includes("/waba-1/phone_numbers")) {
        return jsonResponse({ data: [{ id: "pn-9" }] });
      }
      if (url.includes("/pn-9?fields=")) {
        return jsonResponse({
          display_phone_number: "+8613800000000",
          verified_name: "外贸小店",
          quality_rating: "GREEN",
        });
      }
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const { verifyWhatsAppCredentials } = await import("../whatsapp-connector");
    const account = await verifyWhatsAppCredentials("wa-token");
    expect(account.phoneNumberId).toBe("pn-9");
    expect(account.wabaId).toBe("waba-1");
    expect(account.displayPhoneNumber).toBe("+8613800000000");
    expect(account.verifiedName).toBe("外贸小店");
    expect(account.qualityRating).toBe("GREEN");
  });

  it("系统用户 Token 下 /me 不可用 + 显式号码 ID 仍可验通", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("/me/whatsapp_business_accounts")) {
        return jsonResponse({ error: { message: "Unsupported get request" } }, 400);
      }
      if (url.includes("/pn-9?fields=")) {
        return jsonResponse({ display_phone_number: "+8613800000000" });
      }
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const { verifyWhatsAppCredentials } = await import("../whatsapp-connector");
    const account = await verifyWhatsAppCredentials("wa-token", "pn-9");
    expect(account.phoneNumberId).toBe("pn-9");
    expect(account.wabaId).toBeNull();
  });

  it("401 → 可读错误（Token 无效/过期），并携带状态码", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        jsonResponse({ error: { code: 190, message: "Invalid OAuth access token" } }, 401),
      ),
    );
    const { verifyWhatsAppCredentials, WhatsAppApiError } = await import(
      "../whatsapp-connector"
    );
    await expect(verifyWhatsAppCredentials("bad-token")).rejects.toMatchObject({
      name: "WhatsAppApiError",
      status: 401,
    });
    await expect(verifyWhatsAppCredentials("bad-token")).rejects.toBeInstanceOf(
      WhatsAppApiError,
    );
  });
});

// ============================================================
// Alibaba RFQ
// ============================================================

describe("alibaba-rfq-connector", () => {
  it("[长期红线] buildSignedParams：ASCII 排序拼接 + MD5 大写（确定性锁定）", async () => {
    const { buildSignedParams } = await import("../alibaba-rfq-connector");
    const params = buildSignedParams(
      { appKey: "key1", appSecret: "sec1", accessToken: "tok1", api: "alibaba.test", apiParams: { b: "2", a: "1" } },
      1700000000000,
    );
    // 独立复算：排序后 a1 + access_tokentok1 + api... + sec1 的 MD5 大写
    const expected = crypto
      .createHash("md5")
      .update(
        [
          ["a", "1"],
          ["access_token", "tok1"],
          ["api", "alibaba.test"],
          ["app_key", "key1"],
          ["b", "2"],
          ["format", "json"],
          ["sign_method", "md5"],
          ["timestamp", "1700000000000"],
          ["v", "2.0"],
        ]
          .map(([k, v]) => `${k}${v}`)
          .join("") + "sec1",
        "utf-8",
      )
      .digest("hex")
      .toUpperCase();
    expect(params.sign).toBe(expected);
    expect(params.sign).toMatch(/^[0-9A-F]{32}$/);
  });

  it("[长期红线] 网关调用：form 提交含 api/sign/access_token，响应透传", async () => {
    const patched = patchPrisma();
    try {
      prisma.connectorSetup.findUnique = async () => ({
        encryptedCredentials: JSON.stringify({
          ALIBABA_APP_KEY: await encryptCredential("key1"),
          ALIBABA_APP_SECRET: await encryptCredential("sec1"),
          ALIBABA_ACCESS_TOKEN: await encryptCredential("tok1"),
        }),
      });
      const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
        expect(url).toBe("https://gw.api.alibaba.com/openapi");
        const body = new URLSearchParams(String(init?.body));
        expect(body.get("api")).toBe("alibaba.test.get");
        expect(body.get("sign")).toMatch(/^[0-9A-F]{32}$/);
        expect(body.get("access_token")).toBe("tok1");
        return jsonResponse({ ok: true, data: { items: [] } });
      });
      vi.stubGlobal("fetch", fetchMock);

      const { callAlibabaRfqApi } = await import("../alibaba-rfq-connector");
      const { api, response } = await callAlibabaRfqApi({
        workspaceId: "ws1",
        connectorId: "conn1",
        api: "alibaba.test.get",
      });
      expect(api).toBe("alibaba.test.get");
      expect(response).toEqual({ ok: true, data: { items: [] } });
      expect(patched.receiptCreate.mock.calls[0][0].data.outcome).toBe("success");
    } finally {
      patched.restore();
    }
  });

  it("readAlibabaBusinessError 识别业务错误；缺凭据报可读错误", async () => {
    const { readAlibabaBusinessError } = await import("../alibaba-rfq-connector");
    expect(readAlibabaBusinessError({ error_code: "ISP_APP_SECRET_INVALID", error_message: "签名错误" })).toBe(
      "Alibaba 业务错误 ISP_APP_SECRET_INVALID: 签名错误",
    );
    expect(readAlibabaBusinessError({ ok: true })).toBeNull();

    const patched = patchPrisma();
    try {
      prisma.connectorSetup.findUnique = async () => null;
      const { callAlibabaRfqApi } = await import("../alibaba-rfq-connector");
      await expect(
        callAlibabaRfqApi({ workspaceId: "ws1", connectorId: "conn1", api: "x" }),
      ).rejects.toThrow(/App Key \/ App Secret \/ AccessToken/);
    } finally {
      patched.restore();
    }
  });
});
