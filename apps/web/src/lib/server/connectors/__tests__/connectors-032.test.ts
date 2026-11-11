/**
 * UIRR #032 自定义 API 通用执行器单测（logistics/customs-data/customs-analytics/
 * price-engine/doc-ai/crm-gateway/email-gateway）
 *
 * 锁定行为：凭据装载（ConnectorSetup > env）、verify 三态判定（可达+鉴权/可达+拒绝/
 * 不可达）、call payload 透传与鉴权头、端点未配置诚实报错。
 */
import { describe, it, expect, vi, afterEach, beforeAll } from "vitest";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 与 zoho-oauth-override.test.ts 同款 prisma 局部替换范式
const prisma = (await import("@/lib/prisma")).prisma as any;

const ISOLATED_ENVS: Array<[string, string]> = [
  ["SECRETS_ENCRYPTION_KEY", "test-encryption-key-0123456789abcdef-32!"],
  ["FLEXPORT_BASE_URL", ""],
  ["FLEXPORT_API_KEY", ""],
  ["CUSTOMS_API_BASE_URL", ""],
  ["CUSTOMS_API_KEY", ""],
  ["PRICE_ENGINE_BASE_URL", ""],
  ["PRICE_ENGINE_API_KEY", ""],
  ["DOC_AI_BASE_URL", ""],
  ["DOC_AI_API_KEY", ""],
  ["CUSTOMS_ANALYTICS_BASE_URL", ""],
  ["CUSTOMS_ANALYTICS_API_KEY", ""],
  ["OPENCLAW_GATEWAY_BASE_URL", ""],
  ["CRM_WEBHOOK_SECRET", ""],
  ["EMAIL_API_KEY", ""],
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
    receiptCreate: prisma.actionReceipt.create,
  };
  const receiptCreate = vi.fn(async () => ({}));
  prisma.actionReceipt.create = receiptCreate;
  return { receiptCreate, restore() { prisma.connectorSetup.findUnique = originals.findUnique; prisma.actionReceipt.create = originals.receiptCreate; } };
}

async function makeCreds(extra: Record<string, string> = {}) {
  return JSON.stringify({
    accessToken: await (await import("@/lib/server/crypto")).encryptCredential("at"),
    ...extra,
  });
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

describe("custom-api-connector — verify 三态", () => {
  it("[长期红线] 凭据区优先于 env；bearer 头 + 可达判定 accepted", async () => {
    const patched = patchPrisma();
    try {
      prisma.connectorSetup.findUnique = async () => ({
        encryptedCredentials: await makeCreds({
          FLEXPORT_BASE_URL: await (await import("@/lib/server/crypto")).encryptCredential("https://api.flexport.example"),
          FLEXPORT_API_KEY: await (await import("@/lib/server/crypto")).encryptCredential("fx-key-1"),
        }),
      });
      const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
        expect(url).toBe("https://api.flexport.example/");
        expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer fx-key-1");
        return jsonResponse({ ok: true });
      });
      vi.stubGlobal("fetch", fetchMock);
      const { verifyCustomApi } = await import("../custom-api-connector");
      const r = await verifyCustomApi("logistics", { workspaceId: "ws1", connectorId: "conn1" });
      expect(r.reachable).toBe(true);
      expect(r.httpStatus).toBe(200);
      expect(r.authVerdict).toBe("accepted");
    } finally {
      patched.restore();
    }
  });

  it("[长期红线] 401 → 可达但鉴权 rejected（诚实区分，不误报连通成功）", async () => {
    const patched = patchPrisma();
    try {
      prisma.connectorSetup.findUnique = async () => ({ encryptedCredentials: await makeCreds() });
      vi.stubEnv("CUSTOMS_API_BASE_URL", "https://customs.example");
      vi.stubEnv("CUSTOMS_API_KEY", "ck-1");
      vi.stubGlobal("fetch", vi.fn(async () => new Response("denied", { status: 401 })));
      const { verifyCustomApi } = await import("../custom-api-connector");
      const r = await verifyCustomApi("customs-data", { workspaceId: "ws1", connectorId: "conn1" });
      expect(r.reachable).toBe(true);
      expect(r.httpStatus).toBe(401);
      expect(r.authVerdict).toBe("rejected");
    } finally {
      patched.restore();
    }
  });

  it("[长期红线] 端点未配置 → 可读错误（不伪造连通）", async () => {
    const patched = patchPrisma();
    try {
      prisma.connectorSetup.findUnique = async () => null;
      const { verifyCustomApi } = await import("../custom-api-connector");
      await expect(
        verifyCustomApi("price-engine", { workspaceId: "ws1", connectorId: "conn1" }),
      ).rejects.toThrow(/PRICE_ENGINE_BASE_URL/);
    } finally {
      patched.restore();
    }
  });

  it("[长期红线] 网关变体鉴权头（crm secret-header / email x-api-key）", async () => {
    const patched = patchPrisma();
    try {
      prisma.connectorSetup.findUnique = async () => ({ encryptedCredentials: await makeCreds() });
      vi.stubEnv("OPENCLAW_GATEWAY_BASE_URL", "https://gw.example");
      vi.stubEnv("CRM_WEBHOOK_SECRET", "sec-1");
      vi.stubEnv("EMAIL_API_KEY", "ek-1");
      const headersSeen: Array<string | null> = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_url: string, init?: RequestInit) => {
          headersSeen.push(new Headers(init?.headers).get("X-Webhook-Secret") ?? new Headers(init?.headers).get("X-API-Key"));
          return new Response("pong", { status: 200 });
        }),
      );
      const { verifyCustomApi } = await import("../custom-api-connector");
      await verifyCustomApi("crm-gateway", { workspaceId: "ws1", connectorId: "conn1" });
      await verifyCustomApi("email-gateway", { workspaceId: "ws1", connectorId: "conn1" });
      expect(headersSeen[0]).toBe("sec-1");
      expect(headersSeen[1]).toBe("ek-1");
    } finally {
      patched.restore();
    }
  });
});

describe("custom-api-connector — call", () => {
  it("[长期红线] payload JSON 透传 + 响应解析 + 失败回执（HTTP 500）", async () => {
    const patched = patchPrisma();
    try {
      prisma.connectorSetup.findUnique = async () => ({ encryptedCredentials: await makeCreds() });
      vi.stubEnv("DOC_AI_BASE_URL", "https://docai.example");
      vi.stubEnv("DOC_AI_API_KEY", "dk-1");
      const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
        if (url === "https://docai.example/v1/parse") {
          const body = JSON.parse(String(init?.body)) as { file: string };
          expect(body.file).toBe("contract.pdf");
          return jsonResponse({ pages: 3 });
        }
        return jsonResponse({ error: "boom" }, 500);
      });
      vi.stubGlobal("fetch", fetchMock);
      const { callCustomApi } = await import("../custom-api-connector");
      const r = await callCustomApi("doc-ai", {
        workspaceId: "ws1",
        connectorId: "conn1",
        path: "/v1/parse",
        payload: { file: "contract.pdf" },
      });
      expect(r.httpStatus).toBe(200);
      expect(r.response).toEqual({ pages: 3 });
      await expect(
        callCustomApi("doc-ai", { workspaceId: "ws1", connectorId: "conn1", path: "/v1/other" }),
      ).rejects.toThrow(/HTTP 500/);
      const failReceipt = patched.receiptCreate.mock.calls.at(-1)![0].data;
      expect(failReceipt.outcome).toBe("failure");
      expect(failReceipt.errorCode).toBe("CUSTOM_API_HTTP_500");
    } finally {
      patched.restore();
    }
  });

  it("call 缺 path → 快速失败", async () => {
    const patched = patchPrisma();
    try {
      prisma.connectorSetup.findUnique = async () => ({ encryptedCredentials: await makeCreds() });
      vi.stubEnv("DOC_AI_BASE_URL", "https://docai.example");
      vi.stubEnv("DOC_AI_API_KEY", "dk-1");
      const { callCustomApi } = await import("../custom-api-connector");
      await expect(
        callCustomApi("doc-ai", { workspaceId: "ws1", connectorId: "conn1", path: "no-slash" }),
      ).rejects.toThrow(/params\.path/);
    } finally {
      patched.restore();
    }
  });

  // ── 2026-10-31 安全自审回归（SSRF / 头注入防线）──

  it("[长期红线] SSRF：端点指向云元数据服务 → 硬阻断（即使 ADMIN 配置）", async () => {
    const patched = patchPrisma();
    try {
      prisma.connectorSetup.findUnique = async () => ({ encryptedCredentials: await makeCreds() });
      vi.stubEnv("PRICE_ENGINE_BASE_URL", "http://169.254.169.254/latest/meta-data");
      vi.stubEnv("PRICE_ENGINE_API_KEY", "pk-1");
      const { verifyCustomApi } = await import("../custom-api-connector");
      await expect(
        verifyCustomApi("price-engine", { workspaceId: "ws1", connectorId: "conn1" }),
      ).rejects.toThrow(/元数据服务/);
    } finally {
      patched.restore();
    }
  });

  it("[长期红线] 头注入：鉴权值含 CRLF → 拒绝加载", async () => {
    const patched = patchPrisma();
    try {
      prisma.connectorSetup.findUnique = async () => ({ encryptedCredentials: await makeCreds() });
      vi.stubEnv("CUSTOMS_API_BASE_URL", "https://customs.example");
      vi.stubEnv("CUSTOMS_API_KEY", "key\r\nX-Evil: 1");
      const { verifyCustomApi } = await import("../custom-api-connector");
      await expect(
        verifyCustomApi("customs-data", { workspaceId: "ws1", connectorId: "conn1" }),
      ).rejects.toThrow(/非法字符/);
    } finally {
      patched.restore();
    }
  });

  it("[长期红线] call path 空白/CRLF → 拒绝；// 前缀不切换主机（拼接语义断言）", async () => {
    const patched = patchPrisma();
    try {
      prisma.connectorSetup.findUnique = async () => ({ encryptedCredentials: await makeCreds() });
      vi.stubEnv("DOC_AI_BASE_URL", "https://docai.example");
      vi.stubEnv("DOC_AI_API_KEY", "dk-1");
      const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
        if (url === "https://docai.example//evil.example/x") {
          return jsonResponse({ ok: true });
        }
        return jsonResponse({ error: "boom" }, 500);
      });
      vi.stubGlobal("fetch", fetchMock);
      const { callCustomApi } = await import("../custom-api-connector");
      // path 含 CRLF/空白 → 拒绝（fetch 头与 URL 语义破坏防线）
      await expect(
        callCustomApi("doc-ai", { workspaceId: "ws1", connectorId: "conn1", path: "/x\r\nEvil: 1" }),
      ).rejects.toThrow(/非法字符/);
      await expect(
        callCustomApi("doc-ai", { workspaceId: "ws1", connectorId: "conn1", path: "/x y" }),
      ).rejects.toThrow(/非法字符/);
      // "//" 前缀经字符串拼接仍落在配置主机上（不切换 host）——语义断言
      const r = await callCustomApi("doc-ai", {
        workspaceId: "ws1",
        connectorId: "conn1",
        path: "//evil.example/x",
      });
      expect(r.httpStatus).toBe(200);
      expect(fetchMock.mock.calls.at(-1)![0]).toBe("https://docai.example//evil.example/x");
    } finally {
      patched.restore();
    }
  });

  it("[长期红线] isCustomApiConnector slug 识别（setup ADMIN 门禁依据）", async () => {
    const { isCustomApiConnector } = await import("../custom-api-connector");
    expect(isCustomApiConnector("ws-admin:conn-crm")).toBe(true);
    expect(isCustomApiConnector("ws-admin:conn-logistics-tracker")).toBe(true);
    expect(isCustomApiConnector("ws-admin:conn-whatsapp")).toBe(false);
    expect(isCustomApiConnector("conn-real-hubspot")).toBe(false);
  });
});
