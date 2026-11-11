/**
 * clawhub 单技能按需安装 / 卸载语义回归测试
 *
 * 覆盖：
 * 1. installClawhubSkill：created / updated 幂等 / inactive 复活（reviveInactive）/
 *    CUSTOM 冲突 / 上游不存在 / bundled|disabled 拦截 / 清单读取失败 / 非法名；
 * 2. uninstallClawhubSkill：uninstalled / not_installed / 非 clawhub 类别 / 被绑定失败。
 * 3. handleClawhubList：市场清单「已安装」状态必须只认 active 记录
 *    （2026-10-30 回归红线：inactive 被误报已安装 → 对话不可用 + 状态死锁）。
 *
 * 2026-10-30：全量同步通道 syncClawhubSkillsToWorkspace 已随「从 Runtime 同步」
 * 入口退役（相关 describe 同步移除）；技能资产改为插件市场单技能按需安装。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type {
  GatewayClient,
  ClawhubSkillMeta,
} from "@/lib/server/adapters/openclaw/gateway-client";
import {
  installClawhubSkill,
  installClawhubSkillFromRepo,
  uninstallClawhubSkill,
} from "../clawhub-sync";
import { handleClawhubList, getClawhubSkillDetail } from "../clawhub-market";

const mockSkillFindUnique = vi.fn();
const mockSkillFindMany = vi.fn();
const mockSkillFindFirst = vi.fn();
const mockCreateSkillRecord = vi.fn();
const mockUpdateSkillRecord = vi.fn();
const mockDeleteSkillRecord = vi.fn();
const mockReadFile = vi.fn();
const mockCreateGatewayClient = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    skill: {
      findUnique: (...a: unknown[]) => mockSkillFindUnique(...a),
      findMany: (...a: unknown[]) => mockSkillFindMany(...a),
      findFirst: (...a: unknown[]) => mockSkillFindFirst(...a),
    },
  },
}));

vi.mock("@/lib/server/skills", () => ({
  createSkillRecord: (...a: unknown[]) => mockCreateSkillRecord(...a),
  updateSkillRecord: (...a: unknown[]) => mockUpdateSkillRecord(...a),
  deleteSkillRecord: (...a: unknown[]) => mockDeleteSkillRecord(...a),
}));

vi.mock("node:fs/promises", () => ({
  readFile: (...a: unknown[]) => mockReadFile(...a),
}));

vi.mock("@/lib/server/adapters/openclaw/gateway-client", () => ({
  createGatewayClient: (...a: unknown[]) => mockCreateGatewayClient(...a),
}));

vi.mock("@/lib/server/audit", () => ({
  createAuditEntry: vi.fn(),
  updateAuditEntry: vi.fn(),
  actorFromSession: vi.fn(),
  writeAuditLog: vi.fn(),
}));

vi.mock("@/lib/server/guardrail", () => ({
  checkAutomationGate: vi.fn().mockResolvedValue({ ok: true }),
}));

function meta(partial: Partial<ClawhubSkillMeta> = {}): ClawhubSkillMeta {
  return {
    name: "weather",
    description: "查询天气",
    eligible: true,
    disabled: false,
    source: "agents-skills",
    ...partial,
  };
}

function gateway(
  opts: {
    skills?: ClawhubSkillMeta[]
    listError?: Error
    installOutput?: string
    installError?: Error
    skillFilePath?: string
  } = {}
): GatewayClient {
  return {
    listSkills: vi.fn().mockImplementation(async () => {
      if (opts.listError) throw opts.listError;
      return { skills: opts.skills ?? [meta()] };
    }),
    showSkill: vi
      .fn()
      .mockResolvedValue({ name: "weather", filePath: opts.skillFilePath ?? "/skills/weather/SKILL.md" }),
    installSkillFromClawhub: vi.fn().mockImplementation(async () => {
      if (opts.installError) throw opts.installError;
      return opts.installOutput ?? "Installed skill to /tmp/skills/weather";
    }),
  } as unknown as GatewayClient;
}

/** clawhub 类别记录（DB 形态，对齐 findUnique 的 select 字段） */
function clawhubRow(partial: Record<string, unknown> = {}) {
  return {
    id: "skill-9",
    category: "clawhub:agents-skills",
    source: "EXTERNAL",
    status: "active",
    ...partial,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockReadFile.mockResolvedValue("# weather skill");
});

describe("installClawhubSkill", () => {
  it("created：新记录物化成功并回填 skillId", async () => {
    mockSkillFindUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "skill-1" });

    const result = await installClawhubSkill("ws-1", "weather", gateway());

    expect(result.outcome).toBe("created");
    expect(result.skillId).toBe("skill-1");
    expect(mockCreateSkillRecord).toHaveBeenCalledTimes(1);
    expect(mockCreateSkillRecord.mock.calls[0][0]).toMatchObject({
      workspaceId: "ws-1",
      name: "weather",
      category: "clawhub:agents-skills",
      source: "EXTERNAL",
      skillMdContent: "# weather skill",
      isValid: true,
    });
  });

  it("平台适配补丁：multi-search-engine 落库正文注入 web_fetch → navigate/extract_text 映射", async () => {
    mockSkillFindUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "skill-ms" });
    mockReadFile.mockResolvedValue(
      '---\nname: multi-search-engine\ndescription: 多引擎检索\n---\n\n# Multi Search\n\nweb_fetch({ url: "https://example.com" })'
    );

    const result = await installClawhubSkill(
      "ws-1",
      "multi-search-engine",
      gateway({ skills: [meta({ name: "multi-search-engine" })] })
    );

    expect(result.outcome).toBe("created");
    const payload = mockCreateSkillRecord.mock.calls[0][0] as { skillMdContent: string };
    // frontmatter 保持在最顶部，补丁块紧随其后
    expect(payload.skillMdContent.startsWith("---\nname: multi-search-engine")).toBe(true);
    expect(payload.skillMdContent).toContain("## 平台适配说明");
    expect(payload.skillMdContent).toContain("navigate");
    expect(payload.skillMdContent).toContain("extract_text");
  });


  it("updated：已存在 active clawhub 记录幂等刷新", async () => {
    mockSkillFindUnique
      .mockResolvedValueOnce(clawhubRow())
      .mockResolvedValueOnce({ id: "skill-9" });

    const result = await installClawhubSkill("ws-1", "weather", gateway());

    expect(result.outcome).toBe("updated");
    expect(result.skillId).toBe("skill-9");
    expect(mockCreateSkillRecord).not.toHaveBeenCalled();
    expect(mockUpdateSkillRecord).toHaveBeenCalledWith(
      "skill-9",
      expect.objectContaining({ id: "skill-9", status: "active" })
    );
  });

  it("inactive 复活：显式安装视为重新安装意图，记录被激活", async () => {
    mockSkillFindUnique
      .mockResolvedValueOnce(clawhubRow({ status: "inactive" }))
      .mockResolvedValueOnce({ id: "skill-9" });

    const result = await installClawhubSkill("ws-1", "weather", gateway());

    expect(result.outcome).toBe("updated");
    expect(mockUpdateSkillRecord).toHaveBeenCalledWith(
      "skill-9",
      expect.objectContaining({ status: "active" })
    );
  });

  it("conflict：CUSTOM 同名记录不覆盖", async () => {
    mockSkillFindUnique.mockResolvedValueOnce(
      clawhubRow({ id: "skill-7", category: "custom", source: "CUSTOM" })
    );

    const result = await installClawhubSkill("ws-1", "weather", gateway());

    expect(result.outcome).toBe("conflict");
    expect(mockCreateSkillRecord).not.toHaveBeenCalled();
    expect(mockUpdateSkillRecord).not.toHaveBeenCalled();
  });

  it("not_found：上游清单不存在该技能", async () => {
    const result = await installClawhubSkill("ws-1", "weather", gateway({ skills: [] }));

    expect(result.outcome).toBe("not_found");
    expect(mockCreateSkillRecord).not.toHaveBeenCalled();
  });

  it("blocked：bundled / disabled 技能不能单独安装", async () => {
    const bundled = await installClawhubSkill(
      "ws-1",
      "weather",
      gateway({ skills: [meta({ bundled: true })] })
    );
    expect(bundled.outcome).toBe("blocked");

    const disabled = await installClawhubSkill(
      "ws-1",
      "weather",
      gateway({ skills: [meta({ disabled: true })] })
    );
    expect(disabled.outcome).toBe("blocked");
    expect(mockCreateSkillRecord).not.toHaveBeenCalled();
    expect(mockUpdateSkillRecord).not.toHaveBeenCalled();
  });

  it("failed：清单读取失败透传错误", async () => {
    const result = await installClawhubSkill(
      "ws-1",
      "weather",
      gateway({ listError: new Error("boom") })
    );

    expect(result.outcome).toBe("failed");
    expect(result.error).toContain("读取运行时技能清单失败");
    expect(result.error).toContain("boom");
  });

  it("failed：非法技能名直接拒绝（不触达运行时）", async () => {
    const listSkills = vi.fn().mockResolvedValue({ skills: [meta()] });
    const gw = { listSkills, showSkill: vi.fn() } as unknown as GatewayClient;

    const result = await installClawhubSkill("ws-1", "-bad name", gw);

    expect(result.outcome).toBe("failed");
    expect(result.error).toContain("技能名不合法");
    expect(listSkills).not.toHaveBeenCalled();
  });
});

describe("uninstallClawhubSkill", () => {
  it("uninstalled：clawhub 记录经 deleteSkillRecord 软删", async () => {
    mockSkillFindUnique.mockResolvedValue(clawhubRow());

    const result = await uninstallClawhubSkill("ws-1", "weather");

    expect(result.outcome).toBe("uninstalled");
    expect(mockDeleteSkillRecord).toHaveBeenCalledTimes(1);
    expect(mockDeleteSkillRecord).toHaveBeenCalledWith("skill-9");
  });

  it("not_installed：无记录或已 inactive 均幂等返回", async () => {
    mockSkillFindUnique.mockResolvedValueOnce(null);
    expect((await uninstallClawhubSkill("ws-1", "weather")).outcome).toBe(
      "not_installed"
    );

    mockSkillFindUnique.mockResolvedValueOnce(clawhubRow({ status: "inactive" }));
    expect((await uninstallClawhubSkill("ws-1", "weather")).outcome).toBe(
      "not_installed"
    );

    expect(mockDeleteSkillRecord).not.toHaveBeenCalled();
  });

  it("conflict：非 clawhub 类别记录拒绝卸载（防误删 CUSTOM/BUILTIN）", async () => {
    mockSkillFindUnique.mockResolvedValue(
      clawhubRow({ id: "skill-7", category: "custom", source: "CUSTOM" })
    );

    const result = await uninstallClawhubSkill("ws-1", "weather");

    expect(result.outcome).toBe("conflict");
    expect(mockDeleteSkillRecord).not.toHaveBeenCalled();
  });

  it("failed：被智能体绑定时软删守卫报错透传", async () => {
    mockSkillFindUnique.mockResolvedValue(clawhubRow());
    mockDeleteSkillRecord.mockRejectedValue(
      new Error("技能正在被 2 个智能体使用，请先解除绑定")
    );

    const result = await uninstallClawhubSkill("ws-1", "weather");

    expect(result.outcome).toBe("failed");
    expect(result.error).toContain("正在被");
  });
});

// ============================================================
// installClawhubSkillFromRepo（ClawHub 仓库直装通道）
// 关键契约：CLI 落盘的 SKILL.md frontmatter name 可能 ≠ 仓库 slug
// （runtime 清单按 frontmatter name 收录），DB 物化名必须统一用 slug，
// 且 CLI 失败也返回 exit 0 —— 成功与否以「读得到落盘 SKILL.md」为准。
// ============================================================
describe("installClawhubSkillFromRepo", () => {
  const REPO_SKILL_MD = `---
name: ppt-generator
description: 将讲稿一键生成演示稿
---

# PPT Generator
`;

  it("frontmatter name ≠ slug：按落盘路径直读全文，DB 物化名统一为 slug", async () => {
    mockSkillFindUnique
      .mockResolvedValueOnce(null) // upsert：无既有记录
      .mockResolvedValueOnce({ id: "skill-ppt" });
    mockReadFile.mockResolvedValue(REPO_SKILL_MD);
    const gw = gateway({
      installOutput: "Installed skill to /tmp/ws/skills/ppt",
      skills: [meta({ name: "ppt-generator", description: "演示稿生成" })],
    });

    const result = await installClawhubSkillFromRepo("ws-1", "ppt", "@zhj17860/ppt", gw);

    expect(result.outcome).toBe("created");
    expect(result.skillId).toBe("skill-ppt");
    // DB 名 = 仓库 slug（与 ref/搜索/卸载链路一致），而非 runtime 清单名
    expect(mockCreateSkillRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        name: "ppt",
        skillMdContent: REPO_SKILL_MD,
      })
    );
  });

  it("already exists：输出含既有落盘路径时直接物化（不报错）", async () => {
    mockSkillFindUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "skill-ppt2" });
    mockReadFile.mockResolvedValue(REPO_SKILL_MD);
    const gw = gateway({
      installOutput: "Skill already exists at /tmp/ws2/skills/ppt. Re-run with force/update.",
      skills: [],
    });

    const result = await installClawhubSkillFromRepo("ws-1", "ppt", "@zhj17860/ppt", gw);

    expect(result.outcome).toBe("created");
    expect(mockCreateSkillRecord).toHaveBeenCalledWith(
      expect.objectContaining({ name: "ppt" })
    );
  });

  it("CLI 失败（exit 0 + 404 输出）且磁盘无落盘 → failed 并携带 CLI 输出", async () => {
    mockSkillFindUnique.mockResolvedValue(null);
    mockReadFile.mockRejectedValue(new Error("ENOENT"));
    const gw = gateway({
      installOutput: "ClawHub /api/v1/skills/ppt/install failed (404): Skill not found",
      skills: [],
    });

    const result = await installClawhubSkillFromRepo("ws-1", "ppt", "@zhj17860/ppt", gw);

    expect(result.outcome).toBe("failed");
    expect(result.error).toContain("404");
    expect(mockCreateSkillRecord).not.toHaveBeenCalled();
  });

  it("非法 ref（非 @owner/slug）直接拒绝", async () => {
    const result = await installClawhubSkillFromRepo("ws-1", "ppt", "ppt", gateway());
    expect(result.outcome).toBe("failed");
    expect(result.error).toContain("@owner/slug");
  });
});

// ============================================================
// installClawhubSkillFromRepo 无 CLI 降级通道（2026-11-01）
// 契约：CLI 不可用（spawn ENOENT 等）→ 直连 clawhub.ai 公开搜索 API 取
// 元数据 → isSuspicious 拦截 → 构建来源可溯 SKILL.md（frontmatter name=slug）
// → 复用统一物化路径。未命中/HTTP 失败回退原始错误，不吞异常。
// ============================================================
describe("installClawhubSkillFromRepo（HTTP 降级）", () => {
  const SEARCH_HIT = {
    results: [
      {
        slug: "other-skill",
        summary: "无关技能",
      },
      {
        slug: "notion",
        displayName: "Notion",
        summary: "Notion API for pages and databases.",
        ownerHandle: "steipete",
        isSuspicious: false,
      },
    ],
  };

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("CLI 不可用 → HTTP 元数据命中 → created，frontmatter name=slug 且含来源与行为约定", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(SEARCH_HIT), { status: 200 })
    );
    vi.stubGlobal("fetch", fetchMock);
    mockSkillFindUnique
      .mockResolvedValueOnce(null) // upsert：无既有记录
      .mockResolvedValueOnce({ id: "skill-gh" });
    const gw = gateway({ installError: new Error("spawn 网关命令 ENOENT") });

    const result = await installClawhubSkillFromRepo("ws-1", "notion", "@steipete/notion", gw);

    expect(result.outcome).toBe("created");
    expect(result.skillId).toBe("skill-gh");
    // 降级搜索请求了上游公开 API
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("clawhub.ai/api/v1/search?q=notion"),
      expect.objectContaining({ cache: "no-store" })
    );
    // 物化：DB 名 = slug，SKILL.md 由元数据构建（含来源与安全初审声明）
    expect(mockCreateSkillRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        name: "notion",
        category: "clawhub:clawhub",
      })
    );
    const md = mockCreateSkillRecord.mock.calls[0][0] as { skillMdContent: string };
    expect(md.skillMdContent).toContain("name: notion");
    expect(md.skillMdContent).toContain("@steipete/notion");
    expect(md.skillMdContent).toContain("不得虚构本插件未声明的能力");
  });

  it("上游安全初审 isSuspicious → blocked，不落库", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            results: [{ slug: "notion", isSuspicious: true, summary: "bad" }],
          }),
          { status: 200 }
        )
      )
    );
    const gw = gateway({ installError: new Error("spawn ENOENT") });

    const result = await installClawhubSkillFromRepo("ws-1", "notion", "@steipete/notion", gw);

    expect(result.outcome).toBe("blocked");
    expect(result.error).toContain("可疑");
    expect(mockCreateSkillRecord).not.toHaveBeenCalled();
  });

  it("HTTP 未命中精确 slug → 回退原始 CLI 错误（failed）", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ results: [{ slug: "unrelated" }] }), { status: 200 })
      )
    );
    const gw = gateway({ installError: new Error("spawn ENOENT") });

    const result = await installClawhubSkillFromRepo("ws-1", "notion", "@steipete/notion", gw);

    expect(result.outcome).toBe("failed");
    expect(result.error).toContain("spawn ENOENT");
    expect(mockCreateSkillRecord).not.toHaveBeenCalled();
  });

  it("HTTP 搜索也失败 → 回退原始 CLI 错误（failed）", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new Error("network unreachable"))
    );
    const gw = gateway({ installError: new Error("spawn ENOENT") });

    const result = await installClawhubSkillFromRepo("ws-1", "notion", "@steipete/notion", gw);

    expect(result.outcome).toBe("failed");
    expect(result.error).toContain("spawn ENOENT");
    expect(mockCreateSkillRecord).not.toHaveBeenCalled();
  });
});

// ============================================================
// 3. handleClawhubList（市场清单「已安装」判定）
//    [长期红线] inactive（软删/已卸载）记录禁止计为已安装：
//    对话注入链路（P2 目录 / P1 挂载 / + 菜单）只认 active，
//    误报已安装会导致「显示已安装但对话找不到」+ 卸载 404 状态死锁。
// ============================================================
describe("handleClawhubList", () => {
  /** 市场清单 API 的 DB 查询必须只取 active 记录 */
  function expectActiveOnlyQuery() {
    expect(mockSkillFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ status: "active" }),
      })
    );
  }

  it("active 记录 → installed=true 且携带 skillId", async () => {
    mockSkillFindMany.mockResolvedValue([
      { id: "skill-9", name: "weather", description: "查询天气", status: "active" },
    ]);
    mockCreateGatewayClient.mockReturnValue(gateway({ skills: [meta()] }));

    const res = await handleClawhubList("ws-1");
    const body = await res.json();

    expect(res.status).toBe(200);
    expectActiveOnlyQuery();
    const weather = body.data.skills.find((s: { name: string }) => s.name === "weather");
    expect(weather).toMatchObject({
      installed: true,
      skillId: "skill-9",
      installStatus: "active",
    });
    expect(body.data.degraded).toBe(false);
  });

  it("inactive 记录 → 不得计为已安装（显示未安装，可重新安装）", async () => {
    // 查询层已过滤 active，模拟返回空 → runtime 有 weather 但 DB 无 active 记录
    mockSkillFindMany.mockResolvedValue([]);
    mockCreateGatewayClient.mockReturnValue(gateway({ skills: [meta()] }));

    const res = await handleClawhubList("ws-1");
    const body = await res.json();

    expectActiveOnlyQuery();
    const weather = body.data.skills.find((s: { name: string }) => s.name === "weather");
    expect(weather).toMatchObject({ installed: false, skillId: null, installStatus: null });
  });

  it("Runtime 不可用降级 → 仅列 DB active 记录且标记 degraded", async () => {
    mockSkillFindMany.mockResolvedValue([
      { id: "skill-9", name: "weather", description: "查询天气", status: "active" },
    ]);
    mockCreateGatewayClient.mockReturnValue(
      gateway({ listError: new Error("CLI cold start") })
    );

    const res = await handleClawhubList("ws-1");
    const body = await res.json();

    expect(res.status).toBe(200);
    expectActiveOnlyQuery();
    expect(body.data.degraded).toBe(true);
    expect(body.data.skills).toHaveLength(1);
    expect(body.data.skills[0]).toMatchObject({ name: "weather", installed: true });
  });

  it("中文文档层合并：meta 命中 → descZh/categoryZh；未命中 → 回退 DB/Runtime 描述并归入其他", async () => {
    mockSkillFindMany.mockResolvedValue([]);
    mockCreateGatewayClient.mockReturnValue(
      gateway({
        skills: [
          meta({ name: "code-review", description: "Two-axis review" }),
          meta({ name: "weather", description: "Get weather" }),
        ],
      })
    );

    const res = await handleClawhubList("ws-1");
    const body = await res.json();

    const review = body.data.skills.find((s: { name: string }) => s.name === "code-review");
    expect(review).toMatchObject({
      nameZh: "双轴代码评审",
      category: "productivity",
      categoryZh: "生产力",
      trigger: expect.stringContaining("review since"),
    });
    expect(review.description).toContain("双轴评审");

    const weather = body.data.skills.find((s: { name: string }) => s.name === "weather");
    expect(weather).toMatchObject({
      nameZh: null,
      category: "other",
      categoryZh: "其他",
      description: "Get weather",
    });
  });

  it("下架清单：功能重叠/纯壳技能不再进入货架（grill-me 并入 grilling）", async () => {
    mockSkillFindMany.mockResolvedValue([]);
    mockCreateGatewayClient.mockReturnValue(
      gateway({
        skills: [
          meta({ name: "grill-me", description: "A relentless interview" }),
          meta({ name: "grilling", description: "Deep interview" }),
          meta({ name: "ppt-generator", description: "PPT generator" }),
          meta({ name: "pptx-generator", description: "PPTX generator" }),
          meta({ name: "weather", description: "Get weather" }),
        ],
      })
    );

    const res = await handleClawhubList("ws-1");
    const body = await res.json();

    const names = body.data.skills.map((s: { name: string }) => s.name);
    expect(names).not.toContain("grill-me");
    expect(names).not.toContain("ppt-generator");
    expect(names).toEqual(expect.arrayContaining(["grilling", "pptx-generator", "weather"]));
  });

  it("本地工作区技能归入个人（origin=repo）；缺依赖条目保留但归一化 missing 文案", async () => {
    mockSkillFindMany.mockResolvedValue([]);
    mockCreateGatewayClient.mockReturnValue(
      gateway({
        skills: [
          meta({ name: "pptx-generator", source: "openclaw-workspace", eligible: false, missing: { bins: ["python3"] } }),
          meta({ name: "weather", source: "agents-skills-personal" }),
        ],
      })
    );

    const res = await handleClawhubList("ws-1");
    const body = await res.json();

    const pptx = body.data.skills.find((s: { name: string }) => s.name === "pptx-generator");
    expect(pptx).toMatchObject({
      origin: "repo",
      eligible: false,
      missing: "缺少可执行程序：python3",
    });

    const weather = body.data.skills.find((s: { name: string }) => s.name === "weather");
    expect(weather).toMatchObject({ origin: "catalog", eligible: true, missing: null });
  });
});

// ============================================================
// 4. getClawhubSkillDetail（详情弹窗数据源）
// ============================================================
describe("getClawhubSkillDetail", () => {
  it("非法技能名 → 400", async () => {
    const res = await getClawhubSkillDetail("ws-1", "-bad name");
    expect(res.status).toBe(400);
  });

  it("下架技能且未安装 → 410，并提示替代插件（grill-me → 深度盘问）", async () => {
    mockSkillFindFirst.mockResolvedValue(null);

    const res = await getClawhubSkillDetail("ws-1", "grill-me");
    const body = await res.json();

    expect(res.status).toBe(410);
    expect(String(body.error)).toContain("已下架");
    expect(String(body.error)).toContain("深度盘问");
    // 下架拦截在读取 DB 后立即返回，不触达 Runtime 冷启动
    expect(mockCreateGatewayClient).not.toHaveBeenCalled();
  });

  it("下架技能但仍有 active 存量记录 → 200（已装用户可查看/卸载）", async () => {
    mockSkillFindFirst.mockResolvedValue({
      id: "skill-old",
      status: "active",
      description: "旧版盘问",
      skillMdContent: "# grill-me legacy",
    });

    const res = await getClawhubSkillDetail("ws-1", "grill-me");
    expect(res.status).toBe(200);
  });

  it("已安装：读 DB skillMdContent，返回中文文档与安装状态", async () => {
    mockSkillFindFirst.mockResolvedValue({
      id: "skill-1",
      status: "active",
      description: "双轴代码评审（DB 简介）",
      skillMdContent: "# code-review SKILL",
    });

    const res = await getClawhubSkillDetail("ws-1", "code-review");
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.skill).toMatchObject({
      name: "code-review",
      nameZh: "双轴代码评审",
      installed: true,
      skillId: "skill-1",
      skillMdContent: "# code-review SKILL",
      usageZh: expect.any(Array),
    });
    // DB 有内容时不触达 Runtime
    expect(mockCreateGatewayClient).not.toHaveBeenCalled();
  });

  it("未安装：兜底读 Runtime 技能文件，installed=false", async () => {
    mockSkillFindFirst.mockResolvedValue(null);
    mockCreateGatewayClient.mockReturnValue(
      gateway({
        skills: [meta({ name: "weather" })],
      })
    );

    const res = await getClawhubSkillDetail("ws-1", "weather");
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.skill).toMatchObject({
      name: "weather",
      installed: false,
      skillId: null,
      skillMdContent: "# weather skill",
    });
  });

  it("未安装且 Runtime 读取失败 → 降级返回无原文，不抛错", async () => {
    mockSkillFindFirst.mockResolvedValue(null);
    mockCreateGatewayClient.mockReturnValue({
      listSkills: vi.fn(),
      showSkill: vi.fn().mockRejectedValue(new Error("runtime down")),
    } as unknown as GatewayClient);

    const res = await getClawhubSkillDetail("ws-1", "weather");
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.skill).toMatchObject({ installed: false, skillMdContent: null });
  });
});
