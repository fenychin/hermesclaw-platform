/**
 * 行业包连接器元数据自愈单测（2026-11-10）
 *
 * 背景：Connector.config 是安装期快照，mapping.yaml 的 UX 元数据更新后
 * 已安装 workspace 的旧行永不刷新（生产 WhatsApp 仍要求 3 个字段的根因）。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  refreshPackConnectorMetadata,
  resetPackConnectorMetadataCacheForTests,
} from "../pack-connector-metadata";
import type { IndustryPackManifest } from "@orrix/agent-os/event-contracts";

function buildManifest(
  packId: string,
  connector: {
    id: string;
    description?: string;
    configTemplate?: Record<string, unknown>;
  },
): IndustryPackManifest {
  return {
    manifestVersion: "1.0",
    packId,
    packName: packId,
    packVersion: "1.1.0",
    description: "",
    author: "",
    license: "",
    tags: [],
    targetIndustry: "general",
    capabilities: [
      {
        id: connector.id,
        type: "connector",
        displayName: connector.id,
        description: connector.description ?? "",
        version: "1.0.0",
        inputSchema: {},
        outputSchema: {},
        tags: ["即时通讯"],
        changelog: "init",
        configTemplate: connector.configTemplate ?? {},
      },
    ],
    dependencies: [],
    minHarnessCoreVersion: "1.0.0",
    changelog: "",
  } as IndustryPackManifest;
}

describe("refreshPackConnectorMetadata", () => {
  beforeEach(() => {
    resetPackConnectorMetadataCacheForTests();
  });

  it("[长期红线] 把 mapping 的 envVars/authType 回写到旧 config，同时保留非元数据键", async () => {
    const updateConnector = vi.fn(async () => ({}));
    const result = await refreshPackConnectorMetadata("ws-1", {
      listPackIds: async () => ["foreign-trade"],
      findConnector: async () => ({
        id: "ws-1:conn-whatsapp",
        config: {
          requiredEnvVars: [
            "WHATSAPP_ACCESS_TOKEN",
            "WHATSAPP_PHONE_NUMBER_ID",
            "WHATSAPP_BUSINESS_ACCOUNT_ID",
          ],
          templateId: "conn-whatsapp",
          userNote: "keep-me",
        },
      }),
      updateConnector,
      writeAudit: async () => ({}),
      compileManifest: () =>
        buildManifest("foreign-trade", {
          id: "conn-whatsapp",
          description: "WhatsApp Bulk Sender",
          configTemplate: {
            authType: "apikey",
            requiredEnvVars: ["WHATSAPP_ACCESS_TOKEN"],
            envVars: [
              { key: "WHATSAPP_ACCESS_TOKEN", label: "长期 Token", required: true },
              { key: "WHATSAPP_PHONE_NUMBER_ID", label: "电话号码 ID", required: false },
            ],
            applyUrl: "https://business.facebook.com/latest/settings/system_users",
            healthCheckUrl: null,
          },
        }),
      now: () => 1_700_000_000_000,
    });

    expect(result.updated).toBe(1);
    expect(updateConnector).toHaveBeenCalledTimes(1);
    const [id, data] = updateConnector.mock.calls[0] as unknown as [
      string,
      { config: Record<string, unknown>; description?: string },
    ];
    expect(id).toBe("ws-1:conn-whatsapp");
    expect(data.config.authType).toBe("apikey");
    expect(data.config.requiredEnvVars).toEqual(["WHATSAPP_ACCESS_TOKEN"]);
    expect(Array.isArray(data.config.envVars)).toBe(true);
    // 非元数据键不被抹掉
    expect(data.config.templateId).toBe("conn-whatsapp");
    expect(data.config.userNote).toBe("keep-me");
    expect(data.description).toBe("WhatsApp Bulk Sender");
  });

  it("元数据未变化时不产生写入（避免每次页面加载都更新 DB）", async () => {
    const config = {
      authType: "apikey",
      requiredEnvVars: ["WHATSAPP_ACCESS_TOKEN"],
      envVars: [{ key: "WHATSAPP_ACCESS_TOKEN", required: true }],
      healthCheckUrl: null,
    };
    const updateConnector = vi.fn(async () => ({}));
    const result = await refreshPackConnectorMetadata("ws-1", {
      listPackIds: async () => ["foreign-trade"],
      findConnector: async () => ({ id: "ws-1:conn-whatsapp", config }),
      updateConnector,
      writeAudit: async () => ({}),
      compileManifest: () =>
        buildManifest("foreign-trade", {
          id: "conn-whatsapp",
          configTemplate: config,
        }),
      now: () => 1_700_000_000_000,
    });

    expect(result.updated).toBe(0);
    expect(updateConnector).not.toHaveBeenCalled();
  });

  it("包目录缺失 / manifest 编译失败时静默跳过（不阻断页面）", async () => {
    const updateConnector = vi.fn(async () => ({}));
    const log = vi.fn();
    const result = await refreshPackConnectorMetadata("ws-1", {
      listPackIds: async () => ["missing-pack"],
      findConnector: async () => ({ id: "x", config: {} }),
      updateConnector,
      writeAudit: async () => ({}),
      compileManifest: () => {
        throw new Error("ENOENT");
      },
      now: () => 1_700_000_000_000,
      log,
    });

    expect(result.updated).toBe(0);
    expect(updateConnector).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalled();
  });

  it("5 分钟节流：同一 workspace 的第二次读取不重复编译", async () => {
    const compileManifest = vi.fn(() =>
      buildManifest("foreign-trade", {
        id: "conn-whatsapp",
        configTemplate: { authType: "apikey" },
      }),
    );
    const deps = {
      listPackIds: async () => ["foreign-trade"],
      findConnector: async () => ({ id: "ws-1:conn-whatsapp", config: {} }),
      updateConnector: async () => ({}),
      writeAudit: async () => ({}),
      compileManifest,
      now: () => 1_700_000_000_000,
    };
    await refreshPackConnectorMetadata("ws-1", deps);
    const second = await refreshPackConnectorMetadata("ws-1", deps);

    expect(compileManifest).toHaveBeenCalledTimes(1);
    expect(second).toEqual({ packs: 0, updated: 0, skipped: 0 });
  });
});
