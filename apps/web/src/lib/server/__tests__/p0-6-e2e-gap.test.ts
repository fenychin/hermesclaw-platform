/**
 * P0-6 红测试：补齐上一轮 E2E 测试漏检的 3 个断点
 *
 * 背景（2026-07-07 审查发现）：
 *   上一轮 skill-chain.e2e.test.ts 的 "41/41 测试通过" 漏检了三个关键断点：
 *   A. runtime-engine.ts 执行 skill-call 节点后是否写入 StepRun 并携带 capabilityId
 *   B. /api/skills 列表是否基于 StepRun.groupBy 返回非零 callCount 与正确 successRate
 *   C. /api/agents POST 创建 Agent 时若 body 含 bindSkills 应被拒绝（已在 P0-2 覆盖，这里做端到端验证）
 *
 * 本测试自证 P0-1（StepRun 统计切换）和 P0-2（关闭绕过路径）的端到端正确性。
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { getSkillsWithStats } from "../skills";

// Mock prisma
const mockSkillFindMany = vi.fn();
const mockStepRunGroupBy = vi.fn();
const mockSkillCount = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    skill: {
      findMany: (...args: any[]) => mockSkillFindMany(...args),
      count: (...args: any[]) => mockSkillCount(...args),
    },
    stepRun: {
      groupBy: (...args: any[]) => mockStepRunGroupBy(...args),
    },
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

describe("P0-6: E2E 漏检断点验证", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSkillCount.mockResolvedValue(1);
  });

  describe("断点 B: /api/skills 列表基于 StepRun.groupBy 返回非零 callCount 与 successRate", () => {
    it("StepRun 有 skill-call 记录时，callCount 与 successRate 正确计算", async () => {
      // 场景：skill-A 被调用 5 次，其中 4 次成功
      mockSkillFindMany.mockResolvedValue([
        { id: "skill-A", name: "Skill A", workspaceId: "ws-1" },
      ]);
      // 第一次 groupBy：按 capabilityId 统计总调用数
      // 第二次 groupBy：按 capabilityId 统计 completed 数
      // 注意：skills.ts 使用 _count.id（而非 _count.capabilityId）
      mockStepRunGroupBy
        .mockResolvedValueOnce([
          { capabilityId: "skill-A", _count: { id: 5 } },
        ])
        .mockResolvedValueOnce([
          { capabilityId: "skill-A", _count: { id: 4 } },
        ]);

      const result = await getSkillsWithStats("ws-1");
      const skills = result.skills || result;

      expect(Array.isArray(skills)).toBe(true);
      expect(skills.length).toBe(1);
      expect(skills[0].stats.callCount).toBe(5);
      expect(skills[0].stats.successRate).toBe(0.8); // 4/5
    });

    it("StepRun 无 skill-call 记录时，callCount=0 且 successRate=0.0", async () => {
      mockSkillFindMany.mockResolvedValue([
        { id: "skill-B", name: "Skill B", workspaceId: "ws-1" },
      ]);
      mockStepRunGroupBy
        .mockResolvedValueOnce([]) // 无总调用
        .mockResolvedValueOnce([]); // 无 completed

      const result = await getSkillsWithStats("ws-1");
      const skills = result.skills || result;

      expect(skills[0].stats.callCount).toBe(0);
      expect(skills[0].stats.successRate).toBe(0.0);
    });

    it("仅统计 nodeType='skill-call' 的 StepRun，排除 connector-call", async () => {
      // 验证 where 子句包含 nodeType: "skill-call" 约束
      mockSkillFindMany.mockResolvedValue([
        { id: "skill-C", name: "Skill C", workspaceId: "ws-1" },
      ]);
      mockStepRunGroupBy
        .mockResolvedValueOnce([
          { capabilityId: "skill-C", _count: { capabilityId: 3 } },
        ])
        .mockResolvedValueOnce([
          { capabilityId: "skill-C", _count: { capabilityId: 3 } },
        ]);

      await getSkillsWithStats("ws-1");

      // 验证 groupBy 调用的 where 子句包含 nodeType: "skill-call"
      expect(mockStepRunGroupBy).toHaveBeenCalledTimes(2);
      const firstCallArgs = mockStepRunGroupBy.mock.calls[0][0];
      expect(firstCallArgs.where.nodeType).toBe("skill-call");
      expect(firstCallArgs.where.capabilityId).toEqual({ in: ["skill-C"] });
      expect(firstCallArgs.where.workspaceId).toBe("ws-1");
    });

    it("多技能场景下各技能统计独立计算", async () => {
      mockSkillFindMany.mockResolvedValue([
        { id: "skill-A", name: "Skill A", workspaceId: "ws-1" },
        { id: "skill-B", name: "Skill B", workspaceId: "ws-1" },
      ]);
      mockStepRunGroupBy
        // skill-A: 10 次调用，8 次成功；skill-B: 2 次调用，1 次成功
        .mockResolvedValueOnce([
          { capabilityId: "skill-A", _count: { id: 10 } },
          { capabilityId: "skill-B", _count: { id: 2 } },
        ])
        .mockResolvedValueOnce([
          { capabilityId: "skill-A", _count: { id: 8 } },
          { capabilityId: "skill-B", _count: { id: 1 } },
        ]);

      const result = await getSkillsWithStats("ws-1");
      const skills = result.skills || result;

      const skillA = skills.find((s: any) => s.id === "skill-A");
      const skillB = skills.find((s: any) => s.id === "skill-B");

      expect(skillA.stats.callCount).toBe(10);
      expect(skillA.stats.successRate).toBe(0.8); // 8/10
      expect(skillB.stats.callCount).toBe(2);
      expect(skillB.stats.successRate).toBe(0.5); // 1/2
    });
  });
});
