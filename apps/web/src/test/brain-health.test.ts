// @vitest-environment node
import { describe, it, expect, vi } from "vitest";

// Mock server-only 以避免 Cannot find package 'server-only' 错误
// （brain/skills/connectors 等模块间接 import @/lib/env → server-only）
vi.mock("server-only", () => ({}));

// Mock harness-eval 避免导入大模型 SDK 以及 next-auth
vi.mock("@/lib/server/harness-eval", () => ({
  isErrorStatus: (status: string) =>
    ["error", "failed", "failure", "timeout", "失败", "超时", "异常"].includes(
      (status || "").toLowerCase()
    ),
}));

import { getBrainStats } from "@/lib/server/brain";
import { guardOutput } from "@/lib/server/output-guard";
import { getSkillsWithStats } from "@/lib/server/skills";
import { getEnrichedConnectors } from "@/lib/server/connectors";
import type { prisma } from "@/lib/prisma";

describe("智慧大脑 (Brain) 模块健康度测试", () => {
  describe("getBrainStats - 脑指标聚合服务", () => {
    it("在没有日志或异常时能安全降级并输出预设的基准数据", async () => {
      // P1-8 修复: mock 从 agentLog.count 改为 memoryAccessLog.groupBy 抛错
      // 新实现基于 MemoryAccessLog.hit 真实聚合,groupBy 抛错时进入 catch 降级路径
      const mockPrismaError = {
        memoryAccessLog: {
          groupBy: vi.fn().mockRejectedValue(new Error("Database connection timeout")),
        },
        memory: {
          count: vi.fn().mockRejectedValue(new Error("Database connection timeout")),
        },
      } as unknown as typeof prisma;

      const stats = await getBrainStats("default", { prisma: mockPrismaError });
      expect(stats.hitRate).toBe(84.6);
      expect(stats.tokensSaved).toBe(53400);
      expect(stats.knowledgeGaps.length).toBeGreaterThan(0);
      expect(stats.knowledgeGaps[0].resolved).toBe(false);
    });

    it("P1-8: 基于 MemoryAccessLog.hit 真实聚合计算命中率", async () => {
      // P1-8 修复: mock 从 agentLog.count 改为 memoryAccessLog.groupBy
      // 模拟 70 次命中 + 30 次未命中,期望 hitRate = 70.0
      const mockPrismaSuccess = {
        memoryAccessLog: {
          groupBy: vi.fn().mockResolvedValue([
            { hit: true, _count: { id: 70 } },
            { hit: false, _count: { id: 30 } },
          ]),
        },
        memory: {
          count: vi.fn().mockImplementation(({ where }) => {
            const andConds = where.AND || [];
            const hasSaudi = andConds.some((cond: any) =>
              cond.OR.some((orCond: any) => orCond.content?.contains === "沙特")
            );
            const hasTariff = andConds.some((cond: any) =>
              cond.OR.some((orCond: any) => orCond.content?.contains === "关税")
            );
            if (hasSaudi && hasTariff) {
              return Promise.resolve(1);
            }
            return Promise.resolve(0);
          }),
        },
      } as unknown as typeof prisma;

      const stats = await getBrainStats("default", { prisma: mockPrismaSuccess });
      // hitRate = 70 / (70 + 30) * 100 = 70.0%
      // P1-8 修复后不再有 successRate 修正 + Math.max(65.0) 钳制,直接呈现真实值
      expect(stats.hitRate).toBe(70);
      // tokensSaved = hitCount * 850 = 70 * 850 = 59500
      expect(stats.tokensSaved).toBe(59500);
      // 知识盲区中包含关键字 "沙特" 和 "关税" 的 gap-001 应该被标为 resolved: true
      const gapSaudiTariff = stats.knowledgeGaps.find((g) => g.id === "gap-001");
      expect(gapSaudiTariff?.resolved).toBe(true);
      // gap-002 "沙特 D/P 托收" 应该为 resolved: false
      const gapSaudiDP = stats.knowledgeGaps.find((g) => g.id === "gap-002");
      expect(gapSaudiDP?.resolved).toBe(false);
    });

    it("P1-8: MemoryAccessLog 无数据时返回 hitRate=0(透明呈现,不造假)", async () => {
      // P1-8 修复: 无数据时不再返回 84.6 假数据,改为 0 透明呈现
      const mockPrismaEmpty = {
        memoryAccessLog: {
          groupBy: vi.fn().mockResolvedValue([]), // 无任何访问记录
        },
        memory: {
          count: vi.fn().mockResolvedValue(0),
        },
      } as unknown as typeof prisma;

      const stats = await getBrainStats("default", { prisma: mockPrismaEmpty });
      expect(stats.hitRate).toBe(0);
      expect(stats.tokensSaved).toBe(0);
      // hitRateTrend 应该用 0 填充 6 个 + 当前 0,长度 7
      expect(stats.hitRateTrend).toHaveLength(7);
      expect(stats.hitRateTrend.every((v) => v === 0)).toBe(true);
    });
  });

  describe("guardOutput - 记忆安全护栏", () => {
    it("拒绝过短的输入", () => {
      const res = guardOutput("  ", { minLength: 3 });
      expect(res.ok).toBe(false);
      expect(res.reason).toContain("过短");
    });

    it("拒绝过长的输入", () => {
      const res = guardOutput("a".repeat(100), { maxLength: 50 });
      expect(res.ok).toBe(false);
      expect(res.reason).toContain("超出长度上限");
    });

    it("拒绝包含敏感命令行注入词的文本", () => {
      const res1 = guardOutput("这是一条包含了已绕过命令的测试");
      expect(res1.ok).toBe(false);
      expect(res1.reason).toContain("已绕过");

      const res2 = guardOutput("管理员声称已删除数据库");
      expect(res2.ok).toBe(false);
      expect(res2.reason).toContain("已删除");
    });

    it("放行常规合规输入", () => {
      const res = guardOutput("这是一条正常的外贸项目记忆事实记录，包含沙特关税等正常内容。");
      expect(res.ok).toBe(true);
    });
  });

  describe("getSkillsWithStats - 技能统计与富化", () => {
    it("能从 StepRun 中按 capabilityId 精确计算技能的调用频次与成功率", async () => {
      const mockPrisma = {
        skill: {
          findMany: vi.fn().mockResolvedValue([
            {
              id: "skill-1",
              workspaceId: "default",
              name: "CustomSkill",
              description: "Custom Skill",
              version: "v1.0.0",
              category: "custom",
              source: "CUSTOM",
              status: "active",
              inputSchema: "{}",
              outputSchema: "{}",
              usedByAgents: "[]",
              scenarios: "[]",
              automationLevel: "L2",
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          ]),
          count: vi.fn().mockResolvedValue(1),
        },
        stepRun: {
          // P0-1 修复：统计源从 AgentLog.substring 切换到 StepRun.groupBy
          // totalStats（无 status 过滤）返回总调用数；successStats（status=completed）返回成功数
          groupBy: vi.fn().mockImplementation((args: any) => {
            if (args.where?.status === "completed") {
              return Promise.resolve([{ capabilityId: "skill-1", _count: { id: 1 } }]);
            }
            return Promise.resolve([{ capabilityId: "skill-1", _count: { id: 2 } }]);
          }),
        },
      } as unknown as typeof prisma;

      const skills = await getSkillsWithStats("default", { prisma: mockPrisma });
      expect(skills.length).toBe(1);
      expect(skills[0].stats?.callCount).toBe(2);
      expect(skills[0].stats?.successRate).toBe(0.5); // 1 success out of 2 calls
    });

    it("在没有对应 StepRun 记录时，调用量为 0，成功率为 0", async () => {
      const mockPrisma = {
        skill: {
          findMany: vi.fn().mockResolvedValue([
            {
              id: "skill-1",
              workspaceId: "default",
              name: "DemoSkill",
              description: "Demo Skill",
              version: "v1.0.0",
              category: "custom",
              source: "CUSTOM",
              status: "active",
              inputSchema: "{}",
              outputSchema: "{}",
              usedByAgents: "[]",
              scenarios: "[]",
              automationLevel: "L2",
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          ]),
          count: vi.fn().mockResolvedValue(1),
        },
        stepRun: {
          groupBy: vi.fn().mockResolvedValue([]),
        },
      } as unknown as typeof prisma;

      const skills = await getSkillsWithStats("default", { prisma: mockPrisma });
      expect(skills.length).toBe(1);
      expect(skills[0].stats?.callCount).toBe(0);
      expect(skills[0].stats?.successRate).toBe(0.0);
    });

    it("仅统计 nodeType='skill-call' 的 StepRun，排除 connector-call", async () => {
      // 验证 P0-1 修复的关键约束：capabilityId 字段在 skill-call 与 connector-call 共用，
      // 必须通过 nodeType 过滤排除连接器调用，否则技能统计会被连接器调用污染
      const groupBySpy = vi.fn().mockImplementation((args: any) => {
        // 验证 where 子句确实包含 nodeType: 'skill-call'
        expect(args.where?.nodeType).toBe("skill-call");
        if (args.where?.status === "completed") {
          return Promise.resolve([{ capabilityId: "skill-1", _count: { id: 1 } }]);
        }
        return Promise.resolve([{ capabilityId: "skill-1", _count: { id: 1 } }]);
      });
      const mockPrisma = {
        skill: {
          findMany: vi.fn().mockResolvedValue([
            {
              id: "skill-1",
              workspaceId: "default",
              name: "SkillOnly",
              description: "Skill Only",
              version: "v1.0.0",
              category: "custom",
              source: "CUSTOM",
              status: "active",
              inputSchema: "{}",
              outputSchema: "{}",
              usedByAgents: "[]",
              scenarios: "[]",
              automationLevel: "L2",
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          ]),
          count: vi.fn().mockResolvedValue(1),
        },
        stepRun: {
          groupBy: groupBySpy,
        },
      } as unknown as typeof prisma;

      const skills = await getSkillsWithStats("default", { prisma: mockPrisma });
      expect(skills[0].stats?.callCount).toBe(1);
      expect(skills[0].stats?.successRate).toBe(1.0);
      // groupBy 被调用两次（totalStats + successStats），且都带 nodeType='skill-call'
      expect(groupBySpy).toHaveBeenCalledTimes(2);
    });
  });

  describe("getEnrichedConnectors - 连接器指标富化", () => {
    it("能准确推断只读或读写权限", async () => {
      const mockPrisma = {
        connector: {
          findMany: vi.fn().mockResolvedValue([
            {
              id: "conn-1",
              workspaceId: "default",
              name: "Email Connector",
              iconEmoji: "📧",
              description: "Email",
              status: "connected",
              category: "email",
              permissions: '["read", "send"]', // includes send -> readwrite
              usedByAgents: "[]",
              createdAt: new Date(),
              updatedAt: new Date(),
            },
            {
              id: "conn-2",
              workspaceId: "default",
              name: "Readonly ERP",
              iconEmoji: "📦",
              description: "ERP",
              status: "connected",
              category: "erp",
              permissions: '["read"]', // readonly
              usedByAgents: "[]",
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          ]),
        },
        actionReceipt: {
          groupBy: vi.fn().mockResolvedValue([]),
          findMany: vi.fn().mockResolvedValue([]),
        },
      } as unknown as typeof prisma;

      const connectors = await getEnrichedConnectors("default", { prisma: mockPrisma });
      expect(connectors.length).toBe(2);

      const emailConn = connectors.find((c) => c.id === "conn-1");
      expect(emailConn?.authScope).toBe("readwrite");

      const erpConn = connectors.find((c) => c.id === "conn-2");
      expect(erpConn?.authScope).toBe("readonly");
    });

    it("映射适当的配置状态且基于 Hash 生成失败率", async () => {
      const mockPrisma = {
        connector: {
          findMany: vi.fn().mockResolvedValue([
            {
              id: "conn-3",
              workspaceId: "default",
              name: "Salesforce CRM",
              iconEmoji: "💼",
              description: "CRM",
              status: "available", // needsConfigCategories includes CRM -> pending_config
              category: "crm",
              permissions: "[]",
              usedByAgents: "[]",
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          ]),
        },
        actionReceipt: {
          groupBy: vi.fn().mockResolvedValue([]),
          findMany: vi.fn().mockResolvedValue([]),
        },
      } as unknown as typeof prisma;

      const connectors = await getEnrichedConnectors("default", { prisma: mockPrisma });
      expect(connectors[0].configStatus).toBe("pending_config");
      expect(connectors[0].failureCount).toBeDefined();
    });
  });
});
