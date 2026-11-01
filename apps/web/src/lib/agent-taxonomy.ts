/**
 * 智能体岗位分类层（Agent Taxonomy）—— 单一事实源
 *
 * 编排口径（2026-10-29 数字员工编排重构）：
 *   {营销、销售、客服、运营} + X —— 主 Agent 统筹，子 Agent 各司其职；
 *   通用岗位（HR / 财务 / 知识库、包内 general 岗位）归「行业增强」提效辅助区。
 *
 * 可见性铁律（/api/brain/agents 与 /api/agents?scope=visible 共用）：
 *   可见 = 已安装行业包的数字员工 ∪ 标准编队主/子 Agent ∪ 用户自建；
 *   隐藏 = demo 演示数据、未安装行业的其他包智能体（「不出现与行业无关的智能体」）。
 *
 * 域归属判定优先级：
 *   1) category 显式标签 `岗位:<domain>` —— industry-pack-loader 落库时由包
 *      manifest agent JSON 的 position 字段写入（安装即分类，数据驱动）；
 *   2) 标准编队 templateId（fleet-main-<domain> / fleet-sub-<key> 前缀）；
 *   3) 关键词计分兜底 —— 存量 DB 行 / 未打标数据按岗位语义归组。
 *
 * 纯函数、零 IO、零框架依赖：服务端路由与前端组件共用。
 */

export const AGENT_DOMAIN_KEYS = ["marketing", "sales", "support", "ops"] as const;

/** 四大岗位域：营销 / 销售 / 客服 / 运营（与 COMPASS_FLEET_MAINS id 对齐） */
export type AgentDomainKey = (typeof AGENT_DOMAIN_KEYS)[number];

/** 智能体分组：四域 + 行业增强（通用岗位提效辅助）+ 用户自建 */
export type AgentGroupKey = AgentDomainKey | "enhanced" | "custom";

/** 简短中英文名称（@提及插入与卡片副标展示） */
export interface AgentShortName {
  /** 中文岗位短名（如「外贸增长黑客」） */
  zh: string;
  /** 英文名（如「Leon」）；主名为中文时为空串 */
  en: string;
}

/** 单个智能体的分类结果 */
export interface AgentClassification {
  group: AgentGroupKey;
  /** 归属四域；enhanced / custom 为 null */
  domain: AgentDomainKey | null;
  /** 标准编队层级：主 Agent 统筹 / 子 Agent 各司其职；非编队为 null */
  tier: "main" | "sub" | null;
  /** 行业增强位：通用岗位或包内未归四域员工（提效辅助） */
  enhanced: boolean;
  /** 来源行业包 ID（pack 智能体专属）；其余为 null */
  packId: string | null;
  shortName: AgentShortName;
}

/** 附加分类字段后的智能体（API 返回形状） */
export type ClassifiedAgent<T extends TaxonomyAgentInput> = T & AgentClassification;

/** 分类输入：serializeAgent 产出形状的结构化子集（category 兼容数组 / JSON 字符串） */
export interface TaxonomyAgentInput {
  id: string;
  name: string;
  role?: string | null;
  source?: string | null;
  industryId?: string | null;
  templateId?: string | null;
  parentAgentId?: string | null;
  category?: string[] | string | null;
}

/** 岗位规范标签前缀（industry-pack-loader 落库时写入 category 的机器可读标签） */
export const AGENT_POSITION_TAG_PREFIX = "岗位:";

/** @提及插入标签中中文短名的最大长度（超出则只插 @英文名，避免输入框前缀过长） */
export const AGENT_MENTION_ZH_MAX = 8;

const FLEET_MAIN_PREFIX = "fleet-main-";
const FLEET_SUB_PREFIX = "fleet-sub-";

function isDomainKey(value: string): value is AgentDomainKey {
  return (AGENT_DOMAIN_KEYS as readonly string[]).includes(value);
}

/** 编队子 Agent key 前缀 → 岗位域（general = 行业增强通用岗位） */
const FLEET_SUB_DOMAIN_PREFIXES: ReadonlyArray<readonly [string, AgentDomainKey | "general"]> = [
  ["mkt-", "marketing"],
  ["sal-", "sales"],
  ["sup-", "support"],
  ["ops-", "ops"],
  ["hr-", "general"],
  ["fin-", "general"],
  ["kb-", "general"],
];

/**
 * 关键词兜底映射（单一事实源）：存量 DB 数据 / 未打标 agent 按岗位语义计分归域。
 * 命中数最多的域胜出（平分时按 marketing → sales → support → ops 取先者）。
 *
 * 2026-10-30 导出为 AGENT_DOMAIN_KEYWORDS：技能库分类（skill-taxonomy）共用同一
 * 关键词口径 —— 技能是提供给智能体使用的，域归属必须与智能体板块一致；
 * 营销域补「客户画像」（与既有「买家画像」同族）。
 */
export const AGENT_DOMAIN_KEYWORDS: Record<AgentDomainKey, readonly string[]> = {
  marketing: [
    "获客", "客开", "开发信", "增长", "营销", "市场研究", "商业情报",
    "竞争情报", "买家画像", "客户画像", "线索", "内容",
  ],
  sales: [
    "询盘", "商机", "报价", "定价", "路由", "销售", "跟进", "生命周期",
    "成交", "毛利", "锁客",
  ],
  support: [
    "客服", "客户成功", "客诉", "售后", "索赔", "复购", "留存", "满意度", "评价",
  ],
  ops: [
    "供应链", "物流", "履约", "履单", "跟单", "调度", "运营", "催办", "出运", "单证",
  ],
};

/** 四域展示元数据（标题/口号）：智能体编排页与技能库分区头共用同一文案源 */
export const AGENT_DOMAIN_META: Record<AgentDomainKey, { title: string; slogan: string }> = {
  marketing: { title: "营销", slogan: "流量捕手与内容工厂 —— 持续引入高质量询盘" },
  sales: { title: "销售", slogan: "7×24 锁客与毛利守门员 —— 把商机推进到落单" },
  support: { title: "客服", slogan: "黄金 3 分钟查单与有据止损 —— 守住口碑与复购" },
  ops: { title: "运营", slogan: "跨店调度与销冠复盘教练 —— 让组织效率可复制" },
};

/** 内部别名（存量引用不变） */
const DOMAIN_KEYWORDS = AGENT_DOMAIN_KEYWORDS;

/** category 字段兼容数组（已序列化）与 JSON 字符串（Prisma 原始列）两种形态 */
function parseCategory(agent: TaxonomyAgentInput): string[] {
  const raw = agent.category;
  if (Array.isArray(raw)) return raw.filter((t): t is string => typeof t === "string");
  if (typeof raw === "string" && raw) {
    try {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed)
        ? parsed.filter((t): t is string => typeof t === "string")
        : [];
    } catch {
      return [];
    }
  }
  return [];
}

/** 从 category 规范标签读取岗位（岗位:marketing / 岗位:general …） */
function positionFromTags(tags: string[]): AgentDomainKey | "general" | null {
  for (const tag of tags) {
    if (tag.startsWith(AGENT_POSITION_TAG_PREFIX)) {
      const value = tag.slice(AGENT_POSITION_TAG_PREFIX.length);
      if (isDomainKey(value) || value === "general") return value;
    }
  }
  return null;
}

/** 关键词计分兜底：无命中返回 null（调用方落到行业增强区） */
function keywordDomain(agent: TaxonomyAgentInput, tags: string[]): AgentDomainKey | null {
  const text = [agent.name, agent.role, ...tags].filter(Boolean).join(" ");
  if (!text) return null;
  let best: AgentDomainKey | null = null;
  let bestScore = 0;
  for (const key of AGENT_DOMAIN_KEYS) {
    const score = DOMAIN_KEYWORDS[key].reduce(
      (acc, kw) => acc + (text.includes(kw) ? 1 : 0),
      0,
    );
    if (score > bestScore) {
      bestScore = score;
      best = key;
    }
  }
  return best;
}

/**
 * 派生简短中英文名：
 *   zh = role 中文章节（与 name 不同时）；en = 拉丁字母主名（Leon / Clara）。
 * 行业包 agent JSON 的 role 即中文岗位短名（如「外贸增长黑客」），
 * 编队主 Agent 的 role 为统筹口号，此时 zh 回落为空、@提及只插主名。
 */
export function deriveShortName(
  agent: Pick<TaxonomyAgentInput, "name" | "role">,
): AgentShortName {
  const name = (agent.name ?? "").trim();
  const role = (agent.role ?? "").trim();
  const zh = role && role !== name ? role : "";
  const en = /^[A-Za-z][A-Za-z0-9 .&'-]*$/.test(name) ? name : "";
  return { zh, en };
}

/**
 * @提及插入标签：`Leon 外贸增长黑客`（简短中英文）或 `营销 Agent`（无短名时仅主名）。
 * 与 /workspace/chat?agent= 跳转前缀共用同一格式约定。
 */
export function formatAgentMentionLabel(agent: {
  name: string;
  role?: string | null;
  shortName?: AgentShortName;
}): string {
  const short = agent.shortName ?? deriveShortName(agent);
  const zh =
    short.zh && short.zh !== agent.name && short.zh.length <= AGENT_MENTION_ZH_MAX
      ? short.zh
      : "";
  return zh ? `${agent.name} ${zh}` : agent.name;
}

/**
 * 单个智能体分类 + 可见性判定。
 * 返回 null 表示不可见（demo / 未安装行业的其他包智能体），调用方必须过滤。
 */
export function classifyAgent(
  agent: TaxonomyAgentInput,
  installedPackIds: ReadonlySet<string>,
): AgentClassification | null {
  const source = agent.source ?? "";
  // demo 演示数据：非用户真实资产，全端隐藏（seed 仍保留供新租户预览）
  if (source === "demo") return null;

  const shortName = deriveShortName(agent);
  const templateId = agent.templateId ?? "";

  // 1) 标准编队：主 Agent（fleet-main-<domain|hr|finance|kb-chief>）
  if (templateId.startsWith(FLEET_MAIN_PREFIX)) {
    const key = templateId.slice(FLEET_MAIN_PREFIX.length);
    const domain = isDomainKey(key) ? key : null;
    return {
      group: domain ?? "enhanced",
      domain,
      tier: "main",
      enhanced: !domain,
      packId: null,
      shortName,
    };
  }

  // 1) 标准编队：子 Agent（fleet-sub-<key>，key 前缀映射岗位域）
  if (templateId.startsWith(FLEET_SUB_PREFIX)) {
    const key = templateId.slice(FLEET_SUB_PREFIX.length);
    const mapped = FLEET_SUB_DOMAIN_PREFIXES.find(([prefix]) => key.startsWith(prefix));
    const domain = mapped && mapped[1] !== "general" ? mapped[1] : null;
    return {
      group: domain ?? "enhanced",
      domain,
      tier: "sub",
      enhanced: !domain,
      packId: null,
      shortName,
    };
  }

  // 2) 行业包数字员工：安装完成后可见（相辅相成的联动锚点）
  if (source === "pack") {
    const industryId = agent.industryId ?? "";
    if (!industryId || !installedPackIds.has(industryId)) return null;
    const position =
      positionFromTags(parseCategory(agent)) ?? keywordDomain(agent, parseCategory(agent)) ?? "general";
    const domain = position === "general" ? null : position;
    return {
      group: domain ?? "enhanced",
      domain,
      tier: "sub",
      enhanced: position === "general",
      packId: industryId,
      shortName,
    };
  }

  // 3) 用户自建 / 遗留官方（builtin / industry）：用户资产，折叠进「我的自建」
  if (source === "custom" || source === "builtin" || source === "industry") {
    return { group: "custom", domain: null, tier: null, enhanced: false, packId: null, shortName };
  }

  // source='fleet' 防御兜底（编队产物正常都带 fleet-* templateId）
  if (source === "fleet") {
    return { group: "enhanced", domain: null, tier: "sub", enhanced: true, packId: null, shortName };
  }

  return null;
}

/** 四域分组视图：每域主 Agent 统筹 + 子 Agent 各司其职；enhanced / custom 平铺 */
export interface AgentGroups<T extends TaxonomyAgentInput> {
  /** 可见智能体全量（已附加分类字段），供列表兜底渲染 */
  visible: ClassifiedAgent<T>[];
  domains: Record<AgentDomainKey, { main: ClassifiedAgent<T> | null; subs: ClassifiedAgent<T>[] }>;
  /** 行业增强区：通用岗位主 Agent 排前，其余（含包内 general 岗位）排后 */
  enhanced: ClassifiedAgent<T>[];
  /** 用户自建区 */
  custom: ClassifiedAgent<T>[];
}

/** 批量分类 + 分组（服务端 API 与前端共用，保证两端口径一致） */
export function groupAgents<T extends TaxonomyAgentInput>(
  agents: T[],
  installedPackIds: string[],
): AgentGroups<T> {
  const installed = new Set(installedPackIds);
  const domains = Object.fromEntries(
    AGENT_DOMAIN_KEYS.map((key) => [key, { main: null, subs: [] }]),
  ) as unknown as AgentGroups<T>["domains"];
  const enhanced: ClassifiedAgent<T>[] = [];
  const custom: ClassifiedAgent<T>[] = [];
  const visible: ClassifiedAgent<T>[] = [];

  for (const agent of agents) {
    const classification = classifyAgent(agent, installed);
    if (!classification) continue;
    const classified = { ...agent, ...classification } as ClassifiedAgent<T>;
    visible.push(classified);
    if (classification.domain) {
      const bucket = domains[classification.domain];
      if (classification.tier === "main") bucket.main = classified;
      else bucket.subs.push(classified);
    } else if (classification.group === "enhanced") {
      if (classification.tier === "main") enhanced.unshift(classified);
      else enhanced.push(classified);
    } else {
      custom.push(classified);
    }
  }

  return { visible, domains, enhanced, custom };
}
