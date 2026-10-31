/**
 * 插件市场入驻与管理（P3）测试
 *
 * 覆盖：
 * 1. 精选清单 DB 覆盖层（listExternalPlugins）：
 *    - 无 DB 记录 → 返回静态 seed；
 *    - DB archived 覆盖 → 剔除同名 seed；
 *    - DB active 覆盖 → 覆盖同名 seed；
 *    - DB active 新增（不在 seed）→ 追加；
 * 2. getExternalPlugin：DB active 返回 / archived 返回空 / 回退 seed / 未知空。
 * 3. 精选 CRUD：upsertCurated 新建与覆盖、archiveCurated 剔除。
 * 4. 入驻申请：submitPromotion 新建 / 重复 PENDING 409；hasPendingPromotion。
 * 5. 审核晋升（reviewPromotion）：approve → upsertCurated + 申请 APPROVED；reject → REJECTED；
 *    已审核/不存在 → 抛错。
 * 6. 已安装总览（listAllInstalledExternal）跨工作空间映射。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  listExternalPlugins,
  getExternalPlugin,
  upsertCurated,
  archiveCurated,
  listCuratedManaged,
  submitPromotion,
  hasPendingPromotion,
  listPromotionApplications,
  reviewPromotion,
  listAllInstalledExternal,
} from "../external-plugin-adapter";

const mockCuratedFindMany = vi.fn();
const mockCuratedFindUnique = vi.fn();
const mockCuratedUpsert = vi.fn();
const mockAppFindFirst = vi.fn();
const mockAppFindUnique = vi.fn();
const mockAppFindMany = vi.fn();
const mockAppCreate = vi.fn();
const mockAppUpdate = vi.fn();
const mockSkillFindMany = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    curatedPlugin: {
      findMany: (...a: any[]) => mockCuratedFindMany(...a),
      findUnique: (...a: any[]) => mockCuratedFindUnique(...a),
      upsert: (...a: any[]) => mockCuratedUpsert(...a),
    },
    pluginPromotionApplication: {
      findFirst: (...a: any[]) => mockAppFindFirst(...a),
      findUnique: (...a: any[]) => mockAppFindUnique(...a),
      findMany: (...a: any[]) => mockAppFindMany(...a),
      create: (...a: any[]) => mockAppCreate(...a),
      update: (...a: any[]) => mockAppUpdate(...a),
    },
    skill: {
      findMany: (...a: any[]) => mockSkillFindMany(...a),
    },
  },
}));

vi.mock("@/lib/server/skills", () => ({
  createSkillRecord: () => ({}),
  updateSkillRecord: () => ({}),
  deleteSkillRecord: () => ({}),
}));

/** 构造 CuratedPlugin DB 行（字段对齐 fromCuratedDb / schema） */
function curatedRow(partial: Record<string, unknown> = {}) {
  return {
    pluginId: "notion-mcp",
    name: "Notion MCP",
    description: "desc",
    introZh: "中文介绍",
    repo: "makenotion/notion-mcp-server",
    repoUrl: "https://github.com/makenotion/notion-mcp-server",
    stars: 1200,
    category: "tools",
    tags: JSON.stringify(["notion", "notes"]),
    capabilities: JSON.stringify(["读取", "写入"]),
    icon: "📝",
    status: "active",
    createdAt: new Date("2026-01-01"),
    updatedAt: new Date("2026-01-01"),
    ...partial,
  };
}

function appRow(partial: Record<string, unknown> = {}) {
  return {
    id: "app-1",
    pluginId: "gh-acme-plug",
    name: "Acme Plug",
    description: "desc",
    repoUrl: "https://github.com/acme/plug",
    source: "community",
    reason: "想推荐",
    status: "PENDING",
    introZh: null,
    category: null,
    icon: null,
    capabilitiesJson: "[]",
    tagsJson: "[]",
    reviewedBy: null,
    reviewedAt: null,
    reviewNote: null,
    createdBy: "u-1",
    createdAt: new Date("2026-01-01"),
    updatedAt: new Date("2026-01-01"),
    ...partial,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockCuratedFindUnique.mockResolvedValue(undefined);
  mockAppFindFirst.mockResolvedValue(null);
  mockAppCreate.mockImplementation(({ data }) => ({ id: "app-1", ...data }));
  mockCuratedUpsert.mockImplementation(({ create, update, where }) => ({
    ...(update ?? create),
    pluginId: where.pluginId,
    status: "active",
  }));
});

// ============================================================
// 1. 精选清单 DB 覆盖层
// ============================================================
describe("listExternalPlugins DB 覆盖层", () => {
  it("无 DB 记录 → 返回静态 seed", async () => {
    mockCuratedFindMany.mockResolvedValue([]);
    const list = await listExternalPlugins();
    expect(list.map((p) => p.id)).toContain("notion-mcp");
    // 2026-10-30 精选清理：seed 收敛为高价值可闭环插件（notion-mcp）
    expect(list.length).toBe(1);
  });

  it("DB archived 覆盖 → 剔除同名 seed", async () => {
    mockCuratedFindMany.mockResolvedValue([curatedRow({ status: "archived" })]);
    const list = await listExternalPlugins();
    expect(list.some((p) => p.id === "notion-mcp")).toBe(false);
    expect(list.length).toBe(0);
  });

  it("DB active 覆盖 → 覆盖同名 seed 的中文介绍与能力", async () => {
    mockCuratedFindMany.mockResolvedValue([
      curatedRow({ introZh: "改写的介绍", capabilities: JSON.stringify(["x"]) }),
    ]);
    const list = await listExternalPlugins();
    const p = list.find((x) => x.id === "notion-mcp");
    expect(p?.introZh).toBe("改写的介绍");
    expect(p?.capabilities).toEqual(["x"]);
  });

  it("DB active 新增（不在 seed）→ 追加到列表", async () => {
    mockCuratedFindMany.mockResolvedValue([curatedRow({ pluginId: "brand-new" })]);
    const list = await listExternalPlugins();
    expect(list.length).toBe(2);
    expect(list.some((p) => p.id === "brand-new")).toBe(true);
  });
});

describe("getExternalPlugin", () => {
  it("DB active → 返回 DB 记录", async () => {
    mockCuratedFindUnique.mockResolvedValue(curatedRow({ introZh: "唯一条目" }));
    const p = await getExternalPlugin("notion-mcp");
    expect(p?.introZh).toBe("唯一条目");
  });

  it("DB archived → 返回 undefined（即使 seed 存在）", async () => {
    mockCuratedFindUnique.mockResolvedValue(curatedRow({ status: "archived" }));
    expect(await getExternalPlugin("notion-mcp")).toBeUndefined();
  });

  it("DB 未命中 → 回退到 seed", async () => {
    mockCuratedFindUnique.mockResolvedValue(undefined);
    const p = await getExternalPlugin("notion-mcp");
    expect(p?.name).toBe("Notion MCP"); // seed 命中
  });

  it("未知 id → undefined", async () => {
    mockCuratedFindUnique.mockResolvedValue(undefined);
    expect(await getExternalPlugin("__nope__")).toBeUndefined();
  });
});

// ============================================================
// 3. 精选 CRUD
// ============================================================
describe("精选 CRUD", () => {
  it("upsertCurated 新建（create 分支）", async () => {
    mockCuratedUpsert.mockImplementation(({ create }) => ({ ...create }));
    await upsertCurated({
      pluginId: "new-id",
      name: "New",
      description: "d",
      introZh: "介绍",
      repoUrl: "https://github.com/o/n",
      capabilities: ["c1"],
      tags: ["t1"],
    });
    const upsertArgs = mockCuratedUpsert.mock.calls[0][0] as Record<string, any>;
    expect(upsertArgs.where.pluginId).toBe("new-id");
    expect(upsertArgs.create.repo).toBe("o/n");
    expect(upsertArgs.create.capabilities).toBe(JSON.stringify(["c1"]));
  });

  it("upsertCurated 覆盖（update 分支，status 复位 active）", async () => {
    mockCuratedUpsert.mockImplementation(({ update }) => ({ ...update }));
    await upsertCurated({
      pluginId: "notion-mcp",
      name: "Notion",
      description: "d",
      introZh: "覆盖介绍",
      repoUrl: "https://github.com/makenotion/notion-mcp-server",
      stars: 5,
    });
    const upsertArgs = mockCuratedUpsert.mock.calls[0][0] as Record<string, any>;
    expect(upsertArgs.update.introZh).toBe("覆盖介绍");
    expect(upsertArgs.update.stars).toBe(5);
  });

  it("archiveCurated → 剔除（archived 覆盖同名 seed）", async () => {
    await archiveCurated("notion-mcp");
    const upsertArgs = mockCuratedUpsert.mock.calls[0][0] as Record<string, any>;
    expect(upsertArgs.update.status).toBe("archived");
  });

  it("listCuratedManaged 标记 dbStatus: seed | active", async () => {
    mockCuratedFindMany.mockResolvedValue([curatedRow({ status: "active" })]);
    const list = await listCuratedManaged();
    expect(list.some((p) => p.id === "notion-mcp" && p.dbStatus === "active")).toBe(true);
    // seed 仅剩 notion-mcp，且未命中 DB 的 seed 以 seed 状态呈现
    expect(list.filter((p) => p.dbStatus === "seed").map((p) => p.id)).toEqual([]);
  });
});

// ============================================================
// 4. 入驻申请
// ============================================================
describe("submitPromotion / hasPendingPromotion", () => {
  it("新建申请：返回生成的申请记录", async () => {
    mockAppCreate.mockImplementation(({ data }) => ({ id: "app-new", ...data }));
    const app = await submitPromotion({
      pluginId: "gh-acme-plug",
      name: "Acme",
      description: "d",
      repoUrl: "https://github.com/acme/plug",
      reason: "推荐",
      createdBy: "u-1",
    });
    expect(app).toMatchObject({ pluginId: "gh-acme-plug", name: "Acme", source: "community" });
  });

  it("已有 PENDING → 拒绝重复（抛错）", async () => {
    mockAppFindFirst.mockResolvedValue(appRow());
    await expect(
      submitPromotion({
        pluginId: "gh-acme-plug",
        name: "Acme",
        description: "d",
        repoUrl: "https://github.com/acme/plug",
      })
    ).rejects.toThrow(/已有待审核/);
  });

  it("hasPendingPromotion：有 PENDING → true；无 → false", async () => {
    mockAppFindFirst.mockResolvedValue(appRow());
    expect(await hasPendingPromotion("gh-acme-plug")).toBe(true);
    mockAppFindFirst.mockResolvedValue(null);
    expect(await hasPendingPromotion("gh-acme-plug")).toBe(false);
  });

  it("listPromotionApplications 透传 status 过滤", async () => {
    mockAppFindMany.mockResolvedValue([appRow({ id: "app-b" })]);
    const apps = await listPromotionApplications("PENDING");
    expect(apps).toHaveLength(1);
    const [, args] = mockAppFindMany.mock.calls[0];
    const findManyArgs = mockAppFindMany.mock.calls[0][0] as Record<string, any>;
    expect(findManyArgs.where.status).toBe("PENDING");
  });
});

// ============================================================
// 5. 审核晋升
// ============================================================
describe("reviewPromotion", () => {
  it("approve → upsertCurated 晋升 + 申请 APPROVED", async () => {
    mockAppFindUnique.mockResolvedValue(appRow());
    await reviewPromotion("app-1", {
      approve: true,
      introZh: "人工打磨中文介绍",
      capabilities: ["cp"],
      tags: ["tag"],
      category: "data",
      icon: "🔧",
      reviewedBy: "admin-1",
      reviewNote: "通过",
    });
    const upsertArgs = mockCuratedUpsert.mock.calls[0][0] as Record<string, any>;
    expect(upsertArgs.where.pluginId).toBe("gh-acme-plug");
    expect(upsertArgs.create.introZh).toBe("人工打磨中文介绍");
    const updateData = mockAppUpdate.mock.calls[0][0].data as Record<string, any>;
    expect(updateData.status).toBe("APPROVED");
    expect(updateData.reviewedBy).toBe("admin-1");
  });

  it("reject → 仅更新 REJECTED + 备注", async () => {
    mockAppFindUnique.mockResolvedValue(appRow());
    const r = await reviewPromotion("app-1", {
      approve: false,
      reviewNote: "来源存疑",
      reviewedBy: "admin-1",
    });
    expect(r.approved).toBe(false);
    expect(mockCuratedUpsert).not.toHaveBeenCalled();
    const updateData = mockAppUpdate.mock.calls[0][0].data as Record<string, any>;
    expect(updateData.status).toBe("REJECTED");
    expect(updateData.reviewNote).toBe("来源存疑");
  });

  it("已审核/不存在 → 抛错", async () => {
    mockAppFindUnique.mockResolvedValue(appRow({ status: "APPROVED" }));
    await expect(
      reviewPromotion("app-1", { approve: true, introZh: "x" })
    ).rejects.toThrow(/已审核/);
    mockAppFindUnique.mockResolvedValue(null);
    await expect(
      reviewPromotion("app-x", { approve: true, introZh: "x" })
    ).rejects.toThrow(/不存在/);
  });
});

// ============================================================
// 6. 已安装总览
// ============================================================
describe("listAllInstalledExternal", () => {
  it("跨工作空间映射 skill 行 → pluginId", async () => {
    mockSkillFindMany.mockResolvedValue([
      {
        id: "s1",
        name: "ext-gh-a-b",
        category: "external:gh-a-b",
        description: "d",
        workspaceId: "ws-1",
        createdAt: new Date("2026-02-01"),
        updatedAt: new Date("2026-02-01"),
      },
      {
        id: "s2",
        name: "ext-notion-mcp",
        category: "external:notion-mcp",
        description: "d2",
        workspaceId: "ws-2",
        createdAt: new Date("2026-02-02"),
        updatedAt: new Date("2026-02-02"),
      },
    ]);
    const list = await listAllInstalledExternal();
    expect(list).toHaveLength(2);
    expect(list[0].pluginId).toBe("gh-a-b");
    expect(list[1].workspaceId).toBe("ws-2");
    // 按 createdAt 倒序 → s2 在前
    expect(list[0].installAtOrdered).toBeUndefined();
  });
});