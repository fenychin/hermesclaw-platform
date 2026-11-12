/**
 * 标准编队服务测试（lib/server/fleet-service）
 *
 * 长期红线：
 * - 部署幂等：确定性 ID（${workspaceId}:fleet-*）缺啥补啥，二次部署 0 新建
 * - 6+X 复用：先部署 4+X 再部署 6+X 时，核心 4 主必须复用（不重建）
 * - 子 Agent 必须携带 parentAgentId（主/子层级是套餐编队的核心结构）
 * - 审计二阶段：FLEET_DEPLOYED 先 pending 后 success
 * - 技能/连接器未安装时降级跳过，不阻断部署（§9.4 降级路径约定）
 * - 七维对齐（2026-10-17 审查修复）：新建 Agent 必须写全
 *   记忆权限 read-write / harnessVersion 1.0.0 / 插件外挂 / harnessConfig / 连接器 / 自动化等级；
 *   存量裸记录（历史部署）重部署时按缺失字段回填，不覆盖用户自定义内容；
 *   部署/回填动作必须留 provision 运行日志（AgentLog）。
 * - 技能绑定存量回填（2026-11-12 长期红线）：历史编队因「部署早于行业包安装 /
 *   早于双写修复」导致 bindSkills='[]' 且 SkillBinding 0 行（详情页「已绑定技能(0)」假象），
 *   重部署回填必须补写 —— bindSkills JSON 并集（保留用户自加项）+ SkillBinding 表补行，
 *   修复后再次部署必须纯复用（幂等，不重复补写）。
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

// ── Mock：prisma（内存 Map 存储）────────────────────────────────

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 内存 Map 模拟 Prisma 记录，字段形态宽松
const agentStore = new Map<string, Record<string, any>>();
const skillBindingStore = new Map<string, Record<string, unknown>>();
const agentLogStore: Array<Record<string, unknown>> = [];
/** 模拟已安装的行业包技能：slug → scoped id */
const installedPackSkills = new Map<string, string>();
/** 模拟已安装的行业包连接器：slug → scoped id */
const installedPackConnectors = new Map<string, string>();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    agent: {
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) =>
        agentStore.get(where.id) ?? null,
      ),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> & { id: string } }) => {
        agentStore.set(data.id, data);
        return data;
      }),
      findMany: vi.fn(async ({ where }: { where: { source?: string } }) =>
        [...agentStore.values()].filter(
          (a) => !where?.source || a.source === where.source,
        ),
      ),
      update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => {
        const existing = agentStore.get(where.id);
        const merged = { ...existing, ...data };
        agentStore.set(where.id, merged);
        return merged;
      }),
    },
    skill: {
      findMany: vi.fn(async () =>
        [...installedPackSkills.entries()].map(([slug, id]) => ({ id, slug })),
      ),
    },
    connector: {
      findMany: vi.fn(async () =>
        [...installedPackConnectors.entries()].map(([slug, id]) => ({ id, slug })),
      ),
    },
    skillBinding: {
      findMany: vi.fn(async ({ where }: { where: { agentId: string; skillId?: { in: string[] } } }) =>
        [...skillBindingStore.values()].filter(
          (b) =>
            b.agentId === where.agentId &&
            (!where.skillId?.in || where.skillId.in.includes(String(b.skillId))),
        ),
      ),
      upsert: vi.fn(async ({ where, create }: { where: { agentId_skillId: { agentId: string; skillId: string } }; create: Record<string, unknown> }) => {
        const key = `${where.agentId_skillId.agentId}::${where.agentId_skillId.skillId}`;
        if (!skillBindingStore.has(key)) skillBindingStore.set(key, create);
        return create;
      }),
    },
    agentLog: {
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        agentLogStore.push(data);
        return data;
      }),
    },
    compassProposal: {
      findFirst: vi.fn(async () => proposalRow),
    },
  },
}));

// ── Mock：审计（捕获二阶段调用）────────────────────────────────

const auditCalls: Array<{ phase: "create" | "update"; status?: string; action?: string }> = [];

vi.mock("@/lib/server/audit", () => ({
  createAuditEntry: vi.fn(async (input: { action: string }) => {
    auditCalls.push({ phase: "create", action: input.action });
    return { auditId: "audit-test-1", ok: true };
  }),
  updateAuditEntry: vi.fn(async (input: { status: string }) => {
    auditCalls.push({ phase: "update", status: input.status });
    return { ok: true };
  }),
  actorFromSession: vi.fn(async () => "tester@hermesclaw.ai"),
}));

// ── 被测模块（在 mock 生效后 import）────────────────────────────

import { deployFleet } from "@/lib/server/fleet-service";
import { AuditAction } from "@orrix/agent-os/event-contracts";

const WORKSPACE = "ws-fleet-test";

/** 最新诊断提案行（getFleetOverview 消费），默认无 */
let proposalRow: Record<string, unknown> | null = null;

beforeEach(() => {
  agentStore.clear();
  skillBindingStore.clear();
  agentLogStore.length = 0;
  installedPackSkills.clear();
  installedPackConnectors.clear();
  auditCalls.length = 0;
  proposalRow = null;
  // 默认安装全套外贸包技能（slug 与行业包 manifest directory.skills 一致）
  for (const slug of [
    "write-development-letter",
    "generate-quotation",
    "inquiry-grade",
    "dev-letter",
    "quote-gen",
    "customer-profile",
    "project-space",
    "agent-dispatch",
    "result-first-delivery",
    "website-discovery",
    "company-intelligence",
    "social-footprint",
  ]) {
    installedPackSkills.set(slug, `${WORKSPACE}:skill-${slug}`);
  }
  // 默认安装全套外贸包连接器（scoped id = ${WORKSPACE}:${slug}，slug 自带 conn- 前缀）
  for (const slug of [
    "conn-crm", "conn-email", "conn-customs-data", "conn-crm-customer",
    "conn-customs-analytics", "conn-whatsapp", "conn-email-blast",
    "conn-price-calculator", "conn-logistics-tracker", "conn-erp-factory",
  ]) {
    installedPackConnectors.set(slug, `${WORKSPACE}:${slug}`);
  }
});

describe("deployFleet · 套餐编队部署", () => {
  it("growth_4x：一次部署 4 主 + 20 子，子 Agent 全部挂 parentAgentId", async () => {
    const result = await deployFleet({
      workspaceId: WORKSPACE,
      packageMode: "growth_4x",
      requestedBy: "tester@hermesclaw.ai",
    });

    expect(result.createdMainCount).toBe(4);
    expect(result.createdSubCount).toBe(20);
    expect(result.reusedCount).toBe(0);

    const subs = [...agentStore.values()].filter((a) => a.parentAgentId);
    expect(subs).toHaveLength(20);
    for (const sub of subs) {
      expect(String(sub.parentAgentId)).toMatch(new RegExp(`^${WORKSPACE}:fleet-main-`));
      expect(sub.source).toBe("fleet");
    }
    const mains = [...agentStore.values()].filter((a) => !a.parentAgentId);
    expect(mains).toHaveLength(4);
  });

  it("长期红线：七维配置完全对齐 —— 新建 Agent 写全记忆权限/版本/外挂/Harness/连接器/等级", async () => {
    await deployFleet({ workspaceId: WORKSPACE, packageMode: "growth_4x", requestedBy: "t", industryId: "foreign-trade" });

    const marketing = agentStore.get(`${WORKSPACE}:fleet-main-marketing`)!;
    // ④ 记忆权限 read-write（包模板标准）
    expect(marketing.memoryPermission).toBe("read-write");
    // ⑥ Harness 版本（无 v 前缀）+ Phase2 运行时配置
    expect(marketing.harnessVersion).toBe("1.0.0");
    const harnessConfig = JSON.parse(String(marketing.harnessConfigJson));
    expect(harnessConfig.currentVersion).toBe("1.0.0");
    expect(harnessConfig.evolutionEnabled).toBe(true);
    expect(harnessConfig.maxAutoLevelUpgrade).toBe("L3");
    // ③ 插件外挂声明（Phase1 精品化列）
    const hooks = JSON.parse(String(marketing.externalPluginHooks));
    expect(hooks.length).toBeGreaterThanOrEqual(1);
    expect(hooks[0].pluginType).toBe("search");
    // ⑦ 主 Agent L3
    expect(marketing.automationLevel).toBe("L3");
    // ② 连接器绑定（已安装的包连接器）
    expect(JSON.parse(String(marketing.bindConnectors))).toContain(`${WORKSPACE}:conn-email-blast`);
    // ① 技能绑定 scoped 形态
    expect(JSON.parse(String(marketing.bindSkills))).toContain(`${WORKSPACE}:skill-agent-dispatch`);
    // 行业归属
    expect(marketing.industryId).toBe("foreign-trade");

    // 子 Agent：L2 + 自身外挂声明 + parentAgentId
    const radar = agentStore.get(`${WORKSPACE}:fleet-sub-mkt-radar`)!;
    expect(radar.automationLevel).toBe("L2");
    expect(radar.memoryPermission).toBe("read-write");
    expect(JSON.parse(String(radar.externalPluginHooks))[0].id).toBe("fleet-mkt-radar-trend");
    expect(JSON.parse(String(radar.bindConnectors))).toContain(`${WORKSPACE}:conn-customs-analytics`);
  });

  it("⑤ 运行日志：每个新建 Agent 留一条部署 provision 日志", async () => {
    await deployFleet({ workspaceId: WORKSPACE, packageMode: "growth_4x", requestedBy: "t" });
    expect(agentLogStore).toHaveLength(24);
    for (const log of agentLogStore) {
      expect(log.workspaceId).toBe(WORKSPACE);
      expect(log.source).toBe("agent");
      expect(log.status).toBe("success");
      expect(String(log.taskName)).toContain("部署就位");
    }
  });

  it("长期红线：存量裸记录（历史部署）重部署时按缺失字段回填，不覆盖用户自定义", async () => {
    // 模拟历史裸记录：schema 默认值、外挂/Harness 空、连接器空，但用户自加了 1 个连接器
    agentStore.set(`${WORKSPACE}:fleet-main-kb-chief`, {
      id: `${WORKSPACE}:fleet-main-kb-chief`,
      workspaceId: WORKSPACE,
      name: "知识基建总监",
      source: "fleet",
      status: "active",
      memoryPermission: "read",
      harnessVersion: "v1.0.0",
      automationLevel: "L2",
      bindConnectors: JSON.stringify(["user-custom-conn"]),
      bindSkills: "[]",
      externalPluginHooks: null,
      harnessConfigJson: null,
      industryId: null,
    });

    const result = await deployFleet({
      workspaceId: WORKSPACE,
      packageMode: "knowledge_infra",
      requestedBy: "t",
      industryId: "foreign-trade",
    });

    // 主 Agent 走回填（不重建），5 个流水线子新建
    expect(result.createdMainCount).toBe(0);
    expect(result.createdSubCount).toBe(5);
    expect(result.backfilledCount).toBe(1);

    const chief = agentStore.get(`${WORKSPACE}:fleet-main-kb-chief`)!;
    expect(chief.memoryPermission).toBe("read-write");
    expect(chief.harnessVersion).toBe("1.0.0");
    expect(chief.automationLevel).toBe("L3");
    expect(chief.industryId).toBe("foreign-trade");
    expect(JSON.parse(String(chief.externalPluginHooks))[0].id).toBe("fleet-kb-vector");
    expect(JSON.parse(String(chief.harnessConfigJson)).evolutionEnabled).toBe(true);
    // 用户自加连接器保留（并集，不删除）
    expect(JSON.parse(String(chief.bindConnectors))).toContain("user-custom-conn");

    // 回填动作也留 provision 日志
    const backfillLogs = agentLogStore.filter((l) => String(l.taskName).includes("配置对齐"));
    expect(backfillLogs).toHaveLength(1);

    // 配置已达标的记录再次部署 → 纯复用，不再回填
    const again = await deployFleet({ workspaceId: WORKSPACE, packageMode: "knowledge_infra", requestedBy: "t" });
    expect(again.backfilledCount).toBe(0);
    expect(again.reusedCount).toBe(6);
  });

  it("长期红线：存量编队技能绑定缺口重部署补写 —— bindSkills 并集 + SkillBinding 表补行（修复已绑定技能(0)）", async () => {
    // 模拟生产缺口：编队部署早于行业包安装（或早于双写修复），
    // 营销主已带用户自加技能，但标准声明技能 bindSkills 缺失、SkillBinding 表 0 行；
    // 子 Agent mkt-radar（声明 company-intelligence）同为空绑定。
    agentStore.set(`${WORKSPACE}:fleet-main-marketing`, {
      id: `${WORKSPACE}:fleet-main-marketing`,
      workspaceId: WORKSPACE,
      name: "营销 Agent",
      source: "fleet",
      status: "active",
      memoryPermission: "read-write",
      harnessVersion: "1.0.0",
      automationLevel: "L3",
      bindConnectors: JSON.stringify(["user-custom-conn"]),
      bindSkills: JSON.stringify(["user-custom-skill"]),
      externalPluginHooks: null,
      harnessConfigJson: null,
      industryId: "foreign-trade",
    });
    agentStore.set(`${WORKSPACE}:fleet-sub-mkt-radar`, {
      id: `${WORKSPACE}:fleet-sub-mkt-radar`,
      workspaceId: WORKSPACE,
      name: "商机雷达官",
      source: "fleet",
      status: "active",
      memoryPermission: "read-write",
      harnessVersion: "1.0.0",
      automationLevel: "L2",
      bindConnectors: "[]",
      bindSkills: "[]",
      externalPluginHooks: null,
      harnessConfigJson: null,
      industryId: "foreign-trade",
    });
    // 销售主：用户经提案审批「移除」了标准技能 inquiry-grade（落盘后 JSON 无此项、行置 rejected）——
    // 回填必须尊重审批链裁决，不得复活该绑定（agent-dispatch 仍为缺口需补绑）
    agentStore.set(`${WORKSPACE}:fleet-main-sales`, {
      id: `${WORKSPACE}:fleet-main-sales`,
      workspaceId: WORKSPACE,
      name: "销售 Agent",
      source: "fleet",
      status: "active",
      memoryPermission: "read-write",
      harnessVersion: "1.0.0",
      automationLevel: "L3",
      bindConnectors: "[]",
      bindSkills: JSON.stringify(["user-custom-skill"]),
      externalPluginHooks: null,
      harnessConfigJson: null,
      industryId: "foreign-trade",
    });
    skillBindingStore.set(
      `${WORKSPACE}:fleet-main-sales::${WORKSPACE}:skill-inquiry-grade`,
      {
        workspaceId: WORKSPACE,
        agentId: `${WORKSPACE}:fleet-main-sales`,
        skillId: `${WORKSPACE}:skill-inquiry-grade`,
        approvalStatus: "rejected",
      },
    );

    const result = await deployFleet({
      workspaceId: WORKSPACE,
      packageMode: "growth_4x",
      requestedBy: "t",
      industryId: "foreign-trade",
    });

    // 营销主 + 雷达子 + 销售主走回填（不重建），其余 2 主 + 19 子新建
    expect(result.createdMainCount).toBe(2);
    expect(result.createdSubCount).toBe(19);
    expect(result.backfilledCount).toBe(3);
    expect(result.boundSkillCount).toBeGreaterThanOrEqual(2);

    // 营销主：标准声明技能补绑（scoped 形态，与 /brain/skills 技能库同源）
    const marketing = agentStore.get(`${WORKSPACE}:fleet-main-marketing`)!;
    const marketingSkills = JSON.parse(String(marketing.bindSkills));
    expect(marketingSkills).toContain(`${WORKSPACE}:skill-agent-dispatch`);
    // 用户自加技能保留（并集，不删除）
    expect(marketingSkills).toContain("user-custom-skill");
    // SkillBinding 表补行（bindSkills JSON + 绑定表双写闭环）
    expect(skillBindingStore.has(`${marketing.id}::${WORKSPACE}:skill-agent-dispatch`)).toBe(true);

    // 子 Agent 同缺口同修复
    const radar = agentStore.get(`${WORKSPACE}:fleet-sub-mkt-radar`)!;
    expect(JSON.parse(String(radar.bindSkills))).toContain(`${WORKSPACE}:skill-company-intelligence`);
    expect(skillBindingStore.has(`${radar.id}::${WORKSPACE}:skill-company-intelligence`)).toBe(true);

    // 长期红线：审批链保护 —— 销售主被用户审批移除的 inquiry-grade 不复活，
    // 仍缺口的 agent-dispatch 照常补绑
    const sales = agentStore.get(`${WORKSPACE}:fleet-main-sales`)!;
    const salesSkills = JSON.parse(String(sales.bindSkills));
    expect(salesSkills).not.toContain(`${WORKSPACE}:skill-inquiry-grade`);
    expect(salesSkills).toContain(`${WORKSPACE}:skill-agent-dispatch`);
    expect(
      skillBindingStore.get(`${sales.id}::${WORKSPACE}:skill-inquiry-grade`)?.approvalStatus,
    ).toBe("rejected");
    expect(skillBindingStore.has(`${sales.id}::${WORKSPACE}:skill-agent-dispatch`)).toBe(true);

    // 修复后再次部署 → 配置达标纯复用，绑定行不重复补写（幂等）
    agentLogStore.length = 0;
    const again = await deployFleet({ workspaceId: WORKSPACE, packageMode: "growth_4x", requestedBy: "t" });
    expect(again.backfilledCount).toBe(0);
    expect(again.reusedCount).toBe(24);
    expect(again.boundSkillCount).toBe(0);
    expect(agentLogStore).toHaveLength(0);
    // 二次部署后被否决绑定依然不复活
    const salesAgain = JSON.parse(String(agentStore.get(`${WORKSPACE}:fleet-main-sales`)!.bindSkills));
    expect(salesAgain).not.toContain(`${WORKSPACE}:skill-inquiry-grade`);
  });

  it("幂等：二次部署同套餐 0 新建、全复用、日志不重复写", async () => {
    await deployFleet({ workspaceId: WORKSPACE, packageMode: "growth_4x", requestedBy: "t" });
    agentLogStore.length = 0;
    const second = await deployFleet({ workspaceId: WORKSPACE, packageMode: "growth_4x", requestedBy: "t" });
    expect(second.createdMainCount).toBe(0);
    expect(second.createdSubCount).toBe(0);
    expect(second.backfilledCount).toBe(0);
    expect(second.reusedCount).toBe(24);
    expect(agentLogStore).toHaveLength(0);
    expect(agentStore.size).toBe(24);
  });

  it("长期红线：6+X 复用已部署的 4+X 核心 4 主，仅新增 HR/财务编队", async () => {
    await deployFleet({ workspaceId: WORKSPACE, packageMode: "growth_4x", requestedBy: "t" });
    const upgraded = await deployFleet({ workspaceId: WORKSPACE, packageMode: "enterprise_6x", requestedBy: "t" });

    expect(upgraded.createdMainCount).toBe(2); // hr + finance
    expect(upgraded.createdSubCount).toBe(8); // 4 + 4
    expect(upgraded.reusedCount).toBe(24); // 核心 4 主 + 20 子（配置达标，纯复用）
    expect(agentStore.size).toBe(34); // 24 + 10
  });

  it("技能/连接器绑定：已安装解析为 scoped id 并双写；未安装降级跳过不阻断", async () => {
    installedPackSkills.delete("customer-profile");
    installedPackConnectors.delete("conn-email-blast");
    const result = await deployFleet({ workspaceId: WORKSPACE, packageMode: "growth_4x", requestedBy: "t" });

    expect(result.skippedSkillSlugs).toContain("customer-profile");
    expect(result.skippedConnectorSlugs).toContain("conn-email-blast");
    expect(result.boundSkillCount).toBeGreaterThan(0);
    expect(result.boundConnectorCount).toBeGreaterThan(0);
    expect(skillBindingStore.size).toBe(result.boundSkillCount);

    // 未安装连接器不影响 Agent 创建
    expect(result.createdSubCount).toBe(20);
    const marketing = agentStore.get(`${WORKSPACE}:fleet-main-marketing`)!;
    expect(JSON.parse(String(marketing.bindConnectors))).not.toContain(`${WORKSPACE}:conn-email-blast`);
  });

  it("审计二阶段：FLEET_DEPLOYED 先 pending 后 success", async () => {
    await deployFleet({ workspaceId: WORKSPACE, packageMode: "growth_4x", requestedBy: "t" });
    expect(auditCalls[0]).toMatchObject({ phase: "create", action: AuditAction.FLEET_DEPLOYED });
    expect(auditCalls[1]).toMatchObject({ phase: "update", status: "success" });
  });

  it("部署失败时审计落 failed（skillBinding 抛错场景）", async () => {
    const { prisma } = await import("@/lib/prisma");
    (prisma.skillBinding.upsert as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error("db down"),
    );
    // growth_4x 首个主 Agent（营销）即带 agent-dispatch 绑定，会立刻触发 upsert 拒绝
    await expect(
      deployFleet({ workspaceId: WORKSPACE, packageMode: "growth_4x", requestedBy: "t" }),
    ).rejects.toThrow("db down");
    expect(auditCalls[1]).toMatchObject({ phase: "update", status: "failed" });
  });
});

// ── 打样定制（以诊断罗盘行业诊断为蓝本，2026-10-19）──────────────

describe("deployFleet · 打样定制层（诊断罗盘蓝本）", () => {
  const HK_PROPOSAL = {
    id: "cp-hk-pilot",
    title: "香港悦容医美集团 · 🇭🇰 中国香港 · 4+X 业务增长标准包",
    industryId: "hk-medical-aesthetic",
  };

  it("命中打样预设：4 主 20 子全部带行业定制（industryId / 场景锚点 / canDo / 合规红线）", async () => {
    proposalRow = HK_PROPOSAL;
    const result = await deployFleet({ workspaceId: WORKSPACE, packageMode: "growth_4x", requestedBy: "t" });
    expect(result.createdMainCount).toBe(4);
    expect(result.createdSubCount).toBe(20);

    const marketing = agentStore.get(`${WORKSPACE}:fleet-main-marketing`)!;
    // 行业归属落列
    expect(marketing.industryId).toBe("hk-medical-aesthetic");
    // 描述追加打样场景锚点
    expect(String(marketing.description)).toContain("香港悦容医美集团打样：IG/小红书获客矩阵");
    // canDo 追加场景任务（含守护参数）
    const mktCanDo = JSON.parse(String(marketing.canDo));
    expect(mktCanDo.some((s: string) => s.includes("日预算熔断 HK$2,000"))).toBe(true);
    // cannotDo 追加合规红线（strict_medical）
    const mktCannotDo = JSON.parse(String(marketing.cannotDo));
    expect(mktCannotDo.some((s: string) => s.includes("医疗功效承诺"))).toBe(true);

    const sales = agentStore.get(`${WORKSPACE}:fleet-main-sales`)!;
    const salesCanDo = JSON.parse(String(sales.canDo));
    expect(salesCanDo.some((s: string) => s.includes("85 折底线"))).toBe(true);

    // 子 Agent：定金锁客官带 PayMe/FPS 打样外挂（与标准定义按 id 并集）
    const deposit = agentStore.get(`${WORKSPACE}:fleet-sub-sal-deposit`)!;
    const hooks = JSON.parse(String(deposit.externalPluginHooks));
    expect(hooks.some((h: { id: string }) => h.id === "fleet-pilot-hk-payme")).toBe(true);
    expect(deposit.industryId).toBe("hk-medical-aesthetic");
    expect(String(deposit.description)).toContain("HK$200 定金 + PayMe/FPS 水单核验");

    // 审计记录打样来源
    expect(auditCalls[1]).toMatchObject({ phase: "update", status: "success" });
  });

  it("未登记行业：按通用定义部署（零回归，不追加打样内容）", async () => {
    proposalRow = { id: "cp-other", title: "其他行业诊断", industryId: "hk-fnb-group" };
    await deployFleet({ workspaceId: WORKSPACE, packageMode: "growth_4x", requestedBy: "t" });
    const marketing = agentStore.get(`${WORKSPACE}:fleet-main-marketing`)!;
    expect(String(marketing.description)).not.toContain("打样");
    expect(JSON.parse(String(marketing.canDo)).some((s: string) => s.includes("日预算熔断"))).toBe(false);
  });

  it("幂等重部署：打样锚点与场景任务不重复追加（回填路径）", async () => {
    proposalRow = HK_PROPOSAL;
    await deployFleet({ workspaceId: WORKSPACE, packageMode: "growth_4x", requestedBy: "t" });
    const second = await deployFleet({ workspaceId: WORKSPACE, packageMode: "growth_4x", requestedBy: "t" });
    // 全部复用或仅配置补齐，无新建
    expect(second.createdMainCount).toBe(0);
    expect(second.createdSubCount).toBe(0);

    const marketing = agentStore.get(`${WORKSPACE}:fleet-main-marketing`)!;
    const desc = String(marketing.description);
    expect(desc.split("香港悦容医美集团打样").length - 1).toBe(1);
    const canDo = JSON.parse(String(marketing.canDo)) as string[];
    expect(canDo.filter((s) => s.includes("日预算熔断 HK$2,000")).length).toBe(1);

    const deposit = agentStore.get(`${WORKSPACE}:fleet-sub-sal-deposit`)!;
    const hooks = JSON.parse(String(deposit.externalPluginHooks)) as Array<{ id: string }>;
    expect(hooks.filter((h) => h.id === "fleet-pilot-hk-payme").length).toBe(1);
  });
});

describe("deployFleet · 显式打样选择（pilotId 优先于工作区诊断）", () => {
  it("工作区最新诊断为未登记行业时，显式 pilotId 仍按指定蓝本打样", async () => {
    // 工作区最新诊断是律所（industryId 空，未登记）→ 自动匹配不命中
    proposalRow = { id: "cp-legal", title: "Thames Legal LLP · 6+X", industryId: "" };
    const result = await deployFleet({
      workspaceId: WORKSPACE,
      packageMode: "growth_4x",
      requestedBy: "t",
      pilotId: "hk-medical-aesthetic",
    });
    expect(result.createdMainCount).toBe(4);
    expect(result.createdSubCount).toBe(20);

    const marketing = agentStore.get(`${WORKSPACE}:fleet-main-marketing`)!;
    expect(marketing.industryId).toBe("hk-medical-aesthetic");
    expect(String(marketing.description)).toContain("香港悦容医美集团打样");
  });

  it("打样命中时回填路径强制对齐打样行业（存量行业漂移修正）", async () => {
    proposalRow = { id: "cp-legal", title: "Thames Legal LLP · 6+X", industryId: "" };
    await deployFleet({ workspaceId: WORKSPACE, packageMode: "growth_4x", requestedBy: "t" });
    // 模拟存量行业漂移（如曾按工作区默认行业部署）
    const { prisma } = await import("@/lib/prisma");
    await prisma.agent.update({
      where: { id: `${WORKSPACE}:fleet-main-marketing` },
      data: { industryId: "industry-intelligence-v2" },
    });
    const second = await deployFleet({
      workspaceId: WORKSPACE,
      packageMode: "growth_4x",
      requestedBy: "t",
      pilotId: "hk-medical-aesthetic",
    });
    expect(second.createdMainCount).toBe(0);
    const marketing = agentStore.get(`${WORKSPACE}:fleet-main-marketing`)!;
    expect(marketing.industryId).toBe("hk-medical-aesthetic");
  });
});
