/**
 * 能力目录连接器就绪门禁（2026-11-08）
 *
 * 红线：自定义 API 族连接器（logistics/customs/price-engine 等）在行业包里
 * status=connected 仅代表「已安装」，不代表端点/鉴权已配置。未配置时能力目录
 * 必须清空 actions 并给出 unavailableReason，禁止让模型调用后 1s 失败；
 * 同时提示文案不得泄露环境变量名（AGENTS §6.7）。
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { buildChatCapabilityCatalog } from "../chat-capability-service";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 与既有 prisma 局部替换范式一致
const prisma = (await import("@/lib/prisma")).prisma as any;

const saved = {
  skillFindMany: prisma.skill.findMany,
  connectorFindMany: prisma.connector.findMany,
  setupFindMany: prisma.connectorSetup.findMany,
  baseEnv: process.env.FLEXPORT_BASE_URL,
  keyEnv: process.env.FLEXPORT_API_KEY,
};

const CONNECTOR = {
  id: "ws-user-test:conn-logistics-tracker",
  name: "外贸物流运费跟踪器",
  description: "查询海运/空运物流轨迹与运费",
  category: "API",
  source: "custom",
  requiredAutomationLevel: null,
  config: {},
};

beforeAll(() => {
  prisma.skill.findMany = async () => [];
  prisma.connector.findMany = async () => [CONNECTOR];
  prisma.connectorSetup.findMany = async () => [];
});

afterAll(() => {
  prisma.skill.findMany = saved.skillFindMany;
  prisma.connector.findMany = saved.connectorFindMany;
  prisma.connectorSetup.findMany = saved.setupFindMany;
  if (saved.baseEnv === undefined) delete process.env.FLEXPORT_BASE_URL;
  else process.env.FLEXPORT_BASE_URL = saved.baseEnv;
  if (saved.keyEnv === undefined) delete process.env.FLEXPORT_API_KEY;
  else process.env.FLEXPORT_API_KEY = saved.keyEnv;
});

describe("buildChatCapabilityCatalog — 自定义 API 未配置门禁", () => {
  it("端点/鉴权未配置：actions 清空 + unavailableReason，且不泄露 env 名", async () => {
    delete process.env.FLEXPORT_BASE_URL;
    delete process.env.FLEXPORT_API_KEY;

    const catalog = await buildChatCapabilityCatalog({
      workspaceId: "ws-user-test",
      role: "OWNER",
    });

    const connector = catalog.connectors.find((c) => c.id === CONNECTOR.id);
    expect(connector).toBeTruthy();
    expect(connector?.actions).toEqual([]);
    expect(connector?.unavailableReason).toContain("服务端点或鉴权未配置");
    expect(JSON.stringify(connector)).not.toContain("FLEXPORT");
  });

  it("端点 + 鉴权均配置：保留 logistics.verify / logistics.call", async () => {
    process.env.FLEXPORT_BASE_URL = "https://api.example.com";
    process.env.FLEXPORT_API_KEY = "test-key";

    const catalog = await buildChatCapabilityCatalog({
      workspaceId: "ws-user-test",
      role: "OWNER",
    });

    const connector = catalog.connectors.find((c) => c.id === CONNECTOR.id);
    expect(connector?.unavailableReason).toBeUndefined();
    expect(connector?.actions?.map((a) => a.name)).toEqual([
      "logistics.verify",
      "logistics.call",
    ]);
  });

  it("ConnectorSetup 加密凭据存在时视为已配置（不再依赖 env）", async () => {
    delete process.env.FLEXPORT_BASE_URL;
    delete process.env.FLEXPORT_API_KEY;
    prisma.connectorSetup.findMany = async () => [
      { connectorId: CONNECTOR.id, encryptedCredentials: "encrypted-blob" },
    ];

    try {
      const catalog = await buildChatCapabilityCatalog({
        workspaceId: "ws-user-test",
        role: "OWNER",
      });
      const connector = catalog.connectors.find((c) => c.id === CONNECTOR.id);
      expect(connector?.unavailableReason).toBeUndefined();
      expect(connector?.actions?.map((a) => a.name)).toContain("logistics.verify");
    } finally {
      prisma.connectorSetup.findMany = async () => [];
    }
  });
});
