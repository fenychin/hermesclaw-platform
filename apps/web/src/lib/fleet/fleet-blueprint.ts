/**
 * 标准编队蓝图（Standard Fleet Blueprint）
 *
 * /brain/agents 套餐对齐（2026-10-17）：将诊断罗盘三套餐
 * （4+X / 6+X / AI知识库）的「主 Agent + 子 Agent」编队物化为可部署的定义表。
 *
 * 单一事实源约定：
 *   - 主 Agent 与 24 个子技能官复用 lib/compass/compass-agent-blueprint 的
 *     COMPASS_FLEET_MAINS / COMPASS_SKILL_SPECS（诊断问卷三态校准的依据）；
 *   - 外贸增强子 Agent（每核心主 +1）与 AI 知识库流水线子 Agent 在本文件补充定义；
 *   - 套餐文案复用 lib/compass/country-industry-const 的 PACKAGE_DEFINITIONS 口径。
 *
 * 七维配置完全对齐智慧大脑标准（2026-10-17 审查修复）：
 *   编队 Agent 不再是「裸」记录，定义表直接声明与行业包 Agent 模板
 *   （industry-packs/foreign-trade/agents/*.json）同规格的完整配置：
 *   ① 技能绑定 skillSlugs  ② 连接器 connectors（引用包 connector 目录）
 *   ③ 插件外挂 pluginHooks（ExternalPluginHook[]）  ④ 记忆权限 read-write
 *   ⑤ 运行日志（部署即写 provision 日志，见 fleet-service）
 *   ⑥ Harness 版本 + harnessConfig 预设  ⑦ 自动化等级（主 L3 / 子 L2，对齐包分布）
 *
 * 纯函数、无 IO：服务层（lib/server/fleet-service.ts）与前端（AgentListClient 编排视图）共用。
 */

import {
  COMPASS_FLEET_MAINS,
  COMPASS_SKILL_SPECS,
} from "@/lib/compass/compass-agent-blueprint";

// ── 套餐标识（与 compass-v2-schema 的 CompassPackageMode 对齐）──────────

export type FleetPackageMode = "growth_4x" | "enterprise_6x" | "knowledge_infra";

export const FLEET_PACKAGE_MODES: FleetPackageMode[] = [
  "growth_4x",
  "enterprise_6x",
  "knowledge_infra",
];

export function isFleetPackageMode(value: string): value is FleetPackageMode {
  return (FLEET_PACKAGE_MODES as string[]).includes(value);
}

/** 套餐编队标签（简短，供徽章与审计 detail 使用） */
export const FLEET_PACKAGE_LABELS: Record<FleetPackageMode, string> = {
  growth_4x: "4+X 业务增长标准包",
  enterprise_6x: "6+X 全域企管旗舰包",
  knowledge_infra: "AI 知识库基建包",
};

/** 套餐 tagline（与 PACKAGE_DEFINITIONS 口径一致，避免客户端整包引入行业字典） */
export const FLEET_PACKAGE_TAGLINES: Record<FleetPackageMode, string> = {
  growth_4x: "{营销、销售、客服、运营} + X",
  enterprise_6x: "{营销、销售、客服、运营、HR、财务} + X",
  knowledge_infra: "RAG + Graph 全套离线 ETL 工程底座",
};

export const FLEET_PACKAGE_DESCRIPTIONS: Record<FleetPackageMode, string> = {
  growth_4x: "所有行业的标准配置：4 名主 Agent 各带 5 名子 Agent，聚焦获客、锁单、防退单与协同提效。",
  enterprise_6x: "在 4+X 基础上新增 HR Agent（人才与组织）与财务 Agent（业财与资金风控），全域企管一步到位。",
  knowledge_infra: "知识基建总监带 5 名流水线子 Agent，把企业私有知识做成可检索、可引用的资产底座。",
};

// ── 部署结果与总览契约（服务端 fleet-service 产出 / 前端 AgentListClient 消费）──

export interface FleetDeployResult {
  packageMode: FleetPackageMode;
  createdMainCount: number;
  createdSubCount: number;
  /** 已存在但按七维标准补齐了缺失配置的编队 Agent 数（存量回填） */
  backfilledCount: number;
  reusedCount: number;
  boundSkillCount: number;
  boundConnectorCount: number;
  skippedSkillSlugs: string[];
  skippedConnectorSlugs: string[];
}

export interface FleetSubStatus {
  key: string;
  deployedAgentId: string | null;
  /** Agent.status（idle/running/...），未部署为 null */
  deployedStatus: string | null;
  /** 问卷三态：active 问卷确认 / recommended 行业或历史推荐 / pending 待访谈；无诊断或无映射为 null */
  blueprintStatus: "active" | "recommended" | "pending" | null;
  recommendationReason?: string;
}

export interface FleetMainStatus {
  key: string;
  deployedAgentId: string | null;
  deployedSubCount: number;
  subs: FleetSubStatus[];
}

export interface FleetPackageStatus {
  packageMode: FleetPackageMode;
  label: string;
  deployedMainCount: number;
  deployedSubCount: number;
  isDeployed: boolean;
  mains: FleetMainStatus[];
}

export interface FleetOverview {
  packages: FleetPackageStatus[];
  diagnosis: {
    proposalId: string;
    title: string;
    country: string;
    industryName: string;
    packageMode: string;
    createdAt: string;
    activeSkillTotal: number;
    recommendedTotal: number;
  } | null;
}

// ── 智慧大脑标准配置基线（与行业包 Agent 模板对齐）─────────────────

/** 插件外挂声明（与 types/agent.ts ExternalPluginHook 契约一致的最小形态） */
export interface FleetPluginHook {
  id: string;
  name: string;
  description: string;
  pluginType: "email" | "crm" | "data" | "textmessage" | "customs" | "erp" | "search" | "other";
  autonomyLevel: "auto" | "suggest" | "approve";
}

/** 记忆权限：对齐行业包 Agent 模板标准（read-write） */
export const FLEET_MEMORY_PERMISSION = "read-write" as const;

/** Harness 版本：对齐行业包 Agent 落库口径（无 v 前缀） */
export const FLEET_HARNESS_VERSION = "1.0.0" as const;

/**
 * Harness 运行时配置预设（对齐 agent-001.json harnessConfig 形态）：
 * Phase2 Harness 工程可定制化面板（HarnessEnginePanel）的数据源。
 */
export const FLEET_HARNESS_CONFIG = {
  currentVersion: FLEET_HARNESS_VERSION,
  evolutionEnabled: true,
  evaluationWindow: 15,
  evaluationWindowUnit: "tasks",
  kpiDeviationThresholds: { degradation: -0.12, breakthrough: 0.15 },
  autoMemoryPatch: { shortTerm: true, midTerm: true, longTerm: false },
  proposalTriggers: [
    "kpi_degradation",
    "failure_pattern",
    "human_override_spike",
    "kpi_breakthrough",
  ],
  maxAutoLevelUpgrade: "L3",
  requireApprovalFor: ["upgrade_automation_level", "longTerm_memory_write"],
} as const;

// ── 编队定义类型 ──────────────────────────────────────────────────

/** 列表页阶段分组（与 AgentListClient 的售前/售中/售后归组对齐） */
export type FleetStage = "售前" | "售中" | "售后" | "通用";

export interface FleetMainDef {
  key: string;
  /** Agent.templateId / 落库 ID 后缀（fleet-main-<key>） */
  templateId: string;
  name: string;
  role: string;
  description: string;
  avatar: string;
  stage: FleetStage;
  /** 写入 Agent.category 的标签（阶段 + fleet 标识 + 套餐标记） */
  category: string[];
  /** 建议绑定的行业包技能 slug（不含 workspace 前缀） */
  skillSlugs: string[];
  /** 建议绑定的行业包连接器 slug（不含 workspace 前缀） */
  connectorSlugs: string[];
  /** 插件外挂能力声明（落 externalPluginHooks JSON 列） */
  pluginHooks: FleetPluginHook[];
  /** 自动化授权等级（AGENTS.md §5.2）：主 Agent L3 对齐行业包主官分布 */
  automationLevel: "L2" | "L3";
  /** 该主 Agent 所属的套餐集合（核心 4 主 → 4+X/6+X；HR/财务 → 仅 6+X；知识总监 → 仅知识库） */
  packages: FleetPackageMode[];
}

export interface FleetSubDef {
  key: string;
  templateId: string;
  mainKey: string;
  name: string;
  description: string;
  avatar: string;
  /** 问卷题目映射：部署总览用 deriveAgentBlueprint 三态校准（无映射 = 常规配置） */
  questionId?: string;
  /** 建议绑定的行业包技能 slug（不含 workspace 前缀；包未安装时部署层自动跳过） */
  skillSlugs: string[];
  /** 建议绑定的行业包连接器 slug */
  connectorSlugs: string[];
  /** 插件外挂能力声明 */
  pluginHooks: FleetPluginHook[];
  /** 自动化授权等级：子 Agent L2 建议级（人工点按触发执行） */
  automationLevel: "L2" | "L3";
  /** 外贸行业增强位：仅在外贸行业包环境下推荐 */
  ftEnhanced?: boolean;
}

export interface FleetDefinition {
  packageMode: FleetPackageMode;
  mains: FleetMainDef[];
}

// ── 主 Agent 定义（4+X 标准 + 6+X 扩展 + AI 知识库）────────────────

const MAIN_STAGE: Record<string, FleetStage> = {
  marketing: "售前",
  sales: "售中",
  support: "售后",
  ops: "售中",
  hr: "通用",
  finance: "通用",
  "kb-chief": "通用",
};

const MAIN_AVATARS: Record<string, string> = {
  marketing: "📣",
  sales: "💰",
  support: "🎧",
  ops: "⚙️",
  hr: "👥",
  finance: "🧾",
  "kb-chief": "🏗️",
};

/** 主 Agent 技能/连接器/插件外挂配置表（slug 均为行业包 manifest 目录内资产） */
const MAIN_ASSETS: Record<
  string,
  { skillSlugs: string[]; connectorSlugs: string[]; pluginHooks: FleetPluginHook[] }
> = {
  marketing: {
    skillSlugs: ["agent-dispatch"],
    connectorSlugs: ["conn-email-blast", "conn-customs-analytics"],
    pluginHooks: [
      {
        id: "fleet-mkt-intel",
        name: "社媒情报采集外挂",
        description: "聚合多平台公开足迹，为内容选题与人群定位提供情报输入",
        pluginType: "search",
        autonomyLevel: "suggest",
      },
    ],
  },
  sales: {
    skillSlugs: ["agent-dispatch", "inquiry-grade"],
    connectorSlugs: ["conn-crm", "conn-price-calculator"],
    pluginHooks: [
      {
        id: "fleet-sales-crm-sync",
        name: "CRM 双向同步外挂",
        description: "商机阶段与客户画像在 CRM 与编队之间双向同步",
        pluginType: "crm",
        autonomyLevel: "suggest",
      },
    ],
  },
  support: {
    skillSlugs: ["agent-dispatch"],
    connectorSlugs: ["conn-whatsapp"],
    pluginHooks: [
      {
        id: "fleet-sup-im",
        name: "WhatsApp 应答外挂",
        description: "多语种客服消息的草稿生成与人工放行发送",
        pluginType: "textmessage",
        autonomyLevel: "approve",
      },
    ],
  },
  ops: {
    skillSlugs: ["agent-dispatch"],
    connectorSlugs: ["conn-erp-factory"],
    pluginHooks: [
      {
        id: "fleet-ops-erp",
        name: "ERP 看板外挂",
        description: "拉取产能、库存与履约节点数据，驱动调度与早报",
        pluginType: "erp",
        autonomyLevel: "suggest",
      },
    ],
  },
  hr: {
    skillSlugs: [],
    connectorSlugs: [],
    pluginHooks: [
      {
        id: "fleet-hr-hris",
        name: "人事系统外挂",
        description: "候选人、排班与考勤数据的人事系统对接",
        pluginType: "erp",
        autonomyLevel: "suggest",
      },
    ],
  },
  finance: {
    skillSlugs: [],
    connectorSlugs: [],
    pluginHooks: [
      {
        id: "fleet-fin-system",
        name: "财务系统外挂",
        description: "账单、发票与现金流数据的财务系统对接",
        pluginType: "erp",
        autonomyLevel: "suggest",
      },
    ],
  },
  "kb-chief": {
    skillSlugs: [],
    connectorSlugs: [],
    pluginHooks: [
      {
        id: "fleet-kb-vector",
        name: "向量库外挂",
        description: "知识资产的向量化与落库通道（RAG + Graph 底座）",
        pluginType: "data",
        autonomyLevel: "suggest",
      },
    ],
  },
};

const MAIN_DESCRIPTIONS: Record<string, string> = {
  marketing: "流量捕手与内容工厂：统筹爆款拆解、多语种内容、全渠分发与投流截流，为业务持续引入高质量询盘。",
  sales: "7×24 锁客与毛利守门员：统筹询盘分级、极速报价、定金锁客与毛利护栏，把每一条商机推进到落单。",
  support: "黄金 3 分钟查单与有据止损：统筹穿透查单、情绪降温、证据归集与好评裂变，守住口碑与复购。",
  ops: "跨店调度与销冠复盘教练：统筹削峰填谷、三级催办、老板早报与话术萃取，让组织效率可复制。",
  hr: "人才招聘与组织赋能：CV 秒筛、面试陪练、排班合规与员工关怀，把 HR 从事务堆里解放出来。",
  finance: "业财对账与资金风控：多渠对账、佣金精算、发票审计与现金流预警，账实相符、防跑冒滴漏。",
};

/** 核心 4 主（4+X / 6+X）与 6+X 专属（HR/财务）的套餐归属 */
const CORE_PACKAGES: FleetPackageMode[] = ["growth_4x", "enterprise_6x"];

/** 核心主 Agent（4+X 标准：营销/销售/客服/运营，所有行业标配）+ 6+X 扩展（HR/财务） */
const FLEET_MAIN_DEFS: FleetMainDef[] = [
  ...COMPASS_FLEET_MAINS.map((main) => ({
    key: main.id,
    templateId: `fleet-main-${main.id}`,
    name: main.name,
    role: main.role,
    description: MAIN_DESCRIPTIONS[main.id] ?? main.role,
    avatar: MAIN_AVATARS[main.id] ?? "🤖",
    stage: MAIN_STAGE[main.id] ?? "通用",
    category: [MAIN_STAGE[main.id] ?? "通用", "fleet-main"],
    skillSlugs: MAIN_ASSETS[main.id]?.skillSlugs ?? [],
    connectorSlugs: MAIN_ASSETS[main.id]?.connectorSlugs ?? [],
    pluginHooks: MAIN_ASSETS[main.id]?.pluginHooks ?? [],
    automationLevel: "L3" as const,
    packages: (
      main.id === "hr" || main.id === "finance" ? ["enterprise_6x"] : CORE_PACKAGES
    ) as FleetPackageMode[],
  })),
  {
    key: "kb-chief",
    templateId: "fleet-main-kb-chief",
    name: "知识基建总监",
    role: "企业 AI 知识库与知识图谱总控",
    description:
      "统筹 RAG + Graph 离线 ETL 五阶段流水线（数据源接入 → 清洗 → 分片 → 向量化 → 落库），把企业私有知识变成可检索、可引用的资产底座。",
    avatar: MAIN_AVATARS["kb-chief"],
    stage: "通用",
    category: ["通用", "fleet-main"],
    skillSlugs: MAIN_ASSETS["kb-chief"].skillSlugs,
    connectorSlugs: MAIN_ASSETS["kb-chief"].connectorSlugs,
    pluginHooks: MAIN_ASSETS["kb-chief"].pluginHooks,
    automationLevel: "L3" as const,
    packages: ["knowledge_infra"] as FleetPackageMode[],
  },
];

// ── 子 Agent 定义 ────────────────────────────────────────────────

/** 24 个子技能官 → 子 Agent 的描述/技能/连接器/插件外挂配置表 */
const SUB_META: Record<
  string,
  {
    description: string;
    avatar: string;
    skillSlugs: string[];
    connectorSlugs: string[];
    pluginHooks: FleetPluginHook[];
  }
> = {
  // 营销
  "mkt-radar": {
    description: "盯梢行业趋势与爆款内容，拆解可复制的流量打法，输出选题雷达。",
    avatar: "📡",
    skillSlugs: ["company-intelligence"],
    connectorSlugs: ["conn-customs-analytics"],
    pluginHooks: [{ id: "fleet-mkt-radar-trend", name: "行业趋势雷达外挂", description: "订阅行业情报源，自动产出爆款选题信号", pluginType: "search", autonomyLevel: "suggest" }],
  },
  "mkt-trilingual": {
    description: "多语种内容生产：开发信、社媒帖子与产品文案的母语级改写与润色。",
    avatar: "🌐",
    skillSlugs: ["write-development-letter", "dev-letter"],
    connectorSlugs: ["conn-email"],
    pluginHooks: [{ id: "fleet-mkt-trilingual-polish", name: "多语种文案润色外挂", description: "母语级改写与术语一致性校对", pluginType: "other", autonomyLevel: "suggest" }],
  },
  "mkt-distribution": {
    description: "全渠道内容分发调度：一次生产、多渠投放，追踪各渠道表现。",
    avatar: "🔀",
    skillSlugs: ["result-first-delivery"],
    connectorSlugs: ["conn-email-blast"],
    pluginHooks: [{ id: "fleet-mkt-distribution-blast", name: "邮件群发外挂", description: "分渠道批量投放，超量需人工放行", pluginType: "email", autonomyLevel: "approve" }],
  },
  "mkt-intercept": {
    description: "投流截流：监测竞品广告与关键词，截取高意图流量并预警投放异常。",
    avatar: "🎯",
    skillSlugs: ["website-discovery"],
    connectorSlugs: ["conn-customs-analytics"],
    pluginHooks: [{ id: "fleet-mkt-intercept-ads", name: "竞品广告监测外挂", description: "竞品投放素材与关键词变化的定时巡检", pluginType: "search", autonomyLevel: "suggest" }],
  },
  // 销售
  "sal-grading": {
    description: "入站询盘 S/A/B/C 分级：结合客户画像与询盘质量排序跟进优先级。",
    avatar: "🏷️",
    skillSlugs: ["inquiry-grade"],
    connectorSlugs: ["conn-crm"],
    pluginHooks: [{ id: "fleet-sal-grading-tiers", name: "询盘分层外挂", description: "按画像与询盘质量自动打 S/A/B/C 标签并回写 CRM", pluginType: "crm", autonomyLevel: "auto" }],
  },
  "sal-quote": {
    description: "极速查位报价：成本核算 + 多贸易术语方案，把报价时效压进客户预期。",
    avatar: "⚡",
    skillSlugs: ["quote-gen", "generate-quotation"],
    connectorSlugs: ["conn-price-calculator", "conn-customs-data"],
    pluginHooks: [{ id: "fleet-sal-quote-duty", name: "关税试算外挂", description: "按 HS 编码与目的国实时试算关税", pluginType: "customs", autonomyLevel: "suggest" }],
  },
  "sal-deposit": {
    description: "定金锁客：跟进催收定金、确认水单，防止口头订单飞单。",
    avatar: "🔒",
    skillSlugs: [],
    connectorSlugs: ["conn-crm"],
    pluginHooks: [{ id: "fleet-sal-deposit-verify", name: "水单核验外挂", description: "到账水单识别与订单关联核验", pluginType: "crm", autonomyLevel: "approve" }],
  },
  "sal-margin": {
    description: "毛利护栏：报价前校验价格公式与折扣底线，越线必须走审批。",
    avatar: "🛡️",
    skillSlugs: [],
    connectorSlugs: ["conn-price-calculator"],
    pluginHooks: [{ id: "fleet-sal-margin-check", name: "价格公式校验外挂", description: "报价前自动校验毛利底线，越线拦截转审批", pluginType: "data", autonomyLevel: "approve" }],
  },
  // 客服
  "sup-lookup": {
    description: "3 分钟穿透查单：订单、物流、交付状态一次查清，给客户有据回复。",
    avatar: "🔎",
    skillSlugs: [],
    connectorSlugs: ["conn-logistics-tracker"],
    pluginHooks: [{ id: "fleet-sup-lookup-track", name: "物流轨迹查询外挂", description: "多承运商轨迹聚合与异常节点识别", pluginType: "data", autonomyLevel: "auto" }],
  },
  "sup-cooling": {
    description: "情绪降温分流：客诉先降温再分派，方言话术库 + 升级规则兜底。",
    avatar: "🧊",
    skillSlugs: [],
    connectorSlugs: ["conn-whatsapp"],
    pluginHooks: [{ id: "fleet-sup-cooling-script", name: "安抚话术推荐外挂", description: "按情绪烈度与语种推荐降温话术", pluginType: "textmessage", autonomyLevel: "suggest" }],
  },
  "sup-evidence": {
    description: "客诉证据包归集：聊天记录、照片、物流凭证自动归档成完整证据链。",
    avatar: "🗂️",
    skillSlugs: [],
    connectorSlugs: ["conn-email"],
    pluginHooks: [{ id: "fleet-sup-evidence-pack", name: "凭证归档外挂", description: "客诉相关凭证自动归集打包", pluginType: "email", autonomyLevel: "auto" }],
  },
  "sup-review": {
    description: "好评裂变：售后时机触发评价邀请，把满意客户变成口碑渠道。",
    avatar: "⭐",
    skillSlugs: [],
    connectorSlugs: ["conn-email-blast"],
    pluginHooks: [{ id: "fleet-sup-review-invite", name: "评价邀约外挂", description: "满意度窗口期自动发出评价邀请", pluginType: "email", autonomyLevel: "approve" }],
  },
  // 运营
  "ops-schedule": {
    description: "跨店削峰填谷：多店铺/多渠道资源调度，忙时不爆单、闲时不空转。",
    avatar: "📊",
    skillSlugs: [],
    connectorSlugs: ["conn-erp-factory"],
    pluginHooks: [{ id: "fleet-ops-schedule-calendar", name: "产能日历外挂", description: "多渠道产能与库存日历聚合", pluginType: "erp", autonomyLevel: "suggest" }],
  },
  "ops-urge": {
    description: "三级夺命催办：交期节点逐级升级催办（业务 → 主管 → 老板），堵住拖延漏洞。",
    avatar: "⏰",
    skillSlugs: [],
    connectorSlugs: ["conn-logistics-tracker"],
    pluginHooks: [{ id: "fleet-ops-urge-notify", name: "催办通知外挂", description: "节点超期自动逐级升级通知", pluginType: "textmessage", autonomyLevel: "approve" }],
  },
  "ops-brief": {
    description: "老板早报驾驶舱：每日 9 点前汇总昨日全局经营数据与今日风险清单。",
    avatar: "📰",
    skillSlugs: [],
    connectorSlugs: [],
    pluginHooks: [{ id: "fleet-ops-brief-metrics", name: "经营指标聚合外挂", description: "跨系统经营指标定时聚合生成早报", pluginType: "data", autonomyLevel: "auto" }],
  },
  "ops-coach": {
    description: "销冠话术萃取：从金牌销售的沟通记录中提炼可复制话术，反哺全团队。",
    avatar: "🎓",
    skillSlugs: [],
    connectorSlugs: [],
    pluginHooks: [{ id: "fleet-ops-coach-extract", name: "话术萃取外挂", description: "从沟通记录提炼高转化话术模板", pluginType: "other", autonomyLevel: "suggest" }],
  },
  // HR
  "hr-cv": {
    description: "CV 秒筛：简历自动解析与岗位匹配打分，初筛效率提升一个数量级。",
    avatar: "📄",
    skillSlugs: [],
    connectorSlugs: [],
    pluginHooks: [{ id: "fleet-hr-cv-parse", name: "简历解析外挂", description: "多格式简历结构化解析与匹配打分", pluginType: "other", autonomyLevel: "auto" }],
  },
  "hr-coach": {
    description: "AI 面试陪练：模拟面试问答与评估反馈，帮候选人备战、帮面试官出题。",
    avatar: "🗣️",
    skillSlugs: [],
    connectorSlugs: [],
    pluginHooks: [{ id: "fleet-hr-coach-bank", name: "面试题库外挂", description: "岗位题库检索与模拟问答评估", pluginType: "other", autonomyLevel: "suggest" }],
  },
  "hr-roster": {
    description: "排班考勤合规：劳动法规校验的排班建议与考勤异常预警。",
    avatar: "🗓️",
    skillSlugs: [],
    connectorSlugs: [],
    pluginHooks: [{ id: "fleet-hr-roster-sync", name: "排班系统外挂", description: "排班与考勤系统对接及合规校验", pluginType: "erp", autonomyLevel: "approve" }],
  },
  "hr-partner": {
    description: "员工政委：离职风险雷达与关怀节奏提醒，把组织损耗挡在前面。",
    avatar: "🤲",
    skillSlugs: [],
    connectorSlugs: [],
    pluginHooks: [{ id: "fleet-hr-partner-care", name: "关怀提醒外挂", description: "关键节点关怀提醒与风险雷达", pluginType: "textmessage", autonomyLevel: "suggest" }],
  },
  // 财务
  "fin-recon": {
    description: "多渠对账：平台/银行/ERP 多源账单自动勾稽，日清日结。",
    avatar: "⚖️",
    skillSlugs: [],
    connectorSlugs: ["conn-customs-analytics"],
    pluginHooks: [{ id: "fleet-fin-recon-multi", name: "多源对账外挂", description: "多渠道账单自动勾稽与差异清单", pluginType: "data", autonomyLevel: "auto" }],
  },
  "fin-commission": {
    description: "佣金精算：按规则引擎自动计算提成，争议订单自动标记复核。",
    avatar: "🧮",
    skillSlugs: [],
    connectorSlugs: [],
    pluginHooks: [{ id: "fleet-fin-commission-engine", name: "提成引擎外挂", description: "提成规则引擎计算与争议复核标记", pluginType: "data", autonomyLevel: "approve" }],
  },
  "fin-invoice": {
    description: "发票报销审计：OCR 识别 + 政策校验，发票真伪与合规一键过审。",
    avatar: "🧾",
    skillSlugs: [],
    connectorSlugs: [],
    pluginHooks: [{ id: "fleet-fin-invoice-ocr", name: "发票OCR外挂", description: "发票 OCR 识别与政策合规校验", pluginType: "other", autonomyLevel: "auto" }],
  },
  "fin-cashflow": {
    description: "现金流预警：冻结红线与现金流预测，提前暴露资金缺口。",
    avatar: "💧",
    skillSlugs: [],
    connectorSlugs: [],
    pluginHooks: [{ id: "fleet-fin-cashflow-forecast", name: "现金流预测外挂", description: "现金流滚动预测与红线预警", pluginType: "data", autonomyLevel: "suggest" }],
  },
};

/** 外贸行业增强位：四个核心主 Agent 各 +1 子（问卷之外的行业最佳适配） */
const FT_ENHANCED_SUBS: FleetSubDef[] = [
  {
    key: "mkt-social-prospect",
    templateId: "fleet-sub-mkt-social-prospect",
    mainKey: "marketing",
    name: "社媒拓客官",
    description: "LinkedIn / 社媒足迹挖掘：从公开足迹定位关键决策人，输出触达名单与破冰话术。",
    avatar: "🦅",
    skillSlugs: ["social-footprint", "website-discovery"],
    connectorSlugs: ["conn-whatsapp"],
    pluginHooks: [{ id: "fleet-mkt-social-enrich", name: "人脉线索补全外挂", description: "公开足迹补全关键决策人与触达路径", pluginType: "search", autonomyLevel: "suggest" }],
    automationLevel: "L2",
    ftEnhanced: true,
  },
  {
    key: "sal-customer-profile",
    templateId: "fleet-sub-sal-customer-profile",
    mainKey: "sales",
    name: "客户画像官",
    description: "目标客户画像构建：海关数据 + 展会名录 + B2B 平台多源融合，画像驱动个性化跟进。",
    avatar: "🧲",
    skillSlugs: ["customer-profile"],
    connectorSlugs: ["conn-crm-customer", "conn-customs-data"],
    pluginHooks: [{ id: "fleet-sal-profile-customs", name: "海关数据画像外挂", description: "海关与展会多源数据融合生成客户画像", pluginType: "data", autonomyLevel: "suggest" }],
    automationLevel: "L2",
    ftEnhanced: true,
  },
  {
    key: "sup-smart-reply",
    templateId: "fleet-sub-sup-smart-reply",
    mainKey: "support",
    name: "智能应答官",
    description: "多语种询盘自动应答草稿：产品推荐嵌入 + 品牌话术模板，人工审核后发出。",
    avatar: "💬",
    skillSlugs: ["result-first-delivery"],
    connectorSlugs: ["conn-email"],
    pluginHooks: [{ id: "fleet-sup-reply-draft", name: "多语种草稿外挂", description: "多语种应答草稿生成，人工审核放行", pluginType: "email", autonomyLevel: "suggest" }],
    automationLevel: "L2",
    ftEnhanced: true,
  },
  {
    key: "ops-fulfill-monitor",
    templateId: "fleet-sub-ops-fulfill-monitor",
    mainKey: "ops",
    name: "全链路履单监察官",
    description: "订单全链路监控：生产、验货、订舱、报关节点异常预警，交付期风险前置暴露。",
    avatar: "🚢",
    skillSlugs: ["project-space"],
    connectorSlugs: ["conn-logistics-tracker", "conn-erp-factory"],
    pluginHooks: [{ id: "fleet-ops-fulfill-watch", name: "履约节点监控外挂", description: "生产/验货/订舱/报关节点异常自动预警", pluginType: "data", autonomyLevel: "auto" }],
    automationLevel: "L2",
    ftEnhanced: true,
  },
];

/** AI 知识库流水线子 Agent（五阶段，对应 knowledge_infra 套餐问卷） */
const KB_PIPELINE_SUBS: FleetSubDef[] = [
  {
    key: "kb-source",
    templateId: "fleet-sub-kb-source",
    mainKey: "kb-chief",
    name: "数据源接入官",
    description: "第一阶段：文档、扫描件、音视频等多元资产的接入登记与来源追溯。",
    avatar: "📥",
    skillSlugs: [],
    connectorSlugs: [],
    pluginHooks: [{ id: "fleet-kb-source-ingest", name: "多源接入外挂", description: "网盘/邮箱/扫描设备的资产批量接入登记", pluginType: "data", autonomyLevel: "auto" }],
    automationLevel: "L2",
  },
  {
    key: "kb-clean",
    templateId: "fleet-sub-kb-clean",
    mainKey: "kb-chief",
    name: "清洗质检官",
    description: "第二阶段：OCR 版面分析、去噪去重、敏感信息脱敏，产出干净语料。",
    avatar: "🧹",
    skillSlugs: [],
    connectorSlugs: [],
    pluginHooks: [{ id: "fleet-kb-clean-ocr", name: "OCR清洗外挂", description: "版面分析与去噪脱敏的批处理通道", pluginType: "other", autonomyLevel: "auto" }],
    automationLevel: "L2",
  },
  {
    key: "kb-chunk",
    templateId: "fleet-sub-kb-chunk",
    mainKey: "kb-chief",
    name: "语义分片官",
    description: "第三阶段：语义边界切分与上下文保留策略，兼顾检索粒度与完整性。",
    avatar: "🧩",
    skillSlugs: [],
    connectorSlugs: [],
    pluginHooks: [{ id: "fleet-kb-chunk-semantic", name: "语义分片外挂", description: "语义边界识别与上下文保留切分", pluginType: "other", autonomyLevel: "auto" }],
    automationLevel: "L2",
  },
  {
    key: "kb-embed",
    templateId: "fleet-sub-kb-embed",
    mainKey: "kb-chief",
    name: "向量化官",
    description: "第四阶段：嵌入模型选型与批量向量化，兼顾多语种与领域术语。",
    avatar: "🔢",
    skillSlugs: [],
    connectorSlugs: [],
    pluginHooks: [{ id: "fleet-kb-embed-batch", name: "嵌入服务外挂", description: "多语种嵌入模型批量向量化通道", pluginType: "data", autonomyLevel: "auto" }],
    automationLevel: "L2",
  },
  {
    key: "kb-load",
    templateId: "fleet-sub-kb-load",
    mainKey: "kb-chief",
    name: "落库巡检官",
    description: "第五阶段：向量库落库、索引健康巡检与增量更新节奏管理。",
    avatar: "🗄️",
    skillSlugs: [],
    connectorSlugs: [],
    pluginHooks: [{ id: "fleet-kb-load-store", name: "向量落库外挂", description: "向量库写入、索引巡检与增量更新", pluginType: "data", autonomyLevel: "approve" }],
    automationLevel: "L2",
  },
];

/** 全量子 Agent 定义（24 蓝图子 + 4 外贸增强 + 5 知识库流水线） */
export const FLEET_SUB_DEFS: FleetSubDef[] = [
  ...COMPASS_SKILL_SPECS.map((spec) => ({
    key: spec.id,
    templateId: `fleet-sub-${spec.id}`,
    mainKey: spec.agentId,
    name: spec.label,
    description: SUB_META[spec.id]?.description ?? `${spec.agentName} · ${spec.label}`,
    avatar: SUB_META[spec.id]?.avatar ?? "🤖",
    questionId: spec.questionId,
    skillSlugs: SUB_META[spec.id]?.skillSlugs ?? [],
    connectorSlugs: SUB_META[spec.id]?.connectorSlugs ?? [],
    pluginHooks: SUB_META[spec.id]?.pluginHooks ?? [],
    automationLevel: "L2" as const,
  })),
  ...FT_ENHANCED_SUBS,
  ...KB_PIPELINE_SUBS,
];

// ── 编队推导 ─────────────────────────────────────────────────────

/**
 * 取指定套餐的编队定义（主 Agent 按套餐过滤，子 Agent 跟随主 Agent）。
 *
 * - growth_4x      ：营销/销售/客服/运营 4 主（各 5 子，含外贸增强位）
 * - enterprise_6x  ：+ HR/财务 2 主（各 4 子），核心 4 主与 4+X 完全一致
 * - knowledge_infra：知识基建总监 1 主 + 5 流水线子
 */
export function getFleetDefinition(packageMode: FleetPackageMode): FleetDefinition {
  const mains = FLEET_MAIN_DEFS.filter((main) => main.packages.includes(packageMode));
  return {
    packageMode,
    mains: mains.map((main) => ({
      ...main,
      category: [...main.category, `fleet-${packageMode}`],
    })),
  };
}

/** 取指定主 Agent 名下的子 Agent 定义（顺序：蓝图子 → 外贸增强位） */
export function getFleetSubsForMain(mainKey: string): FleetSubDef[] {
  return FLEET_SUB_DEFS.filter((sub) => sub.mainKey === mainKey);
}

// getFleetDefinition 补充 subs 视图（保持返回类型简洁：主 + 各自子列表）
export interface FleetMainWithSubs extends FleetMainDef {
  subs: FleetSubDef[];
}

export function getFleetPackage(packageMode: FleetPackageMode): FleetMainWithSubs[] {
  const def = getFleetDefinition(packageMode);
  return def.mains.map((main) => ({ ...main, subs: getFleetSubsForMain(main.key) }));
}
