/**
 * listInstalledPacks packType 真值附加 —— 2026-10-28 行业包页误报回归的防回归测试
 *
 * 背景：行业包页曾按「可用目录中 packType=official-plugin 集合」反推安装记录归属；
 * 库包被 available 隐匿后官方插件安装记录漏进 GICS 页误触多包激活警告。
 * 修复：listInstalledPacks 逐包附加 getCachedManifest（原始 manifest）的 packType。
 * 本测试锁定：packType 必须来自源真相（原始 manifest），且编译失败时降级 unknown 不阻断。
 */
import { describe, expect, it, vi, beforeEach } from "vitest";

const findManyMock = vi.fn();
const countMock = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    industryPackInstallation: {
      findMany: (...args: unknown[]) => findManyMock(...args),
      count: (...args: unknown[]) => countMock(...args),
    },
  },
}));

vi.mock("@orrix/agent-os/sdk", () => ({
  compilePackManifest: (packId: string) => {
    if (packId === "broken-pack") throw new Error("manifest invalid");
    // 编译输出为裁剪形态：不含 packType（生产库快照实证）
    return { packVersion: "9.9.9", packName: packId };
  },
  getCachedManifest: (packId: string) => {
    if (packId === "broken-pack") throw new Error("raw manifest missing");
    const table: Record<string, { packType: string }> = {
      "foreign-trade": { packType: "industry-pack" },
      "industry-intelligence-v2": { packType: "official-plugin" },
      "ecommerce-performance": { packType: "official-plugin" },
    };
    const hit = table[packId];
    if (!hit) throw new Error("raw manifest missing");
    return hit;
  },
}));

import { listInstalledPacks } from "@/lib/server/industry-pack-loader";

function row(overrides: Record<string, unknown>) {
  return {
    id: "ins-1",
    installationId: "ins-1",
    workspaceId: "ws-1",
    packId: "foreign-trade",
    packName: "外贸行业包",
    packVersion: "1.2.0",
    status: "installed",
    installedCapabilities: "[]",
    resolvedDependencies: "[]",
    manifest: {},
    installedAt: null,
    installedBy: "system",
    uninstalledAt: null,
    uninstalledBy: null,
    runtimeDisposers: null,
    runtimeMountedAt: null,
    runtimeUnmountedAt: null,
    errorMessage: null,
    signedManifestHash: null,
    signature: null,
    signingKeyId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

describe("listInstalledPacks packType 真值附加（行业包页分类防回归）", () => {
  beforeEach(() => {
    findManyMock.mockReset();
    countMock.mockReset();
    countMock.mockResolvedValue(0);
  });

  it("官方插件安装记录附加 packType=official-plugin（库包隐匿后仍可正确归类）", async () => {
    findManyMock.mockResolvedValue([
      row({ id: "ins-lib", packId: "ecommerce-performance", packVersion: "1.0.0" }),
    ]);
    const { packs } = await listInstalledPacks("ws-1");
    expect(packs[0].packType).toBe("official-plugin");
  });

  it("GICS 行业包附加 packType=industry-pack", async () => {
    findManyMock.mockResolvedValue([
      row({ id: "ins-ft", packId: "foreign-trade", packVersion: "1.2.0" }),
    ]);
    const { packs } = await listInstalledPacks("ws-1");
    expect(packs[0].packType).toBe("industry-pack");
  });

  it("manifest 编译失败（broken-pack）降级 unknown，不阻断列表", async () => {
    findManyMock.mockResolvedValue([
      row({ id: "ins-broken", packId: "broken-pack", packVersion: "0.1.0" }),
    ]);
    const { packs } = await listInstalledPacks("ws-1");
    expect(packs[0].packType).toBe("unknown");
    expect(packs[0].latestVersion).toBe("0.1.0"); // 编译失败保持当前版本
  });

  it("正常包 latestVersion 取自编译结果，packType 取自原始 manifest（两源并行）", async () => {
    findManyMock.mockResolvedValue([
      row({ id: "ins-i2", packId: "industry-intelligence-v2", packVersion: "2.0.0" }),
    ]);
    const { packs } = await listInstalledPacks("ws-1");
    expect(packs[0].latestVersion).toBe("9.9.9");
    expect(packs[0].packType).toBe("official-plugin");
  });
});
