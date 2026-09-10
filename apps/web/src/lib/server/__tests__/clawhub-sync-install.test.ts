/**
 * clawhub 单技能按需安装 / 卸载 + 全量同步 inactive 语义回归测试
 *
 * 覆盖：
 * 1. installClawhubSkill：created / updated 幂等 / inactive 复活（reviveInactive）/
 *    CUSTOM 冲突 / 上游不存在 / bundled|disabled 拦截 / 清单读取失败 / 非法名；
 * 2. uninstallClawhubSkill：uninstalled / not_installed / 非 clawhub 类别 / 被绑定失败；
 * 3. 全量同步回归：inactive 记录跳过不复活（用户删除意图优先，语义零漂移）。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type {
  GatewayClient,
  ClawhubSkillMeta,
} from "@/lib/server/adapters/openclaw/gateway-client";
import {
  installClawhubSkill,
  uninstallClawhubSkill,
  syncClawhubSkillsToWorkspace,
} from "../clawhub-sync";

const mockSkillFindUnique = vi.fn();
const mockSkillFindMany = vi.fn();
const mockCreateSkillRecord = vi.fn();
const mockUpdateSkillRecord = vi.fn();
const mockDeleteSkillRecord = vi.fn();
const mockReadFile = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    skill: {
      findUnique: (...a: unknown[]) => mockSkillFindUnique(...a),
      findMany: (...a: unknown[]) => mockSkillFindMany(...a),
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
  opts: { skills?: ClawhubSkillMeta[]; listError?: Error } = {}
): GatewayClient {
  return {
    listSkills: vi.fn().mockImplementation(async () => {
      if (opts.listError) throw opts.listError;
      return { skills: opts.skills ?? [meta()] };
    }),
    showSkill: vi
      .fn()
      .mockResolvedValue({ name: "weather", filePath: "/skills/weather/SKILL.md" }),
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

describe("syncClawhubSkillsToWorkspace inactive 语义回归", () => {
  it("inactive 记录全量同步跳过不复活（用户删除意图优先，语义零漂移）", async () => {
    mockSkillFindUnique.mockResolvedValue(clawhubRow({ status: "inactive" }));
    mockSkillFindMany.mockResolvedValue([clawhubRow({ status: "inactive" })]);

    const result = await syncClawhubSkillsToWorkspace({
      workspaceId: "ws-1",
      gateway: gateway(),
    });

    expect(result.total).toBe(1);
    expect(result.skipped).toBe(1);
    expect(result.updated).toBe(0);
    expect(result.deactivated).toBe(0);
    expect(mockUpdateSkillRecord).not.toHaveBeenCalled();
  });
});

describe("syncClawhubSkillsToWorkspace bundled 语义", () => {
  it("includeBundled：bundled 技能以 BUILTIN 来源 + 内置类别物化", async () => {
    mockSkillFindUnique.mockResolvedValue(null);
    mockSkillFindMany.mockResolvedValue([]);

    const result = await syncClawhubSkillsToWorkspace({
      workspaceId: "ws-1",
      includeBundled: true,
      gateway: gateway({
        skills: [meta({ bundled: true, source: "openclaw-bundled" })],
      }),
    });

    expect(result.total).toBe(1);
    expect(result.created).toBe(1);
    expect(mockCreateSkillRecord).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "BUILTIN",
        category: "clawhub:bundled",
      })
    );
  });

  it("默认同步（不含 bundled）：已导入的 bundled 记录不被下线清扫", async () => {
    mockSkillFindUnique.mockResolvedValue(null);
    mockSkillFindMany.mockResolvedValue([
      {
        id: "skill-b1",
        name: "weather",
        status: "active",
        category: "clawhub:bundled",
      },
    ]);

    const result = await syncClawhubSkillsToWorkspace({
      workspaceId: "ws-1",
      gateway: gateway({ skills: [] }),
    });

    expect(result.total).toBe(0);
    expect(result.deactivated).toBe(0);
    expect(mockUpdateSkillRecord).not.toHaveBeenCalled();
  });

  it("非 bundled 的 clawhub 记录上游缺失时仍被清扫下线", async () => {
    mockSkillFindUnique.mockResolvedValue(null);
    mockSkillFindMany.mockResolvedValue([
      {
        id: "skill-e1",
        name: "gone",
        status: "active",
        category: "clawhub:agents-skills",
      },
    ]);

    const result = await syncClawhubSkillsToWorkspace({
      workspaceId: "ws-1",
      gateway: gateway({ skills: [] }),
    });

    expect(result.deactivated).toBe(1);
    expect(mockUpdateSkillRecord).toHaveBeenCalledWith(
      "skill-e1",
      expect.objectContaining({ status: "inactive" })
    );
  });
});
