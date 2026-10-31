/**
 * 技能分类层（Skill Taxonomy）—— 与智能体板块同一套四域口径
 *
 * 编排口径（2026-10-30 技能库分类对齐）：
 *   技能（SKILL）是提供给智能体使用的，因此技能库 /brain/skills 的分区必须
 *   与智能体板块 /brain/agents 一致：{营销、销售、客服、运营} 四域 +
 *   「行业增强 · 提效辅助」（无法精准归域的按功能类别分子组）+
 *   「我的自建」（用户资产）。
 *
 * 分类规则（与 agent-taxonomy 域归属判定同源）：
 *   1) source=CUSTOM → 我的自建（用户资产单独成区，与智能体「我的自建」对齐）；
 *   2) 关键词加权计分归域 —— 关键词复用 AGENT_DOMAIN_KEYWORDS 单一事实源。
 *      技能没有 agent 的「岗位:」显式标签，但 name/category 中的角色与功能词
 *      可信度高于 description（描述中常出现跨域词，如"销售工作流"仅说明产出
 *      去向），故名称+分类命中记 2 分、描述命中记 1 分，遏制描述单词误报；
 *   3) 零命中 → 行业增强区，并按功能类别（category 规整值）分子组陈列。
 *
 * 纯函数、零 IO、零框架依赖：与 agent-taxonomy 同规格，前端组件直接消费。
 */
import {
  AGENT_DOMAIN_KEYS,
  AGENT_DOMAIN_KEYWORDS,
  AGENT_POSITION_TAG_PREFIX,
  type AgentDomainKey,
} from "./agent-taxonomy";

/** 技能分组：四域 + 行业增强（按功能类别子组）+ 我的自建 */
export type SkillGroupKey = AgentDomainKey | "enhanced" | "custom";

/** 单个技能的分类结果 */
export interface SkillClassification {
  group: SkillGroupKey;
  /** 归属四域；enhanced / custom 为 null */
  domain: AgentDomainKey | null;
  /** 行业增强区的功能子组标签；四域 / 自建为空串 */
  functionalCategory: string;
}

/** 分类输入：Skill 记录的结构化子集 */
export interface TaxonomySkillInput {
  name: string;
  description: string;
  category?: string | null;
  source?: string | null;
}

/** 名称/分类命中权重（高于描述，理由见头部注释） */
const PRIMARY_WEIGHT = 2;
const DESCRIPTION_WEIGHT = 1;

/**
 * 最低归域总分：至少一条名称/分类命中（2 分）或两条描述命中（1+1）。
 * 单条描述单词命中（1 分）不归域 —— 描述中的跨域词（如产出去向"销售工作流"、
 * 背景"运营效率"）是本轮实测的主要误报源，必须落行业增强区。
 */
const CLASSIFY_MIN_SCORE = 2;

/**
 * 行业增强区功能子组标签：category 规整为可读功能类别。
 * `岗位:<domain> / <功能>` 格式取功能段（岗位信息已由分区承载）；
 * 内部实现词（clawhub:/external: 前缀、机器形态 general）归整为用户可读标签。
 */
export function skillFunctionalCategory(category: string | null | undefined): string {
  const raw = (category ?? "").trim();
  if (raw.startsWith("岗位:")) {
    const rest = raw.slice(raw.indexOf("/") >= 0 ? raw.indexOf("/") + 1 : raw.length).trim();
    return rest || "功能技能";
  }
  if (!raw || raw === "general" || raw === "custom:通用") return "通用能力";
  if (raw.startsWith("clawhub:") || raw.startsWith("external:")) return "外部安装";
  return raw;
}

/**
 * 单个技能分类。判定优先级与 agent-taxonomy 一致：
 *   1) category 显式标签 `岗位:<domain>` —— 市场引入/行业包技能落库时写入
 *      （安装即分类，数据驱动；与智能体 AGENT_POSITION_TAG_PREFIX 同协议）；
 *   2) 关键词加权计分（名称/分类 ×2、描述 ×1，阈值 2）；
 *   3) 零命中/低于阈值 → 行业增强区，按功能子组陈列，不做启发式臆断。
 */
export function classifySkill(skill: TaxonomySkillInput): SkillClassification {
  if (skill.source === "CUSTOM") {
    return { group: "custom", domain: null, functionalCategory: "" };
  }

  // 1) 显式岗位标签优先（与智能体同协议：岗位:marketing / sales / support / ops / general）
  const tagDomain = positionFromCategory(skill.category);
  if (tagDomain && tagDomain !== "general") {
    return { group: tagDomain, domain: tagDomain, functionalCategory: "" };
  }
  if (tagDomain === "general") {
    return {
      group: "enhanced",
      domain: null,
      functionalCategory: skillFunctionalCategory(skill.category),
    };
  }

  // 2) 关键词加权计分
  const primary = [skill.name, skill.category ?? ""].join(" ");
  const secondary = skill.description ?? "";

  let best: AgentDomainKey | null = null;
  let bestScore = 0;
  for (const key of AGENT_DOMAIN_KEYS) {
    const keywords = AGENT_DOMAIN_KEYWORDS[key];
    const score =
      keywords.reduce((acc, kw) => acc + (primary.includes(kw) ? PRIMARY_WEIGHT : 0), 0) +
      keywords.reduce((acc, kw) => acc + (secondary.includes(kw) ? DESCRIPTION_WEIGHT : 0), 0);
    if (score > bestScore) {
      bestScore = score;
      best = key;
    }
  }

  if (!best || bestScore < CLASSIFY_MIN_SCORE) {
    return {
      group: "enhanced",
      domain: null,
      functionalCategory: skillFunctionalCategory(skill.category),
    };
  }
  return { group: best, domain: best, functionalCategory: "" };
}

/** 从 category 读取显式岗位标签（岗位:support / 穿透查单 → support）；无标签返回 null */
function positionFromCategory(category: string | null | undefined): AgentDomainKey | "general" | null {
  const raw = (category ?? "").trim();
  if (!raw.startsWith(AGENT_POSITION_TAG_PREFIX)) return null;
  const value = raw.slice(AGENT_POSITION_TAG_PREFIX.length).split("/")[0].trim();
  if ((AGENT_DOMAIN_KEYS as readonly string[]).includes(value)) {
    return value as AgentDomainKey;
  }
  return value === "general" ? "general" : null;
}

/** 批量分类 + 分组（与 agent-taxonomy groupAgents 同构） */
export interface SkillGroups<T extends TaxonomySkillInput> {
  /** 已附加分类字段的全量列表 */
  visible: Array<T & SkillClassification>;
  domains: Record<AgentDomainKey, Array<T & SkillClassification>>;
  /** 行业增强区：按功能子组聚合（保持首现顺序），组内保持原有排序 */
  enhanced: Array<{ functionalCategory: string; skills: Array<T & SkillClassification> }>;
  custom: Array<T & SkillClassification>;
}

export function groupSkills<T extends TaxonomySkillInput>(skills: T[]): SkillGroups<T> {
  const domains = Object.fromEntries(
    AGENT_DOMAIN_KEYS.map((key) => [key, []]),
  ) as unknown as SkillGroups<T>["domains"];
  const enhancedByCategory = new Map<
    string,
    { functionalCategory: string; skills: Array<T & SkillClassification> }
  >();
  const custom: Array<T & SkillClassification> = [];
  const visible: SkillGroups<T>["visible"] = [];

  for (const skill of skills) {
    const classification = classifySkill(skill);
    const classified = { ...skill, ...classification } as T & SkillClassification;
    visible.push(classified);
    if (classification.domain) {
      domains[classification.domain].push(classified);
    } else if (classification.group === "enhanced") {
      const bucket = enhancedByCategory.get(classification.functionalCategory);
      if (bucket) bucket.skills.push(classified);
      else
        enhancedByCategory.set(classification.functionalCategory, {
          functionalCategory: classification.functionalCategory,
          skills: [classified],
        });
    } else {
      custom.push(classified);
    }
  }

  return { visible, domains, enhanced: [...enhancedByCategory.values()], custom };
}
