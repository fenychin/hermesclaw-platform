/**
 * 平台预装（vendored）技能物化服务单测
 *
 * 覆盖：
 * 1. ensureVendoredSkillsForWorkspace：created / updated 幂等刷新 /
 *    非 vendored 类别冲突不覆盖 / inactive 不复活 / 目录缺失 no_source /
 *    进程内缓存命中零开销 / 失败不缓存下次重试 / 永不抛错；
 * 2. parseSkillMdFrontmatter：name/description 提取与围栏缺失兜底。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  VENDORED_CATEGORY_PREFIX,
  VENDORED_SKILLS,
  ensureVendoredSkillsForWorkspace,
  parseSkillMdFrontmatter,
  resetVendoredSyncCacheForTests,
} from "../vendored-skill-sync";

const mockSkillFindUnique = vi.fn();
const mockCreateSkillRecord = vi.fn();
const mockUpdateSkillRecord = vi.fn();
const mockReadFile = vi.fn();
const mockExistsSync = vi.fn();
const mockStatSync = vi.fn();
const mockLoggerInfo = vi.fn();
const mockLoggerWarn = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    skill: {
      findUnique: (...a: unknown[]) => mockSkillFindUnique(...a),
    },
  },
}));

vi.mock("@/lib/server/skills", () => ({
  createSkillRecord: (...a: unknown[]) => mockCreateSkillRecord(...a),
  updateSkillRecord: (...a: unknown[]) => mockUpdateSkillRecord(...a),
}));

vi.mock("node:fs/promises", () => ({
  readFile: (...a: unknown[]) => mockReadFile(...a),
}));

vi.mock("node:fs", () => ({
  existsSync: (...a: unknown[]) => mockExistsSync(...a),
  statSync: (...a: unknown[]) => mockStatSync(...a),
}));

vi.mock("@/lib/logger", () => ({
  logger: {
    info: (...a: unknown[]) => mockLoggerInfo(...a),
    warn: (...a: unknown[]) => mockLoggerWarn(...a),
  },
}));

const SKILL_MD = `---
name: guizang-ppt-skill
description: 生成横向翻页网页 PPT（单 HTML 文件）。
---

# guizang-ppt-skill
`;

/** vendored 类别记录（DB 形态，对齐 findUnique 的 select 字段） */
function vendoredRow(partial: Record<string, unknown> = {}) {
  return {
    id: "skill-v1",
    category: `${VENDORED_CATEGORY_PREFIX}builtin`,
    source: "EXTERNAL",
    status: "active",
    ...partial,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  resetVendoredSyncCacheForTests();
  // 默认：目录存在、SKILL.md 可读
  mockExistsSync.mockReturnValue(true);
  mockStatSync.mockReturnValue({ isDirectory: () => true });
  mockReadFile.mockResolvedValue(SKILL_MD);
});

describe("ensureVendoredSkillsForWorkspace", () => {
  it("created：首次进入工作空间，vendored 技能落库为 EXTERNAL 记录", async () => {
    mockSkillFindUnique.mockResolvedValueOnce(null);

    await expect(
      ensureVendoredSkillsForWorkspace("ws-1")
    ).resolves.toBeUndefined();

    expect(mockCreateSkillRecord).toHaveBeenCalledTimes(1);
    expect(mockCreateSkillRecord.mock.calls[0][0]).toMatchObject({
      workspaceId: "ws-1",
      name: "guizang-ppt-skill",
      category: `${VENDORED_CATEGORY_PREFIX}builtin`,
      source: "EXTERNAL",
      skillMdContent: SKILL_MD,
      isValid: true,
    });
    expect(mockUpdateSkillRecord).not.toHaveBeenCalled();
    expect(mockLoggerInfo).toHaveBeenCalled();
  });

  it("updated：已存在 vendored 记录幂等刷新（副本升级自动传播）", async () => {
    mockSkillFindUnique.mockResolvedValueOnce(vendoredRow());

    await ensureVendoredSkillsForWorkspace("ws-1");

    expect(mockCreateSkillRecord).not.toHaveBeenCalled();
    expect(mockUpdateSkillRecord).toHaveBeenCalledTimes(1);
    expect(mockUpdateSkillRecord).toHaveBeenCalledWith(
      "skill-v1",
      expect.objectContaining({
        id: "skill-v1",
        skillMdContent: SKILL_MD,
      })
    );
  });

  it("conflict：非 vendored 类别（用户自建/clawhub 同步）同名记录不覆盖", async () => {
    mockSkillFindUnique.mockResolvedValueOnce(
      vendoredRow({ category: "clawhub:agents-skills" })
    );

    await ensureVendoredSkillsForWorkspace("ws-1");

    expect(mockCreateSkillRecord).not.toHaveBeenCalled();
    expect(mockUpdateSkillRecord).not.toHaveBeenCalled();
  });

  it("inactive 不复活：用户手动删除的 vendored 记录保持删除状态", async () => {
    mockSkillFindUnique.mockResolvedValueOnce(
      vendoredRow({ status: "inactive" })
    );

    await ensureVendoredSkillsForWorkspace("ws-1");

    expect(mockCreateSkillRecord).not.toHaveBeenCalled();
    expect(mockUpdateSkillRecord).not.toHaveBeenCalled();
  });

  it("no_source：磁盘目录缺失时跳过且不报错", async () => {
    mockExistsSync.mockReturnValue(false);

    await expect(
      ensureVendoredSkillsForWorkspace("ws-1")
    ).resolves.toBeUndefined();

    expect(mockSkillFindUnique).not.toHaveBeenCalled();
    expect(mockCreateSkillRecord).not.toHaveBeenCalled();
    expect(mockLoggerWarn).toHaveBeenCalled();
  });

  it("缓存命中：同一工作空间第二次调用不再触达 prisma", async () => {
    mockSkillFindUnique.mockResolvedValue(null);

    await ensureVendoredSkillsForWorkspace("ws-1");
    const firstCalls = mockSkillFindUnique.mock.calls.length;
    expect(firstCalls).toBeGreaterThan(0);

    await ensureVendoredSkillsForWorkspace("ws-1");
    expect(mockSkillFindUnique.mock.calls.length).toBe(firstCalls);
  });

  it("失败不缓存：upsert 抛错后下次调用自动重试，且整体不抛错", async () => {
    mockSkillFindUnique.mockRejectedValueOnce(new Error("db down"));
    mockSkillFindUnique.mockResolvedValueOnce(null);

    // 第一次：prisma 失败 → 静默降级，不缓存
    await expect(
      ensureVendoredSkillsForWorkspace("ws-1")
    ).resolves.toBeUndefined();
    expect(mockLoggerWarn).toHaveBeenCalled();
    expect(mockCreateSkillRecord).not.toHaveBeenCalled();

    // 第二次：自动重试成功
    await ensureVendoredSkillsForWorkspace("ws-1");
    expect(mockCreateSkillRecord).toHaveBeenCalledTimes(1);
  });

  it("SKILL.md 读取失败时用兜底描述落库且不中断", async () => {
    mockReadFile.mockRejectedValueOnce(new Error("EACCES"));
    mockSkillFindUnique.mockResolvedValueOnce(null);

    await ensureVendoredSkillsForWorkspace("ws-1");

    expect(mockCreateSkillRecord).toHaveBeenCalledTimes(1);
    const arg = mockCreateSkillRecord.mock.calls[0][0];
    expect(arg.name).toBe("guizang-ppt-skill");
    expect(arg.description).toBe(VENDORED_SKILLS[0].fallbackDescription);
    expect(arg.skillMdContent).toBeUndefined();
  });
});

describe("parseSkillMdFrontmatter", () => {
  it("提取 name 与 description（含引号剥离与 CRLF 归一）", () => {
    const parsed = parseSkillMdFrontmatter(
      '---\r\nname: "guizang-ppt-skill"\r\ndescription: 生成横向翻页网页 PPT\r\n---\r\n\r\n# 正文'
    );
    expect(parsed.name).toBe("guizang-ppt-skill");
    expect(parsed.description).toBe("生成横向翻页网页 PPT");
  });

  it("无围栏或空内容返回空对象", () => {
    expect(parseSkillMdFrontmatter("# 无 frontmatter")).toEqual({});
    expect(parseSkillMdFrontmatter("")).toEqual({});
  });
});
