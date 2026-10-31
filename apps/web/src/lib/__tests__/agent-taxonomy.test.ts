import { describe, it, expect } from "vitest";
import {
  classifyAgent,
  groupAgents,
  deriveShortName,
  formatAgentMentionLabel,
  AGENT_POSITION_TAG_PREFIX,
} from "../agent-taxonomy";
import type { TaxonomyAgentInput } from "../agent-taxonomy";

const INSTALLED = new Set(["foreign-trade"]);

function packAgent(overrides: Partial<TaxonomyAgentInput> = {}): TaxonomyAgentInput {
  return {
    id: "ws:agent-001",
    name: "Leon",
    role: "外贸增长黑客",
    source: "pack",
    industryId: "foreign-trade",
    templateId: "agent-001",
    category: ["售前", "外贸写作", `${AGENT_POSITION_TAG_PREFIX}marketing`],
    ...overrides,
  };
}

describe("classifyAgent · 可见性铁律", () => {
  it("demo 演示数据不可见（不出现与行业无关的智能体）", () => {
    expect(
      classifyAgent(
        { id: "1", name: "Demo", source: "demo", category: [] },
        INSTALLED,
      ),
    ).toBeNull();
  });

  it("未安装行业的其他包智能体不可见", () => {
    expect(
      classifyAgent(
        packAgent({ industryId: "industry-intelligence-v2" }),
        INSTALLED,
      ),
    ).toBeNull();
  });

  it("缺 industryId 的 pack 智能体不可见（防御）", () => {
    expect(classifyAgent(packAgent({ industryId: null }), INSTALLED)).toBeNull();
  });

  it("已安装包的数字员工可见且归域", () => {
    const c = classifyAgent(packAgent(), INSTALLED);
    expect(c).not.toBeNull();
    expect(c!.group).toBe("marketing");
    expect(c!.domain).toBe("marketing");
    expect(c!.tier).toBe("sub");
    expect(c!.packId).toBe("foreign-trade");
  });
});

describe("classifyAgent · 域归属判定优先级", () => {
  it("显式 岗位: 标签优先（general → 行业增强）", () => {
    const c = classifyAgent(
      packAgent({
        name: "Victor",
        role: "跨境法务合规官",
        category: ["售中", "合规审查", `${AGENT_POSITION_TAG_PREFIX}general`],
      }),
      INSTALLED,
    )!;
    expect(c.group).toBe("enhanced");
    expect(c.domain).toBeNull();
    expect(c.enhanced).toBe(true);
  });

  it("无标签存量数据走关键词计分兜底", () => {
    const c = classifyAgent(
      packAgent({
        category: ["售中", "外贸报价", "定价策略", "成本核算"],
      }),
      INSTALLED,
    )!;
    expect(c.domain).toBe("sales");
  });

  it("关键词无命中的包员工落到行业增强区", () => {
    const c = classifyAgent(
      packAgent({
        name: "Taylor",
        role: "专项事务协调员",
        category: ["特殊岗位"],
      }),
      INSTALLED,
    )!;
    expect(c.group).toBe("enhanced");
  });

  it("编队主 Agent 按 templateId 判层与归域", () => {
    const c = classifyAgent(
      {
        id: "2",
        name: "营销 Agent",
        role: "流量捕手与内容工厂",
        source: "fleet",
        templateId: "fleet-main-marketing",
        category: ["售前", "fleet-main"],
      },
      INSTALLED,
    )!;
    expect(c.tier).toBe("main");
    expect(c.domain).toBe("marketing");
    expect(c.enhanced).toBe(false);
  });

  it("通用岗位编队主 Agent（HR/财务/知识总监）归行业增强", () => {
    for (const templateId of ["fleet-main-hr", "fleet-main-finance", "fleet-main-kb-chief"]) {
      const c = classifyAgent(
        { id: templateId, name: "X", source: "fleet", templateId, category: ["通用", "fleet-main"] },
        INSTALLED,
      )!;
      expect(c.group).toBe("enhanced");
      expect(c.tier).toBe("main");
    }
  });

  it("编队子 Agent 按模板 key 前缀归域（hr/fin/kb → 行业增强）", () => {
    const domainOf = (templateId: string) =>
      classifyAgent(
        { id: templateId, name: "X", source: "fleet", templateId, category: ["fleet-sub"] },
        INSTALLED,
      )!;
    expect(domainOf("fleet-sub-mkt-radar").domain).toBe("marketing");
    expect(domainOf("fleet-sub-sal-quote").domain).toBe("sales");
    expect(domainOf("fleet-sub-sup-lookup").domain).toBe("support");
    expect(domainOf("fleet-sub-ops-urge").domain).toBe("ops");
    expect(domainOf("fleet-sub-hr-cv").group).toBe("enhanced");
    expect(domainOf("fleet-sub-kb-source").group).toBe("enhanced");
  });

  it("用户自建智能体归 custom 分组（用户资产保留）", () => {
    const c = classifyAgent(
      { id: "3", name: "我的助手", source: "custom", category: [] },
      INSTALLED,
    )!;
    expect(c.group).toBe("custom");
    expect(c.domain).toBeNull();
  });

  it("category 兼容 JSON 字符串形态（Prisma 原始列）", () => {
    const c = classifyAgent(
      packAgent({ category: JSON.stringify([`${AGENT_POSITION_TAG_PREFIX}ops`]) }),
      INSTALLED,
    )!;
    expect(c.domain).toBe("ops");
  });
});

describe("groupAgents · 四域分组", () => {
  it("主 Agent 统筹 + 子 Agent 各司其职；enhanced/custom 分区", () => {
    const agents: TaxonomyAgentInput[] = [
      {
        id: "main-mkt",
        name: "营销 Agent",
        source: "fleet",
        templateId: "fleet-main-marketing",
        category: ["fleet-main"],
      },
      packAgent(),
      packAgent({
        id: "ws:agent-008",
        name: "Nina",
        role: "客户成功经理",
        templateId: "agent-008",
        category: ["售后", `${AGENT_POSITION_TAG_PREFIX}support`],
      }),
      {
        id: "main-hr",
        name: "HR Agent",
        source: "fleet",
        templateId: "fleet-main-hr",
        category: ["通用", "fleet-main"],
      },
      { id: "custom-1", name: "我的助手", source: "custom", category: [] },
      { id: "demo-1", name: "演示", source: "demo", category: [] },
    ];
    const groups = groupAgents(agents, ["foreign-trade"]);

    expect(groups.domains.marketing.main?.id).toBe("main-mkt");
    expect(groups.domains.marketing.subs.map((a) => a.id)).toEqual(["ws:agent-001"]);
    expect(groups.domains.sales.main).toBeNull();
    expect(groups.domains.support.subs.map((a) => a.id)).toEqual(["ws:agent-008"]);
    // 通用岗位主 Agent 排行业增强区前列
    expect(groups.enhanced[0]?.id).toBe("main-hr");
    expect(groups.custom.map((a) => a.id)).toEqual(["custom-1"]);
    // demo 被过滤，不进入任何分区
    expect(groups.visible.map((a) => a.id)).not.toContain("demo-1");
  });
});

describe("简短中英文名称", () => {
  it("行业包员工：en=拉丁主名，zh=中文岗位", () => {
    expect(deriveShortName({ name: "Leon", role: "外贸增长黑客" })).toEqual({
      en: "Leon",
      zh: "外贸增长黑客",
    });
  });

  it("中文主名的编队主 Agent 无英文短名、zh 不回显口号", () => {
    expect(deriveShortName({ name: "营销 Agent", role: "流量捕手与内容工厂" })).toEqual({
      en: "",
      zh: "流量捕手与内容工厂",
    });
  });

  it("@提及标签：英文名 + 简短中文岗位", () => {
    expect(formatAgentMentionLabel({ name: "Leon", role: "外贸增长黑客" })).toBe(
      "Leon 外贸增长黑客",
    );
  });

  it("@提及标签：中文岗位超长时不拼接（输入框前缀保持简短）", () => {
    expect(
      formatAgentMentionLabel({ name: "营销 Agent", role: "流量捕手与内容工厂" }),
    ).toBe("营销 Agent");
  });
});
