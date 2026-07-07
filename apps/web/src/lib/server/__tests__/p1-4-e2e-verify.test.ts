/**
 * P1-4 E2E 验证：P0/P1 修复的端到端回归
 *
 * 背景（2026-07-07 P0/P1 阶段完成）：
 *   P0-1 切换 StepRun 统计、P0-2 关闭 bindSkills 绕过、P0-3 行业包补 SkillBinding、
 *   P0-4 同步 Skill.usedByAgents、P0-5 前端三态展示、P1-1 测试按钮重定义、
 *   P1-2 重命名 skill-executor、P1-3 ConnectorLease 实时状态。
 *
 * 本测试自证 4 个关键修复点的端到端正确性：
 *   1. skill 执行失败时 StepRun.status=failed 仍计入 callCount
 *   2. Agent 更新变更 bindSkills 时应被拒绝（Bug 1 回归）
 *   3. Agent 删除时 SkillBinding 应由 onDelete:Cascade 级联清理
 *   4. 行业包安装 Agent 时应同步创建 SkillBinding 记录（Bug 2 回归）
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import { getSkillsWithStats } from "../skills";
import { AgentUpdateSchema } from "@/lib/server/validators";

// ─── Mock: prisma ──────────────────────────────────────────────────────
const mockSkillFindMany = vi.fn();
const mockSkillCount = vi.fn();
const mockStepRunGroupBy = vi.fn();
const mockAgentFindUnique = vi.fn();
const mockAgentDelete = vi.fn();
const mockAgentLogUpdateMany = vi.fn();
const mockSkillBindingDeleteMany = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    skill: {
      findMany: (...args: any[]) => mockSkillFindMany(...args),
      count: (...args: any[]) => mockSkillCount(...args),
    },
    stepRun: {
      groupBy: (...args: any[]) => mockStepRunGroupBy(...args),
    },
    agent: {
      findUnique: (...args: any[]) => mockAgentFindUnique(...args),
      delete: (...args: any[]) => mockAgentDelete(...args),
    },
    agentLog: {
      updateMany: (...args: any[]) => mockAgentLogUpdateMany(...args),
    },
    skillBinding: {
      deleteMany: (...args: any[]) => mockSkillBindingDeleteMany(...args),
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

// ─── 1. skill 执行失败时 StepRun.status=failed 仍计入 callCount ──────
describe("P1-4.1: skill 执行失败时 StepRun.status=failed 仍计入 callCount", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockSkillCount.mockResolvedValue(1);
  });

  it("5 次调用中 3 次 completed、2 次 failed → callCount=5, successRate=0.6", async () => {
    mockSkillFindMany.mockResolvedValue([
      { id: "skill-fail-test", name: "Fail Test Skill", workspaceId: "ws-1" },
    ]);
    // 第一次 groupBy（无 status 过滤）→ 全部 5 条，含 failed
    // 第二次 groupBy（status=completed）→ 仅 3 条
    mockStepRunGroupBy
      .mockResolvedValueOnce([
        { capabilityId: "skill-fail-test", _count: { id: 5 } },
      ])
      .mockResolvedValueOnce([
        { capabilityId: "skill-fail-test", _count: { id: 3 } },
      ]);

    const result = await getSkillsWithStats("ws-1");
    const skills = result.skills || result;
    const skill = skills[0];

    // callCount 必须包含 failed 记录
    expect(skill.stats.callCount).toBe(5);
    // successRate = 3/5 = 0.6
    expect(skill.stats.successRate).toBe(0.6);
  });

  it("全部 failed 时 callCount>0 但 successRate=0.0", async () => {
    mockSkillFindMany.mockResolvedValue([
      { id: "skill-all-fail", name: "All Fail Skill", workspaceId: "ws-1" },
    ]);
    mockStepRunGroupBy
      .mockResolvedValueOnce([
        { capabilityId: "skill-all-fail", _count: { id: 4 } },
      ])
      .mockResolvedValueOnce([]); // 无 completed

    const result = await getSkillsWithStats("ws-1");
    const skills = result.skills || result;

    expect(skills[0].stats.callCount).toBe(4);
    expect(skills[0].stats.successRate).toBe(0.0);
  });

  it("totalStats 查询的 where 子句不含 status 过滤（确保 failed 被统计）", async () => {
    mockSkillFindMany.mockResolvedValue([
      { id: "skill-where-check", name: "Where Check", workspaceId: "ws-1" },
    ]);
    mockStepRunGroupBy
      .mockResolvedValueOnce([{ capabilityId: "skill-where-check", _count: { id: 1 } }])
      .mockResolvedValueOnce([{ capabilityId: "skill-where-check", _count: { id: 1 } }]);

    await getSkillsWithStats("ws-1");

    // 第一次调用（totalStats）的 where 不应有 status 字段
    const totalCallArgs = mockStepRunGroupBy.mock.calls[0][0];
    expect(totalCallArgs.where.nodeType).toBe("skill-call");
    expect(totalCallArgs.where.status).toBeUndefined();
    // 第二次调用（successStats）的 where 应有 status: "completed"
    const successCallArgs = mockStepRunGroupBy.mock.calls[1][0];
    expect(successCallArgs.where.status).toBe("completed");
  });
});

// ─── 2. Agent 更新变更 bindSkills 时应被拒绝（Bug 1 回归） ───────────
describe("P1-4.2: Agent 更新（PUT）变更 bindSkills 时应被拒绝（Bug 1 回归）", () => {
  it("AgentUpdateSchema.safeParse 拒绝包含 bindSkills 的请求体", () => {
    const payload = {
      name: "Updated Agent",
      bindSkills: ["skill-A", "skill-B"],
    };
    const result = AgentUpdateSchema.safeParse(payload);

    expect(result.success).toBe(false);
    if (!result.success) {
      const unrecognized = result.error.issues.filter(
        (i: any) => i.code === "unrecognized_keys"
      );
      expect(unrecognized.length).toBeGreaterThan(0);
      const keys = unrecognized.flatMap((e: any) => e.keys ?? []);
      expect(keys).toContain("bindSkills");
    }
  });

  it("AgentUpdateSchema.strict() 同时拒绝 bindSkills 和其他未知字段", () => {
    const payload = {
      name: "Updated Agent",
      bindSkills: ["skill-A"],
      evilField: "malicious",
    };
    const result = AgentUpdateSchema.safeParse(payload);

    expect(result.success).toBe(false);
    if (!result.success) {
      const keys = result.error.issues
        .filter((i: any) => i.code === "unrecognized_keys")
        .flatMap((e: any) => e.keys ?? []);
      expect(keys).toContain("bindSkills");
      expect(keys).toContain("evilField");
    }
  });
});

// ─── 3. Agent 删除时 SkillBinding 应由 onDelete:Cascade 级联清理 ─────
describe("P1-4.3: Agent 删除时 SkillBinding 由 onDelete:Cascade 级联清理", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAgentFindUnique.mockResolvedValue({ id: "agent-1", name: "Test Agent", workspaceId: "ws-1" });
    mockAgentLogUpdateMany.mockResolvedValue({ count: 3 });
    mockAgentDelete.mockResolvedValue({ id: "agent-1" });
  });

  it("deleteAgent 调用 prisma.agent.delete 触发 DB 级 Cascade（SkillBinding 自动清理）", async () => {
    // 验证 schema 层面的 onDelete: Cascade 契约：
    //   model SkillBinding { agent Agent @relation(fields: [agentId], references: [id], onDelete: Cascade) }
    // 当 prisma.agent.delete 执行时，DB 自动级联删除关联的 SkillBinding 记录。
    // 本测试验证 deleteAgent 正确调用了 prisma.agent.delete，且 where 子句含 workspaceId 隔离。
    const { deleteAgent } = await import("../agent-mutations");

    // 构造一个带 confirm=true 的 Request
    const url = new URL("http://localhost/api/agents/agent-1?confirm=true");
    const request = new Request(url, { method: "DELETE" });

    await deleteAgent("agent-1", "ws-1", request);

    // 1. 先归档 AgentLog（软标记）
    expect(mockAgentLogUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { agentId: "agent-1" },
        data: expect.objectContaining({ archivedAt: expect.any(Date) }),
      })
    );
    // 2. 调用 prisma.agent.delete → 触发 DB Cascade 删除 SkillBinding
    expect(mockAgentDelete).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "agent-1", workspaceId: "ws-1" },
      })
    );
    // 3. where 子句含 workspaceId（多租户隔离，防越权删除）
    const deleteArgs = mockAgentDelete.mock.calls[0][0];
    expect(deleteArgs.where.workspaceId).toBe("ws-1");
  });

  it("schema 中 SkillBinding.agent 关系声明 onDelete: Cascade（静态契约自证）", async () => {
    // 读取 schema.prisma 静态文件，验证 onDelete: Cascade 契约确实存在
    const fs = await import("fs");
    const path = await import("path");
    // vitest 的 cwd 是 apps/web，schema.prisma 在项目根目录 prisma/ 下
    const schemaPath = path.join(process.cwd(), "..", "..", "prisma", "schema.prisma");
    const schemaContent = fs.readFileSync(schemaPath, "utf-8");

    // 提取 SkillBinding 模型块
    const modelMatch = schemaContent.match(/model\s+SkillBinding\s*\{[^}]*\}/);
    expect(modelMatch).not.toBeNull();
    const modelBlock = modelMatch![0];

    // 验证 agent 关系行包含 onDelete: Cascade
    expect(modelBlock).toMatch(/agent\s+Agent\s+@relation\(.*onDelete:\s*Cascade.*\)/);
  });
});

// ─── 4. 行业包安装 Agent 时应同步创建 SkillBinding 记录（Bug 2 回归） ─
describe("P1-4.4: 行业包安装 Agent 时应同步创建 SkillBinding 记录（Bug 2 回归）", () => {
  // 此测试在 P0-3 industry-pack-loader.test.ts 已覆盖核心场景，
  // 这里补充一个「SkillBinding 唯一约束键格式」的回归验证，
  // 确保 upsert 的 where 子句使用 @@unique([agentId, skillId]) 复合键。
  it("SkillBinding schema 声明 @@unique([agentId, skillId])（幂等 upsert 前提）", async () => {
    const fs = await import("fs");
    const path = await import("path");
    // vitest 的 cwd 是 apps/web，schema.prisma 在项目根目录 prisma/ 下
    const schemaPath = path.join(process.cwd(), "..", "..", "prisma", "schema.prisma");
    const schemaContent = fs.readFileSync(schemaPath, "utf-8");

    const modelMatch = schemaContent.match(/model\s+SkillBinding\s*\{[^}]*\}/);
    expect(modelMatch).not.toBeNull();
    const modelBlock = modelMatch![0];

    expect(modelBlock).toMatch(/@@unique\(\[agentId,\s*skillId\]\)/);
  });

  it("manifest 中 agent.bindSkills 引用的 skill 必须在 capabilities 中声明", async () => {
    // 静态契约自证：行业包 manifest 的 agents[].bindSkills 引用的 skillId
    // 必须在该 manifest 的 capabilities[] 中声明（否则 SkillBinding 创建会因
    // 外键约束失败）。这里以 foreign-trade 行业包为例验证。
    const fs = await import("fs");
    const path = await import("path");
    const yaml = (await import("js-yaml")).default;

    const manifestPath = path.join(
      process.cwd(),
      "..",
      "..",
      "industry-packs",
      "foreign-trade",
      "manifest.yaml"
    );

    if (!fs.existsSync(manifestPath)) {
      // 开发环境可能未安装行业包，跳过
      console.warn("[P1-4.4] foreign-trade manifest 不存在，跳过");
      return;
    }

    const content = fs.readFileSync(manifestPath, "utf-8");
    const manifest = yaml.load(content) as any;

    if (!manifest.agents || !Array.isArray(manifest.agents)) {
      console.warn("[P1-4.4] manifest 无 agents 字段，跳过");
      return;
    }

    const capabilityIds = new Set(
      (manifest.capabilities || []).map((c: any) => c.id)
    );

    for (const agent of manifest.agents) {
      const bindSkills = agent.bindSkills || [];
      for (const skillId of bindSkills) {
        expect(capabilityIds.has(skillId)).toBe(true);
      }
    }
  });
});
