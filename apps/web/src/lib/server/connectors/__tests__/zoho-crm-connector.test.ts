/**
 * Zoho CRM REST 执行器单测（2026-10-31 UIRR #029）
 *
 * 锁定行为：CRM API 域名推导（accounts→www.zohoapis 同域）/ modules 多形态解析 /
 * 200 业务错误识别 / 401 刷新重试（共享层链路在 CRM 路径的回归）。
 * 环境隔离与 prisma 局部替换范式同 zoho-mail-connector.test.ts。
 */
import { describe, it, expect, vi, afterEach, beforeAll } from "vitest";

import {
  deriveCrmApiBase,
  resolveZohoCrmApiBase,
  listZohoCrmModules,
} from "../zoho-crm-connector";
import { encryptCredential, decryptCredential } from "@/lib/server/crypto";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 与 zoho-oauth-override.test.ts 同款 prisma 局部替换范式
const prisma = (await import("@/lib/prisma")).prisma as any;

const ISOLATED_ENVS: Array<[string, string]> = [
  ["SECRETS_ENCRYPTION_KEY", "test-encryption-key-0123456789abcdef-32!"],
  ["ZOHO_OAUTH_CLIENT_ID", ""],
  ["ZOHO_OAUTH_CLIENT_SECRET", ""],
  ["ZOHO_OAUTH_ACCOUNTS_URL", ""],
  ["ZOHO_CRM_API_BASE_URL", ""],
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

async function makeCreds(extra: Record<string, string> = {}) {
  return JSON.stringify({
    accessToken: await encryptCredential("at-crm"),
    refreshToken: await encryptCredential("rt-crm-1"),
    ...extra,
  });
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

describe("deriveCrmApiBase / resolveZohoCrmApiBase — 端点推导", () => {
  it("[长期红线] accounts → www.zohoapis 同域推导（国际版与中国版）", () => {
    expect(deriveCrmApiBase("https://accounts.zoho.com")).toBe("https://www.zohoapis.com");
    expect(deriveCrmApiBase("https://accounts.zoho.com.cn")).toBe("https://www.zohoapis.com.cn");
  });

  it("[长期红线] env ZOHO_CRM_API_BASE_URL 显式覆盖优先", () => {
    vi.stubEnv("ZOHO_CRM_API_BASE_URL", "https://www.zohoapis.eu/");
    expect(resolveZohoCrmApiBase("https://accounts.zoho.com", "COM")).toBe("https://www.zohoapis.eu");
  });

  it("[长期红线] 持久化 accountsUrl 次优先；ZOHO_DC 再次；缺省 www.zohoapis.com", () => {
    vi.stubEnv("ZOHO_CRM_API_BASE_URL", "");
    vi.stubEnv("ZOHO_OAUTH_ACCOUNTS_URL", "");
    expect(resolveZohoCrmApiBase("https://accounts.zoho.eu", null)).toBe("https://www.zohoapis.eu");
    expect(resolveZohoCrmApiBase(null, "COM")).toBe("https://www.zohoapis.com");
    expect(resolveZohoCrmApiBase(null, "CN")).toBe("https://www.zohoapis.com.cn");
    expect(resolveZohoCrmApiBase(null, null)).toBe("https://www.zohoapis.com");
  });
});

describe("listZohoCrmModules — 只读验连", () => {
  it("[长期红线] {modules:[...]} 形态解析（api_name/display_label）+ 成功回执", async () => {
    const patched = patchPrisma();
    try {
      prisma.connectorSetup.findUnique = async () => ({
        encryptedCredentials: await makeCreds(),
      });
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string) => {
          if (url === "https://www.zohoapis.com/crm/v3/settings/modules") {
            return jsonResponse({
              modules: [
                { api_name: "Accounts", display_label: "客户" },
                { api_name: "Deals", display_label: "交易" },
              ],
            });
          }
          return new Response("not found", { status: 404 });
        }),
      );
      const { modules } = await listZohoCrmModules({
        workspaceId: "ws1",
        connectorId: "conn1",
        workflowRunId: "run-1",
      });
      expect(modules).toEqual([
        { apiName: "Accounts", displayLabel: "客户" },
        { apiName: "Deals", displayLabel: "交易" },
      ]);
      expect(patched.receiptCreate).toHaveBeenCalledTimes(1);
      const receipt = patched.receiptCreate.mock.calls[0][0].data;
      expect(receipt.outcome).toBe("success");
      // #029 基线快照：成功回执携带模块 apiName 清单
      expect(receipt.response).toEqual({ moduleCount: 2, modules: ["Accounts", "Deals"] });
    } finally {
      patched.restore();
    }
  });

  it("[长期红线] 401 → 自动刷新 → 重试成功（共享凭据层在 CRM 路径回归）", async () => {
    const patched = patchPrisma();
    try {
      prisma.connectorSetup.findUnique = async () => ({
        encryptedCredentials: await makeCreds({
          accessToken: await encryptCredential("expired-token"),
          ZOHO_CRM_CLIENT_ID: await encryptCredential("1000.CRMCLIENT"),
          ZOHO_CRM_CLIENT_SECRET: await encryptCredential("crm-secret"),
        }),
      });
      vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string, init?: RequestInit) => {
          if (url.includes("/crm/v3/settings/modules")) {
            const auth = String(new Headers(init?.headers).get("Authorization"));
            if (auth.includes("expired-token")) return new Response("unauthorized", { status: 401 });
            return jsonResponse({ modules: [{ api_name: "Contacts" }] });
          }
          if (url === "https://accounts.zoho.com/oauth/v2/token") {
            return jsonResponse({ access_token: "at-new-crm", token_type: "Bearer" });
          }
          return new Response("not found", { status: 404 });
        }),
      );
      const { modules } = await listZohoCrmModules({
        workspaceId: "ws1",
        connectorId: "conn1",
      });
      expect(modules).toEqual([{ apiName: "Contacts", displayLabel: undefined }]);
      // 合并写回保留 CRM Client 凭据键
      const written = JSON.parse(
        patched.updateMany.mock.calls[0][0].data.encryptedCredentials as string,
      ) as Record<string, string>;
      expect(written.ZOHO_CRM_CLIENT_ID).toBeTruthy();
      expect(await decryptCredential(written.accessToken)).toBe("at-new-crm");
      expect(written.accountsUrl).toBe("https://accounts.zoho.com");
    } finally {
      patched.restore();
    }
  });

  it("[长期红线] 200 携带业务错误对象 → 可读错误 + 失败回执（含响应摘要）", async () => {
    const patched = patchPrisma();
    try {
      prisma.connectorSetup.findUnique = async () => ({
        encryptedCredentials: await makeCreds(),
      });
      vi.stubGlobal(
        "fetch",
        vi.fn(async () =>
          jsonResponse({ code: "OAUTH_SCOPE_MISMATCH", message: "scope missing" }),
        ),
      );
      await expect(
        listZohoCrmModules({ workspaceId: "ws1", connectorId: "conn1" }),
      ).rejects.toThrow(/OAUTH_SCOPE_MISMATCH/);
      expect(patched.receiptCreate).toHaveBeenCalledTimes(1);
      const failReceipt = patched.receiptCreate.mock.calls[0][0].data;
      expect(failReceipt.outcome).toBe("failure");
      expect(failReceipt.errorCode).toBe("ZOHO_CRM_MODULES_UNRECOGNIZED");
    } finally {
      patched.restore();
    }
  });
});
