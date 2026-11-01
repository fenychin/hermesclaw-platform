/**
 * skill-taxonomy 单元测试 —— 技能库四域分类（与智能体板块同口径）
 *
 * 红线：
 * - 关键词必须与 agent-taxonomy 同源（AGENT_DOMAIN_KEYWORDS），保证技能与
 *   智能体域归属一致（技能是提供给智能体使用的）
 * - 名称/分类命中权重（×2）必须高于描述（×1）：遏制描述跨域词误报
 * - 零命中一律落「行业增强」，禁止启发式臆断
 * - source=CUSTOM 一律落「我的自建」
 */
import { describe, it, expect } from "vitest";
import {
  classifySkill,
  groupSkills,
  skillFunctionalCategory,
} from "../skill-taxonomy";
import { AGENT_DOMAIN_KEYWORDS } from "../agent-taxonomy";

function skill(partial: {
  name: string;
  description?: string;
  category?: string;
  source?: "BUILTIN" | "CUSTOM" | "EXTERNAL";
}) {
  return {
    id: `skill-${partial.name}`,
    name: partial.name,
    description: partial.description ?? "",
    category: partial.category ?? "",
    source: partial.source ?? ("EXTERNAL" as const),
  };
}

describe("classifySkill · 与智能体同源关键词", () => {
  it("关键词表直接复用 agent-taxonomy 导出（单一事实源，禁止复制漂移）", () => {
    expect(AGENT_DOMAIN_KEYWORDS.marketing).toContain("开发信");
    expect(AGENT_DOMAIN_KEYWORDS.sales).toContain("询盘");
    expect(AGENT_DOMAIN_KEYWORDS.support).toContain("客服");
    expect(AGENT_DOMAIN_KEYWORDS.ops).toContain("单证");
  });

  it("外贸岗位技能按角色归域（category 角色词命中）", () => {
    expect(classifySkill(skill({ name: "inquiry-sorter", category: "ANALYSIS / foreign-trade:询盘分拣员" })).group).toBe("sales");
    expect(classifySkill(skill({ name: "quote-generator", category: "GENERATION / foreign-trade:报价代理" })).group).toBe("sales");
    expect(classifySkill(skill({ name: "competitor-analysis", category: "ANALYSIS / foreign-trade:市场研究员" })).group).toBe("marketing");
    expect(classifySkill(skill({ name: "document-parsing", category: "ANALYSIS / foreign-trade:单证员" })).group).toBe("ops");
    expect(classifySkill(skill({ name: "outreach-email", category: "GENERATION / foreign-trade:开发信撰写员" })).group).toBe("marketing");
  });

  it("名称关键词直接命中（撰写开发信 → marketing）", () => {
    expect(classifySkill(skill({ name: "撰写开发信", category: "general" })).group).toBe("marketing");
  });

  it("客户画像归营销域（与买家画像同族）", () => {
    expect(classifySkill(skill({ name: "客户画像分析", category: "上下文供给" })).group).toBe("marketing");
  });
});

describe("classifySkill · 加权计分（名称/分类 ×2 > 描述 ×1，最低归域阈值 2）", () => {
  it("名称命中压过描述的跨域词（询盘分拣员归销售而非描述词命中域）", () => {
    const result = classifySkill(
      skill({
        name: "auto-reply",
        category: "GENERATION / foreign-trade:询盘分拣员",
        description: "面向营销场景自动生成回复",
      }),
    );
    // 名称/分类 sales=2，描述 marketing=1（低于阈值 2）→ sales 胜出
    expect(result.group).toBe("sales");
  });

  it("仅描述单词命中不足以归域（遏制误报，落行业增强）", () => {
    // 描述提到"销售工作流"仅是产出去向，不应据此归销售域
    const result = classifySkill(
      skill({
        name: "企业公开情报抽取",
        category: "结构化抽取",
        description: "输出可被 CRM / 销售工作流直接消费的统一画像",
      }),
    );
    expect(result.group).toBe("enhanced");
    expect(result.domain).toBeNull();
  });

  it("两条描述命中达到阈值可归域（1+1=2）", () => {
    const result = classifySkill(
      skill({
        name: "智能文秘助手",
        category: "general",
        description: "生成营销文案与获客素材",
      }),
    );
    // 名称/分类零命中；描述：营销 +1、获客 +1 = 2 → marketing
    expect(result.group).toBe("marketing");
  });
});

describe("classifySkill · 兜底与自建", () => {
  it("零命中落行业增强并带功能子组", () => {
    const result = classifySkill(skill({ name: "知识图谱增量更新器", category: "general" }));
    expect(result.group).toBe("enhanced");
    expect(result.functionalCategory).toBe("通用能力");
  });

  it("CUSTOM 来源一律归我的自建（即使名称含域关键词）", () => {
    const result = classifySkill(
      skill({ name: "我的询盘小工具", source: "CUSTOM" }),
    );
    expect(result.group).toBe("custom");
    expect(result.domain).toBeNull();
  });
});

describe("classifySkill · 显式岗位标签优先（与智能体同协议）", () => {
  it("岗位:support 标签优先于关键词（物流词不再把查单技能误归运营域）", () => {
    const result = classifySkill(
      skill({
        name: "ft-logistics-tracking",
        category: "岗位:support / 穿透查单",
        description: "客服穿透查单：物流轨迹聚合与异常节点识别",
      }),
    );
    // 描述含「物流」(ops ×2) 与「客服」(support ×2) 平手；显式标签直接定 support
    expect(result.group).toBe("support");
    expect(result.domain).toBe("support");
  });

  it("岗位:ops 标签优先生效", () => {
    expect(
      classifySkill(skill({ name: "ft-delivery-urge", category: "岗位:ops / 交期催办" })).group,
    ).toBe("ops");
  });

  it("岗位:general 标签落行业增强并带功能子组", () => {
    const result = classifySkill(skill({ name: "工具箱", category: "岗位:general / 工具接入" }));
    expect(result.group).toBe("enhanced");
    expect(result.functionalCategory).toBe("工具接入");
  });

  it("岗位: 前缀 + 未知域视为无标签，回退关键词计分", () => {
    const result = classifySkill(
      skill({ name: "撰写开发信", category: "岗位:unknown / 文案" }),
    );
    expect(result.group).toBe("marketing");
  });
});

describe("skillFunctionalCategory · 功能子组规整", () => {
  it("内部实现词归整为用户可读标签", () => {
    expect(skillFunctionalCategory("general")).toBe("通用能力");
    expect(skillFunctionalCategory("custom:通用")).toBe("通用能力");
    expect(skillFunctionalCategory("clawhub:agents-skills-personal")).toBe("外部安装");
    expect(skillFunctionalCategory("external:notion-mcp")).toBe("外部安装");
    expect(skillFunctionalCategory("")).toBe("通用能力");
  });

  it("功能类别原样保留（任务边界/上下文供给等流水线语义）", () => {
    expect(skillFunctionalCategory("任务边界")).toBe("任务边界");
    expect(skillFunctionalCategory("上下文供给")).toBe("上下文供给");
    expect(skillFunctionalCategory("搜索引擎")).toBe("搜索引擎");
  });

  it("岗位标签格式取功能段（分区头已承载域信息）", () => {
    expect(skillFunctionalCategory("岗位:support / 穿透查单")).toBe("穿透查单");
    expect(skillFunctionalCategory("岗位:ops")).toBe("功能技能");
  });
});

describe("groupSkills · 分组结构", () => {
  it("四域 + 行业增强按功能子组聚合 + 我的自建", () => {
    const groups = groupSkills([
      skill({ name: "inquiry-sorter", category: "ANALYSIS / foreign-trade:询盘分拣员" }),
      skill({ name: "撰写开发信", category: "general" }),
      skill({ name: "战术信号分类器", category: "general" }),
      skill({ name: "创建项目空间", category: "任务边界" }),
      skill({ name: "我的工具", source: "CUSTOM" }),
    ]);

    expect(groups.domains.sales.map((s) => s.name)).toEqual(["inquiry-sorter"]);
    expect(groups.domains.marketing.map((s) => s.name)).toEqual(["撰写开发信"]);
    expect(groups.enhanced.map((g) => g.functionalCategory)).toEqual(["通用能力", "任务边界"]);
    expect(groups.custom.map((s) => s.name)).toEqual(["我的工具"]);
    expect(groups.visible).toHaveLength(5);
  });

  it("空输入返回空分组骨架（四域键恒在）", () => {
    const groups = groupSkills([]);
    expect(groups.visible).toHaveLength(0);
    expect(Object.keys(groups.domains)).toEqual(["marketing", "sales", "support", "ops"]);
    expect(groups.enhanced).toHaveLength(0);
    expect(groups.custom).toHaveLength(0);
  });
});
