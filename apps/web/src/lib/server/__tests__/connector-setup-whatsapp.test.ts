/**
 * WhatsApp 保存前预校验（2026-11-10）
 *
 * 红线：
 *   - 保存时必须真实调用 Graph API 校验用户刚粘贴的 Token，失败不落库；
 *   - 校验成功后自动发现的电话号码 ID / WABA ID 一并加密落库；
 *   - 服务端已有 WHATSAPP_ACCESS_TOKEN 时允许零输入连接，且不把 env Token 复制进 DB。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mocks = vi.hoisted(() => ({
  actorFromSession: vi.fn(async () => "tester"),
  writeAuditLog: vi.fn(async () => ({})),
  getConnectorConfig: vi.fn(),
  ensureWorkspacePolicySnapshot: vi.fn(async () => "policy-1"),
  upsert: vi.fn(async () => ({ status: "active" })),
  updateMany: vi.fn(async () => ({ count: 1 })),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    connectorSetup: { upsert: mocks.upsert },
    connector: { updateMany: mocks.updateMany },
  },
}));

vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: mocks.writeAuditLog,
  actorFromSession: mocks.actorFromSession,
}));

vi.mock("@/lib/server/approval", () => ({
  createApprovalCheckpoint: vi.fn(),
  HIGH_RISK_ACTION_APPROVAL_EXPIRY_MS: 24 * 60 * 60 * 1000,
}));

vi.mock("@/lib/server/connector-registry", () => ({
  getConnectorConfig: mocks.getConnectorConfig,
}));

vi.mock("@/lib/server/crypto", () => ({
  encryptCredential: vi.fn(async (value: string) => `enc:${value}`),
}));

vi.mock("@/lib/server/connectors/custom-api-connector", () => ({
  isCustomApiConnector: () => false,
}));

vi.mock("@/lib/server/policy-snapshot-service", () => {
  class PolicySnapshotMissingError extends Error {}
  return {
    ensureWorkspacePolicySnapshot: mocks.ensureWorkspacePolicySnapshot,
    PolicySnapshotMissingError,
  };
});

vi.mock("@/lib/server/connectors/whatsapp-connector", () => ({
  verifyWhatsAppCredentials: vi.fn(),
}));

import { setupConnector } from "../connector-setup-service";

const CONNECTOR_ID = "ws-1:conn-whatsapp";

function baseInput(credentials: Record<string, string>) {
  return {
    connectorId: CONNECTOR_ID,
    workspaceId: "ws-1",
    role: "MEMBER",
    body: {
      credentials,
      testBeforeSave: true,
      confirmRiskAcknowledged: true,
    },
  };
}

function storedCredentials(): Record<string, string> {
  const arg = mocks.upsert.mock.calls[0]?.[0] as
    | { create: { encryptedCredentials: string } }
    | undefined;
  return JSON.parse(arg?.create.encryptedCredentials ?? "{}") as Record<string, string>;
}

describe("setupConnector — WhatsApp 预校验", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getConnectorConfig.mockResolvedValue({
      id: CONNECTOR_ID,
      name: "WhatsApp Bulk Sender",
      description: "",
      category: "im",
      provider: "whatsapp-business-api",
      authType: "apikey",
      riskLevel: "medium",
      automationLevel: "L2",
      requiresApproval: false,
      healthCheckUrl: null,
      requiredEnvVars: ["WHATSAPP_ACCESS_TOKEN"],
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("[长期红线] 校验成功：Token 验证 + 电话/WABA 自动发现并落库", async () => {
    const verify = vi.fn(async () => ({
      phoneNumberId: "pn-9",
      wabaId: "waba-1",
      displayPhoneNumber: "+8613800000000",
      verifiedName: "外贸小店",
    }));

    const result = await setupConnector(baseInput({ WHATSAPP_ACCESS_TOKEN: "tok-1" }), {
      verifyWhatsAppCredentials: verify,
    });

    expect(verify).toHaveBeenCalledWith("tok-1", null);
    expect(result.message).toContain("+8613800000000");
    expect(storedCredentials()).toEqual({
      WHATSAPP_ACCESS_TOKEN: "enc:tok-1",
      WHATSAPP_PHONE_NUMBER_ID: "enc:pn-9",
      WHATSAPP_BUSINESS_ACCOUNT_ID: "enc:waba-1",
    });
  });

  it("[长期红线] 校验失败：不写库、不开连接器（错 Token 不再假成功）", async () => {
    const verify = vi.fn(async () => {
      throw new Error("WhatsApp Token 无效或已过期");
    });

    await expect(
      setupConnector(baseInput({ WHATSAPP_ACCESS_TOKEN: "bad" }), {
        verifyWhatsAppCredentials: verify,
      }),
    ).rejects.toMatchObject({
      status: 424,
      message: expect.stringContaining("WhatsApp 验证失败"),
    });
    expect(mocks.upsert).not.toHaveBeenCalled();
    expect(mocks.updateMany).not.toHaveBeenCalled();
  });

  it("[长期红线] 即使 testBeforeSave=false，WhatsApp 仍强制验证（无 healthCheck 兜底）", async () => {
    const verify = vi.fn(async () => ({
      phoneNumberId: "pn-9",
      wabaId: "waba-1",
      displayPhoneNumber: "+8613800000000",
    }));

    await setupConnector(
      {
        ...baseInput({ WHATSAPP_ACCESS_TOKEN: "tok-1" }),
        body: {
          credentials: { WHATSAPP_ACCESS_TOKEN: "tok-1" },
          testBeforeSave: false,
          confirmRiskAcknowledged: true,
        },
      },
      { verifyWhatsAppCredentials: verify },
    );

    expect(verify).toHaveBeenCalledTimes(1);
  });

  it("[长期红线] 服务端已有 env Token：零输入连接，且不把 env Token 复制进 DB", async () => {
    vi.stubEnv("WHATSAPP_ACCESS_TOKEN", "env-token");
    const verify = vi.fn(async () => ({
      phoneNumberId: "pn-9",
      wabaId: "waba-1",
      displayPhoneNumber: "+8613800000000",
    }));

    const result = await setupConnector(baseInput({}), {
      verifyWhatsAppCredentials: verify,
    });

    expect(verify).toHaveBeenCalledWith("env-token", null);
    expect(result.message).toContain("已验证");
    const stored = storedCredentials();
    expect(stored.WHATSAPP_ACCESS_TOKEN).toBeUndefined();
    expect(stored.WHATSAPP_PHONE_NUMBER_ID).toBe("enc:pn-9");
    expect(stored.WHATSAPP_BUSINESS_ACCOUNT_ID).toBe("enc:waba-1");
  });
});
