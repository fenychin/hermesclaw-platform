/**
 * GitHub 链接自动安装（对话框 install_github_plugin 工具后端）测试
 *
 * 覆盖：
 * 1. parseGitHubRepoUrl：各 URL 形态解析（基本/.git/tree/blob/查询参数/非法）
 * 2. pluginIdForGitHub：id 规范化与截断
 * 3. extractDescriptionFromReadme：跳过标题/徽章行、截断、fallback
 * 4. fetchGitHubReadme：main 命中 / main 404 降级 master / 全失败 null
 * 5. previewPluginFromGitHub：精选命中不抓 README、GitHub 直通、无效 URL、README 缺失
 * 6. installPluginFromGitHub：精选通道、GitHub 通道新建、幂等重装
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  parseGitHubRepoUrl,
  pluginIdForGitHub,
  extractDescriptionFromReadme,
  buildSkillMdFromGitHub,
  fetchGitHubReadme,
  previewPluginFromGitHub,
  installPluginFromGitHub,
} from "../external-plugin-adapter";

const mockSkillFindFirst = vi.fn();
const mockCreateSkill = vi.fn();
const mockUpdateSkill = vi.fn();
const mockDeleteSkill = vi.fn();
const mockCuratedFindMany = vi.fn();
const mockCuratedFindUnique = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    skill: {
      findFirst: (...args: any[]) => mockSkillFindFirst(...args),
    },
    curatedPlugin: {
      findMany: (...args: any[]) => mockCuratedFindMany(...args),
      findUnique: (...args: any[]) => mockCuratedFindUnique(...args),
    },
  },
}));

vi.mock("@/lib/server/skills", () => ({
  createSkillRecord: (...args: any[]) => mockCreateSkill(...args),
  updateSkillRecord: (...args: any[]) => mockUpdateSkill(...args),
  deleteSkillRecord: (...args: any[]) => mockDeleteSkill(...args),
}));

const SAMPLE_README = `# Excel MCP Server

[![badge](https://img.shields.io/badge/x)](https://example.com)

An MCP server for reading and writing Excel files with AI agents.

## Installation

\`\`\`bash
npx excel-mcp-server
\`\`\`

## Features

- Read workbook data
- Write cells and formulas
`;

function stubFetchReadme(plan: Array<{ status: number; body?: string }>) {
  let i = 0;
  const mock = vi.fn(async () => {
    const item = plan[Math.min(i, plan.length - 1)];
    i++;
    return {
      ok: item.status >= 200 && item.status < 300,
      status: item.status,
      text: async () => item.body ?? "",
    } as Response;
  });
  vi.stubGlobal("fetch", mock);
  return mock;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  mockCuratedFindMany.mockResolvedValue([]); // 无 DB 覆盖 → 精选 = 静态 seed
  mockCuratedFindUnique.mockResolvedValue(null);
});

// ============================================================
// 1. parseGitHubRepoUrl
// ============================================================
describe("parseGitHubRepoUrl", () => {
  it("解析基本仓库 URL", () => {
    expect(parseGitHubRepoUrl("https://github.com/haris-musa/excel-mcp-server")).toEqual({
      owner: "haris-musa",
      repo: "excel-mcp-server",
      subPath: undefined,
    });
  });

  it("解析 .git 后缀与末尾斜杠", () => {
    expect(parseGitHubRepoUrl("https://github.com/owner/repo.git/")).toEqual({
      owner: "owner",
      repo: "repo",
      subPath: undefined,
    });
  });

  it("解析 /tree/<branch>/<subPath> 子路径", () => {
    expect(
      parseGitHubRepoUrl("https://github.com/modelcontextprotocol/servers/tree/main/src/slack")
    ).toEqual({
      owner: "modelcontextprotocol",
      repo: "servers",
      subPath: "src/slack",
    });
  });

  it("解析 /blob 子路径与查询参数", () => {
    const r = parseGitHubRepoUrl("https://github.com/owner/repo/blob/main/pkg/tool?tab=readme");
    expect(r?.owner).toBe("owner");
    expect(r?.subPath).toBe("pkg/tool");
  });

  it("拒绝非 github.com 与非法形态", () => {
    expect(parseGitHubRepoUrl("https://gitlab.com/owner/repo")).toBeNull();
    expect(parseGitHubRepoUrl("https://github.com/onlyowner")).toBeNull();
    expect(parseGitHubRepoUrl("not-a-url")).toBeNull();
    expect(parseGitHubRepoUrl("")).toBeNull();
  });
});

// ============================================================
// 2. pluginIdForGitHub
// ============================================================
describe("pluginIdForGitHub", () => {
  it("规范化为 gh-<owner>-<repo> 小写", () => {
    expect(pluginIdForGitHub({ owner: "Haris-Musa", repo: "Excel_MCP Server" })).toBe(
      "gh-haris-musa-excel-mcp-server"
    );
  });

  it("超长 id 截断至 48 字符", () => {
    const id = pluginIdForGitHub({ owner: "a".repeat(30), repo: "b".repeat(40) });
    expect(id.length).toBeLessThanOrEqual(48);
  });
});

// ============================================================
// 3. extractDescriptionFromReadme
// ============================================================
describe("extractDescriptionFromReadme", () => {
  it("跳过标题与徽章行，取首个正文段落", () => {
    const desc = extractDescriptionFromReadme(SAMPLE_README, "fallback");
    expect(desc).toBe("An MCP server for reading and writing Excel files with AI agents.");
  });

  it("无有效段落时使用 fallback", () => {
    expect(extractDescriptionFromReadme("# Only Title\n\n![img](x)\n", "fallback")).toBe("fallback");
  });

  it("超长描述截断至 200 字符", () => {
    const long = `# T\n\n${"x".repeat(300)}`;
    const desc = extractDescriptionFromReadme(long, "fallback");
    expect(desc.length).toBeLessThanOrEqual(200);
    expect(desc.endsWith("...")).toBe(true);
  });
});

// ============================================================
// 4. buildSkillMdFromGitHub
// ============================================================
describe("buildSkillMdFromGitHub", () => {
  it("生成含 frontmatter 与 README 摘录的 SKILL.md", () => {
    const md = buildSkillMdFromGitHub({
      pluginId: "gh-owner-repo",
      pluginName: "Repo",
      description: "desc",
      repoUrl: "https://github.com/owner/repo",
      readme: SAMPLE_README,
      readmeSourceUrl: "https://raw.githubusercontent.com/owner/repo/main/README.md",
    });
    expect(md).toContain("name: ext-gh-owner-repo");
    expect(md).toContain("source: external");
    expect(md).toContain("## 官方 README 安装与使用说明（摘录）");
    expect(md).toContain("npx excel-mcp-server");
  });

  it("README 超过 6000 字符时截断并标注", () => {
    const md = buildSkillMdFromGitHub({
      pluginId: "gh-o-r",
      pluginName: "R",
      description: "d",
      repoUrl: "https://github.com/o/r",
      readme: "x".repeat(7000),
      readmeSourceUrl: "u",
    });
    expect(md).toContain("README 过长已截断");
  });
});

// ============================================================
// 5. fetchGitHubReadme
// ============================================================
describe("fetchGitHubReadme", () => {
  it("main 分支 README.md 命中", async () => {
    stubFetchReadme([{ status: 200, body: SAMPLE_README }]);
    const r = await fetchGitHubReadme({ owner: "o", repo: "r" });
    expect(r?.content).toBe(SAMPLE_README);
    expect(r?.sourceUrl).toContain("/main/README.md");
  });

  it("main 404 时降级 master 分支", async () => {
    const mock = stubFetchReadme([
      { status: 404 }, // main/README.md
      { status: 404 }, // main/readme.md
      { status: 200, body: SAMPLE_README }, // master/README.md
    ]);
    const r = await fetchGitHubReadme({ owner: "o", repo: "r" });
    expect(r?.sourceUrl).toContain("/master/README.md");
    expect(mock).toHaveBeenCalledTimes(3);
  });

  it("subPath 参与 URL 拼接", async () => {
    const mock = stubFetchReadme([{ status: 200, body: SAMPLE_README }]);
    const r = await fetchGitHubReadme({ owner: "o", repo: "r", subPath: "src/slack" });
    expect(r?.sourceUrl).toContain("/main/src/slack/README.md");
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it("全部候选失败返回 null", async () => {
    stubFetchReadme([{ status: 404 }]);
    const r = await fetchGitHubReadme({ owner: "o", repo: "r" });
    expect(r).toBeNull();
  });

  it("raw 四候选全失败时 api.github.com 兜底命中", async () => {
    // 串行顺序：main/README.md, main/readme.md, master/README.md, master/readme.md → api.github.com
    stubFetchReadme([
      { status: 404 },
      { status: 404 },
      { status: 404 },
      { status: 404 },
      { status: 200, body: SAMPLE_README },
    ]);
    const r = await fetchGitHubReadme({ owner: "o", repo: "r" });
    expect(r?.content).toBe(SAMPLE_README);
    expect(r?.sourceUrl).toContain("api.github.com");
  });

  it("网络异常时不抛出，尝试下一候选", async () => {
    let i = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        i++;
        if (i === 1) throw new Error("network down");
        return { ok: true, status: 200, text: async () => SAMPLE_README } as Response;
      })
    );
    const r = await fetchGitHubReadme({ owner: "o", repo: "r" });
    expect(r?.content).toBe(SAMPLE_README);
  });
});

// ============================================================
// 6. previewPluginFromGitHub
// ============================================================
describe("previewPluginFromGitHub", () => {
  it("命中精选技能（同 owner/repo）时不抓 README，直接用精选数据", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const preview = await previewPluginFromGitHub("https://github.com/makenotion/notion-mcp-server");
    expect(preview.curatedPluginId).toBe("notion-mcp");
    expect(preview.pluginName).toBe("Notion MCP");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("精选仓库的子路径链接同样命中精选", async () => {
    vi.stubGlobal("fetch", vi.fn());
    const preview = await previewPluginFromGitHub(
      "https://github.com/modelcontextprotocol/servers/tree/main/src/slack"
    );
    expect(preview.curatedPluginId).toBe("slack-mcp");
  });

  it("GitHub 直通：抓 README 提取技能元信息", async () => {
    stubFetchReadme([{ status: 200, body: SAMPLE_README }]);
    const preview = await previewPluginFromGitHub("https://github.com/acme-co/roadmap-mcp");
    expect(preview.curatedPluginId).toBeUndefined();
    expect(preview.pluginId).toBe("gh-acme-co-roadmap-mcp");
    expect(preview.pluginName).toBe("Roadmap Mcp");
    expect(preview.description).toContain("MCP server for reading and writing Excel");
    expect(preview.readme).toBe(SAMPLE_README);
  });

  it("非法 URL 抛出可读错误", async () => {
    await expect(previewPluginFromGitHub("https://example.com/x")).rejects.toThrow(
      /无法识别的 GitHub 仓库链接/
    );
  });

  it("README 抓取失败抛出可读错误", async () => {
    stubFetchReadme([{ status: 404 }]);
    await expect(
      previewPluginFromGitHub("https://github.com/nobody/no-such-repo")
    ).rejects.toThrow(/未能从 nobody\/no-such-repo 抓取 README/);
  });
});

// ============================================================
// 7. installPluginFromGitHub
// ============================================================
describe("installPluginFromGitHub", () => {
  it("精选通道：命中精选技能走 installExternalPlugin 落库", async () => {
    mockSkillFindFirst.mockResolvedValue(null);
    mockCreateSkill.mockResolvedValue({ id: "skill-1", name: "ext-notion-mcp" });

    const result = await installPluginFromGitHub(
      "https://github.com/makenotion/notion-mcp-server",
      "ws-1"
    );

    expect(result.curated).toBe(true);
    expect(result.pluginId).toBe("notion-mcp");
    expect(result.skill.id).toBe("skill-1");
    expect(mockCreateSkill).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        name: "ext-notion-mcp",
        category: "external:notion-mcp",
        source: "EXTERNAL",
      })
    );
  });

  it("GitHub 通道：新建技能（category=external:gh-*）", async () => {
    stubFetchReadme([{ status: 200, body: SAMPLE_README }]);
    mockSkillFindFirst.mockResolvedValue(null);
    mockCreateSkill.mockResolvedValue({ id: "skill-2", name: "ext-gh-acme-co-roadmap-mcp" });

    const result = await installPluginFromGitHub(
      "https://github.com/acme-co/roadmap-mcp",
      "ws-1"
    );

    expect(result.curated).toBe(false);
    expect(result.reinstalled).toBe(false);
    expect(mockCreateSkill).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: "ws-1",
        name: "ext-gh-acme-co-roadmap-mcp",
        category: "external:gh-acme-co-roadmap-mcp",
        source: "EXTERNAL",
        skillMdContent: expect.stringContaining("官方 README 安装与使用说明"),
      })
    );
  });

  it("GitHub 通道：已安装时幂等重装（update 复活）", async () => {
    stubFetchReadme([{ status: 200, body: SAMPLE_README }]);
    mockSkillFindFirst.mockResolvedValue({ id: "skill-existing" });
    mockUpdateSkill.mockResolvedValue({ id: "skill-existing", name: "ext-gh-acme-co-roadmap-mcp" });

    const result = await installPluginFromGitHub(
      "https://github.com/acme-co/roadmap-mcp",
      "ws-1"
    );

    expect(result.reinstalled).toBe(true);
    expect(result.skill.id).toBe("skill-existing");
    expect(mockUpdateSkill).toHaveBeenCalledWith(
      "skill-existing",
      expect.objectContaining({ id: "skill-existing", source: "EXTERNAL", status: "active" })
    );
    expect(mockCreateSkill).not.toHaveBeenCalled();
  });
});
