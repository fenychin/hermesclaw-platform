/**
 * Clawhub 运行时技能中文文档层（2026-10-30 统一管理卡片改造）
 *
 * 目的：让 Clawhub 技能市场与「精选外部插件」（如 Notion MCP）采用同一套
 * 管理卡片交互——中文名称/说明、分类分组、使用指引与触发方式，
 * 消除「两套系统、两套用法」的用户教育成本。
 *
 * 合并规则（clawhub-market.ts）：
 *   - descZh 优先于 DB 中文简介（同步时翻译），优先于 Runtime 英文原文；
 *   - icon 优先于 Runtime emoji（保证每个卡片都有与技能属性相关的独立图标，
 *     不出现多个卡片共用默认 🧩 的情况）；
 *   - 未收录的技能自动归入「其他技能」，说明回退 DB/Runtime 描述，不阻断市场。
 *
 * 内容来源：各技能 SKILL.md 原文（agents-skills-personal）人工翻译打磨。
 */
export interface ClawhubSkillMetaEntry {
  /** 中文显示名（卡片标题；原始技能名以等宽字体作副标题保留） */
  nameZh: string;
  /**
   * 专属图标（emoji）。要求：与技能属性相关，且在全市场 30 个插件中唯一。
   * 前端卡片与详情弹窗均以此为准；Runtime frontmatter 的 emoji 优先于此值。
   */
  icon: string;
  /** 分类键（CLAWHUB_SKILL_CATEGORIES 之一） */
  category: string;
  /** 一句话中文说明（卡片 line-clamp-2 + 详情页首段） */
  descZh: string;
  /** 中文使用指引（详情弹窗分条展示） */
  usageZh: string[];
  /** 触发方式（对话中怎么唤起） */
  trigger: string;
  /**
   * 真实前置依赖 / 能力缺口（可选，仅在有硬性前提或平台差异时填写）。
   * 详情弹窗以「运行前提」区块呈现，避免用户以为插件能凭空完成外部动作。
   */
  requiresZh?: string[];
}

/**
 * 插件六大分类（2026-11-01 插件市场与技能板块对齐改造）：
 *   办公应用 / 实用工具 / 生产力 / 行业效率 / 内容创作 / 其他
 * 对象键序即前端分组展示顺序。
 */
export const CLAWHUB_SKILL_CATEGORIES: Record<string, string> = {
  office: "办公应用",
  utilities: "实用工具",
  productivity: "生产力",
  "industry-efficiency": "行业效率",
  "content-creation": "内容创作",
  other: "其他",
};

export function clawhubCategoryLabel(key?: string | null): string {
  return CLAWHUB_SKILL_CATEGORIES[key ?? "other"] ?? CLAWHUB_SKILL_CATEGORIES.other;
}

/**
 * 通用兜底图标池（2026-11-02）。
 *
 * Runtime 目录是动态的（本地工作区技能 `openclaw-workspace` 也会出现在公开货架），
 * 人工 META 无法穷举。旧行为是未收录技能统一回退默认 🧩，导致货架出现多张
 * 相同默认图标。现改为：未收录技能按名称做稳定散列（同名跨刷新图标不跳变），
 * 从专属图标池取一个图标。
 *
 * 池中刻意排除全部人工收录图标，保证动态条目与人工图标零冲突。
 */
const FALLBACK_ICONS = [
  "🗂️", "📋", "📌", "🧾", "🧮", "📐", "📏", "🗃️",
  "🗄️", "📁", "📂", "💼", "📈", "📉", "🧲", "🔧",
  "🔩", "🧰", "🪄", "📦", "🔖", "🧿", "🔮", "🛰️",
  "🧫", "🧯", "🪞", "🧵", "🧶", "📎", "🔗", "🗓️",
  "⏱️", "⏲️", "📡", "🧷", "🧹", "🪚", "🪤", "🪃",
] as const;

/** 未收录技能的稳定图标（同名恒定，池内不与人工图标冲突） */
export function fallbackSkillIcon(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  return FALLBACK_ICONS[hash % FALLBACK_ICONS.length];
}

/**
 * 下架清单（2026-11-02 插件市场精简决策）。
 *
 * 判定标准：与更强插件功能重叠、或本身只是另一个技能的「快捷入口壳」。
 * 下架语义 = 从市场清单中移除 + 详情/安装接口返回 410（Gone）并给出替代项；
 * 已安装到 DB 的存量记录不受影响（仍可在「个人」库中继续使用/卸载）。
 */
export interface DelistedSkillEntry {
  /** 下架原因（接口返回给前端展示） */
  reason: string;
  /** 替代插件（引导用户改用） */
  successor?: string;
}

export const DELISTED_CLAWHUB_SKILLS: Record<string, DelistedSkillEntry> = {
  "ppt-generator": {
    reason:
      "与「PPTX 生成器」功能重叠且不产出可编辑 .pptx，已下架以收敛为单一 PPT 主入口。",
    successor: "pptx-generator",
  },
  "grill-me": {
    reason:
      "仅为「深度盘问」的快捷入口壳（154 字节），触发短语已并入深度盘问，无需单独安装。",
    successor: "grilling",
  },
};

/** 该技能是否已下架 */
export function isDelistedSkill(name: string): boolean {
  return Object.prototype.hasOwnProperty.call(DELISTED_CLAWHUB_SKILLS, name);
}

/** 读取下架条目（未下架返回 null） */
export function getDelistedSkill(name: string): DelistedSkillEntry | null {
  return DELISTED_CLAWHUB_SKILLS[name] ?? null;
}

/**
 * ClawHub 仓库上游分类/标签 → 六大插件分类（启发式关键词映射，零命中归「其他」）。
 * 供仓库排名榜/搜索结果的动态条目归类使用；人工收录技能以 META 的 category 为准。
 */
export function mapUpstreamPluginCategory(
  categories: string[] | null | undefined
): string {
  const text = (categories ?? []).join(" ").toLowerCase();
  if (!text) return "other";
  if (/(office|document|doc|sheet|slide|pdf|word|excel|note|wiki|email|mail|calendar|zotero)/.test(text)) {
    return "office";
  }
  if (/(industry|trade|commerce|logistics|customs|erp|crm|supply|foreign)/.test(text)) {
    return "industry-efficiency";
  }
  if (/(content|writ|creativ|media|design|image|video|blog|social|marketing|seo)/.test(text)) {
    return "content-creation";
  }
  if (/(productiv|workflow|task|project|code|dev|engineer|program|test|deploy|git|agent)/.test(text)) {
    return "productivity";
  }
  if (/(util|tool|mcp|integrat|search|browser|automation|system|network|security|data|context|memory)/.test(text)) {
    return "utilities";
  }
  return "other";
}

const META: Record<string, ClawhubSkillMetaEntry> = {
  "code-review": {
    nameZh: "双轴代码评审",
    icon: "🕵️",
    category: "productivity",
    descZh: "对指定基线（commit/分支/tag）以来的变更做双轴评审：「规范轴」检查是否遵守仓库既定编码规范，「需求轴」检查是否实现了原始 Issue/PRD 的要求，两路并行评审并排输出结论。",
    usageZh: [
      "告诉我评审基线，如「review since origin/main」或「评审这个分支/PR」",
      "适合合并前自检、PR 审查、进行中改动的过程把关",
      "输出分「规范」与「需求」两栏并排呈现，便于分别确认",
    ],
    trigger: '对话中说 "review since <基线>"、「评审这个分支 / PR」',
    requiresZh: [
      "需要 git 仓库与可解析的评审基线（commit / 分支 / tag）",
      "两轴评审通过平台内置的子代理工具（Agent）隔离执行，各轴上下文互不污染",
      "需求轴需要 issue tracker 配置（缺失时自动跳过并注明「no spec available」）",
    ],
  },
  tdd: {
    nameZh: "测试驱动开发（TDD）",
    icon: "✅",
    category: "productivity",
    descZh: "红 → 绿 → 重构的完整 TDD 循环守则：什么是值得保留的好测试、测试放哪里、常见反模式清单与循环纪律，保证测试先行不流于形式。",
    usageZh: [
      "做新功能或修 Bug 前说「用 TDD 流程」",
      "智能体将严格按「先写失败测试 → 最小实现 → 重构」推进",
      "适合集成测试与回归敏感的核心逻辑",
    ],
    trigger: '对话中说 "tdd"、「测试先行」、"red-green-refactor"',
    requiresZh: ["需要项目已有可运行的测试命令（否则先补测试脚手架）"],
  },
  "diagnosing-bugs": {
    nameZh: "疑难缺陷诊断",
    icon: "🩺",
    category: "productivity",
    descZh: "针对疑难 Bug 与性能回归的结构化诊断循环：分阶段推进（复现 → 定位 → 验证），每个阶段有明确完成标准，杜绝没有证据的瞎猜式修复。",
    usageZh: [
      "附上报错信息/现象描述，说「诊断这个问题」",
      "难以定位的偶发问题、性能劣化尤其适用",
      "诊断结论会先给出证据链，再动手修复",
    ],
    trigger: '对话中说 "diagnose" / "debug this"，或直接报告「XX 挂了/慢了/报错了」',
    requiresZh: ["需要可复现的现象、报错日志或性能数据作为诊断起点"],
  },
  "resolving-merge-conflicts": {
    nameZh: "合并冲突解决",
    icon: "⚔️",
    category: "productivity",
    descZh: "解决进行中的 git merge/rebase 冲突：先还原冲突双方各自的原始意图（读提交信息、PR、关联工单），再基于意图做正确合并，而非机械地取一边。",
    usageZh: [
      "冲突发生时直接说「解决合并冲突」",
      "智能体会先梳理每处冲突的来龙去脉再合并",
      "适合大范围 rebase 或多人并行开发后的整理",
    ],
    trigger: "出现合并/rebase 冲突时说「解决合并冲突」",
    requiresZh: ["仅在存在进行中的 merge / rebase 冲突时可运行"],
  },
  "improve-codebase-architecture": {
    nameZh: "架构改进扫描",
    icon: "🏗️",
    category: "productivity",
    descZh: "扫描代码库找出「可深化」的架构改进机会，产出可视化 HTML 报告；你挑中其中一条后，自动进入盘问流程把改进方案聊清楚。",
    usageZh: [
      "想系统性改善架构时说「扫描架构改进点」",
      "报告呈现全部候选改进项，按价值排序",
      "选中一条后进入逐层盘问，直到方案可落地",
    ],
    trigger: '对话中说 "improve architecture"、「改进代码架构」',
    requiresZh: ["需要可写文件系统以落地 HTML 报告"],
  },
  "codebase-design": {
    nameZh: "深模块设计",
    icon: "🧱",
    category: "productivity",
    descZh: "一套「深模块」设计语言的共同词汇：小接口藏大行为、干净接缝、可测试性优先。在设计与重构代码时提供统一原则，让调用方省力、维护者省心。",
    usageZh: [
      "设计新模块接口、寻找深化机会、决定代码接缝位置时使用",
      "重构讨论中用它统一评估标准（为调用者争取杠杆、为维护者保持局部性）",
      "其他技能在涉及代码结构时也会引用这套词汇",
    ],
    trigger: "讨论模块设计/重构方案时点名「用深模块原则评估」",
    requiresZh: ["配套 DEEPENING.md / DESIGN-IT-TWICE.md 随安装一并注入，无需另行获取"],
  },
  "domain-modeling": {
    nameZh: "领域建模",
    icon: "🧬",
    category: "content-creation",
    descZh: "在设计中主动打磨项目的领域模型：挑战含混术语、构造边界场景、沉淀词汇表与架构决策记录（ADR），让团队与 AI 始终共享同一套业务语言。",
    usageZh: [
      "业务概念出现歧义、术语不统一时使用",
      "重要的领域决策随时记录成 ADR，防止后续返工",
      "与「盘问系列」技能配合效果最佳",
    ],
    trigger: "讨论业务概念/术语分歧时说「更新领域模型」",
    requiresZh: ["配套 ADR-FORMAT.md / CONTEXT-FORMAT.md 随安装一并注入"],
  },
  prototype: {
    nameZh: "一次性原型",
    icon: "🧪",
    category: "productivity",
    descZh: "用「用完即弃」的原型代码回答一个设计问题：验证状态模型或逻辑是否顺手、探索 UI 该长什么样。问题决定原型的形态，原型不追求工程质量。",
    usageZh: [
      "设计拿不准时说「做个原型验证 X」",
      "明确要回答的问题（如「这种状态流转是否好用」），原型围绕问题展开",
      "原型验证完即丢弃，结论沉淀回设计讨论",
    ],
    trigger: '对话中说 "prototype"、「做个原型试试」',
    requiresZh: ["配套 LOGIC.md / UI.md 随安装一并注入"],
  },
  grilling: {
    nameZh: "深度盘问（核心引擎）",
    icon: "🔥",
    category: "utilities",
    descZh: "对你的计划、决策或想法逐支深挖的盘问引擎：一次只问一个问题、每个问题附上推荐答案，沿决策树逐层推进，直到双方达成真正的共享理解。",
    usageZh: [
      "想压力测试自己的想法时使用",
      "每次只回答一个问题，盘问会顺着你的回答继续深入",
      "全部分支走完后产出共识结论",
      "原「盘问模式（快捷入口）」(grill-me) 已并入本技能，触发短语完全保留",
    ],
    trigger:
      '对话中说 "grill"、"grill me"、"盘我"、"压力测试我的想法"',
  },
  "grill-me": {
    nameZh: "盘问模式（快捷入口）",
    icon: "🗣️",
    category: "utilities",
    descZh: "对你的方案或设计发起一场不留情面的深度盘问——「深度盘问」技能的快捷入口，一句话即可开始。",
    usageZh: [
      "说「盘我」+ 你要被检验的方案/计划",
      "适合方案定稿前的最后一道把关",
    ],
    trigger: '对话中说 "grill me"、"盘我"',
    requiresZh: [
      "上游定义为「/grilling 的快捷入口」，需同时安装「深度盘问（核心引擎）」才具备完整盘问流程（本平台不会自动展开技能内的斜杠引用）",
    ],
  },
  "grill-with-docs": {
    nameZh: "盘问并沉淀文档",
    icon: "📑",
    category: "utilities",
    descZh: "盘问 + 领域建模的组合：在深度盘问的同时，随讨论沉淀 ADR（架构决策记录）与术语表——适合正式的方案评审会，聊完文档也成型了。",
    usageZh: [
      "重要设计评审前使用，边盘问边出正式文档",
      "结论自动归档为 ADR 与词汇表，后续会话可引用",
    ],
    trigger: '对话中说 "grill with docs"、「带文档盘问」',
    requiresZh: [
      "需同时安装「深度盘问（核心引擎）」与「领域建模」两个技能（上游为两者的组合入口）",
      "需要可写工作区以落地 ADR 与术语表文件",
    ],
  },
  "ask-matt": {
    nameZh: "技能顾问",
    icon: "🧭",
    category: "utilities",
    descZh: "不知道该用哪个技能时，描述你的场景，它会在技能库中路由出最合适的一个，并告诉你该怎么用——技能体系的入口向导。",
    usageZh: [
      "描述你当前要做的事，问「该用哪个技能」",
      "它会推荐技能并给出确切的唤起方式",
    ],
    trigger: "对话中描述场景并问「有没有合适的技能」",
  },
  triage: {
    nameZh: "议题分拣",
    icon: "🚦",
    category: "utilities",
    descZh: "让积压的议题（Issue）与外部 PR 走过一套分拣状态机：分类、核实真实性、必要时盘问澄清，最终产出「智能体可直接开工」的任务简报。",
    usageZh: [
      "Issue/PR 积压时说「分拣一下」",
      "每条议题会被归类、验证并生成处理简报",
      "简报可直接交给实现类技能开工",
    ],
    trigger: '对话中说 "triage"、「分拣议题」',
    requiresZh: [
      "前置：先运行「工程技能初始化」配置工单跟踪器与分拣标签",
      "配套 AGENT-BRIEF.md / OUT-OF-SCOPE.md 随安装一并注入",
    ],
  },
  implement: {
    nameZh: "按规格实现",
    icon: "🔨",
    category: "productivity",
    descZh: "依据规格说明书（spec）或一组工单落地编码实现——按既定 spec 执行，不重新发散讨论，保证「聊清楚的」和「写出来的」一致。",
    usageZh: [
      "先用「对话转规格」或「拆分工单」生成 spec/工单",
      "然后说「按 spec 实现」进入执行",
      "实现过程严格对照规格，不擅自扩 scope",
    ],
    trigger: '对话中说 "implement"、「按 spec 实现」',
    requiresZh: [
      "前置：需要已确认的 spec 或工单，否则会先要求补齐",
      "上游正文会调用 /tdd 与 /code-review，建议一并安装这两个技能（本平台不会自动展开技能内的斜杠引用）",
    ],
  },
  "to-spec": {
    nameZh: "对话转规格",
    icon: "📄",
    category: "productivity",
    descZh: "把当前对话沉淀成一份规格说明书（PRD）并发布到项目工单跟踪器——不做盘问，只综合你们已经讨论清楚的内容，聊完即成文。",
    usageZh: [
      "讨论充分后说「转成 spec」",
      "它只汇总已有共识，不会反过来追问",
      "产出的 spec 可继续用「拆分工单」细化",
    ],
    trigger: '对话中说 "to spec"、「把刚才的讨论转成规格」',
    requiresZh: ["前置：工单跟踪器需已配置（运行「工程技能初始化」）"],
  },
  "to-tickets": {
    nameZh: "拆分工单",
    icon: "🎫",
    category: "productivity",
    descZh: "把计划、spec 或当前对话拆解为一组「曳光弹」工单：每张工单小而可验证，并声明彼此的阻塞依赖，发布到已配置的工单跟踪器。",
    usageZh: [
      "有计划或 spec 后说「拆成工单」",
      "每张工单自带依赖关系（blocked-by），可按序执行",
      "拆好的工单交给「按规格实现」逐张完成",
    ],
    trigger: '对话中说 "to tickets"、「拆成工单」',
    requiresZh: ["前置：工单跟踪器需已配置（运行「工程技能初始化」）"],
  },
  handoff: {
    nameZh: "会话交接",
    icon: "📤",
    category: "utilities",
    descZh: "把当前对话压缩成一份交接文档，让下一个全新会话无缝接续工作——文档保存到系统临时目录而非工作区，不污染仓库。",
    usageZh: [
      "会话快满、或要换一个会话继续时说「做一次交接」",
      "告知下一个会话的用途，交接文档会围绕它组织",
      "新会话开头引用交接文档即可继续",
    ],
    trigger: '对话中说 "handoff"、「交接给下一个会话」',
    requiresZh: ["交接文档写入系统临时目录，不落工作区（避免污染仓库）"],
  },
  wayfinder: {
    nameZh: "大型工程导航",
    icon: "🗺️",
    category: "productivity",
    descZh: "规划超出单会话容量的大块工作：在工单跟踪器上建立「决策工单」共享地图，逐张解决，直到通往目标的路完全清晰再动工——先找路，再赶路。",
    usageZh: [
      "工作量大到不知从哪下手时使用",
      "它把未知问题拆成一张张「决策工单」，逐个敲定",
      "路线图全部清晰后，再转入实现类技能执行",
    ],
    trigger: '对话中说 "wayfinder"、「帮我规划这个大工程」',
    requiresZh: ["前置：工单跟踪器需已配置（运行「工程技能初始化」）"],
  },
  research: {
    nameZh: "高可信源调研",
    icon: "🔬",
    category: "content-creation",
    descZh: "启动后台研究代理，对照高可信一手来源（官方文档、API 资料）调查问题，并把结论沉淀为仓库内的 Markdown 研究笔记——你无需停下手中的工作。",
    usageZh: [
      "派发调研任务：「帮我调研 X」，它转入后台执行",
      "产出为结构化研究笔记（含来源引用），落库可检索",
      "适合技术选型取证、文档/API 事实核查",
    ],
    trigger: '对话中说 "research X"、「帮我调研一下」',
    requiresZh: [
      "上游依赖后台研究代理（background agent）；本平台改用当前会话 + 联网检索同步执行",
      "需要可写工作区以落地 Markdown 研究笔记",
    ],
  },
  "multi-search-engine": {
    nameZh: "多引擎检索",
    icon: "🌐",
    category: "utilities",
    descZh: "并行调用多个搜索引擎并聚合结果：比单源检索覆盖面更广，适合资料普查、交叉验证与「一处搜不到」的长尾问题。",
    usageZh: [
      "需要扩大召回或交叉验证时说「多引擎搜一下 X」",
      "结果按来源聚合呈现，便于比对",
    ],
    trigger: "对话中说「多引擎搜索 / 多渠道检索 X」",
    requiresZh: [
      "本平台不提供上游示例中的 web_fetch 工具；安装时已自动改写为「navigate + extract_text」浏览器链路（见 SKILL.md 顶部「平台适配说明」）",
      "系统在检测到需要最新数据时会自动注入联网检索结果，可直接引用，无需重复抓取",
      "多引擎并发受网络与配额限制，单源失败不影响其余结果",
    ],
  },
  "find-skills": {
    nameZh: "技能发现",
    icon: "🔎",
    category: "utilities",
    descZh: "在开放技能生态中发现并安装新技能：当你想知道「能不能做 X」「有没有现成技能」时，它负责找候选、评估并给出安装建议。",
    usageZh: [
      "问「有没有能做 X 的技能」",
      "它会给出候选技能与获取方式",
      "找到后配合技能市场完成安装",
    ],
    trigger: '对话中说 "find a skill for X"、「找个能做 X 的技能」',
    requiresZh: ["依赖 ClawHub 插件市场可访问（本页即安装入口）"],
  },
  teach: {
    nameZh: "工作区导师",
    icon: "🎓",
    category: "utilities",
    descZh: "在本工作区内教你一项新技能或概念——有状态的多轮教学，跨会话跟踪你的学习进度，按你的节奏推进。",
    usageZh: [
      "说「教我 X」开启一个学习主题",
      "教学内容会结合工作区里的真实代码/文档举例",
      "进度跨会话保留，可随时继续",
    ],
    trigger: '对话中说 "teach me X"、「教我……」',
    requiresZh: ["配套 4 份格式文档（GLOSSARY / LEARNING-RECORD / MISSION / RESOURCES）随安装一并注入"],
  },
  "writing-great-skills": {
    nameZh: "技能写作规范",
    icon: "📘",
    category: "utilities",
    descZh: "编写与修订技能（SKILL.md）的根参考：让技能「可预测」的词汇与原则——同样的过程每次都走同一条路，是技能质量的唯一判据。",
    usageZh: [
      "自己写/改 SKILL.md 时，要求智能体「按技能写作规范审查」",
      "适用于技能创建、重构与可预测性诊断",
    ],
    trigger: "写或审查 SKILL.md 时引用本规范",
    requiresZh: ["配套 GLOSSARY.md 随安装一并注入"],
  },
  "setup-matt-pocock-skills": {
    nameZh: "工程技能初始化",
    icon: "⚙️",
    category: "utilities",
    descZh: "为本工作区配置工程技能套件的运行环境：初始化工单跟踪器、分拣标签词汇与领域文档布局。其他工程技能首次使用前应先运行一次。",
    usageZh: [
      "首次启用本套工程技能时运行一次即可",
      "完成工单跟踪器与标签词汇的配置",
      "后续技能（分拣/拆单/实现等）依赖这套配置",
    ],
    trigger: '对话中说 "setup skills"、「初始化工程技能配置」',
    requiresZh: [
      "需要可写工作区以落地领域文档、工单跟踪器与分拣标签配置",
      "配套 domain.md / issue-tracker-*.md / triage-labels.md 随安装一并注入",
    ],
  },
  "ppt-generator": {
    nameZh: "演示文稿生成",
    icon: "🎬",
    category: "office",
    descZh: "把主题或已有材料生成结构完整、可直接放映的演示文稿（PPT / 网页幻灯片）：先定叙事骨架与页面节奏，再逐页填充内容与视觉，输出可交付的幻灯片文件。",
    usageZh: [
      "说「用 X 主题做个 N 页 PPT」，并给出受众与场合",
      "可以提供大纲、文档或数据，它先梳理叙事线再生成页面",
      "适合工作汇报、方案宣讲、课程讲义",
    ],
    trigger: '对话中说 "做个 PPT"、「生成演示文稿」',
    requiresZh: [
      "需要可写工作区以落地生成的幻灯片文件",
      "若运行环境缺少幻灯片渲染依赖，会降级为结构化大纲 + 每页文案（如实告知，不假装已生成文件）",
    ],
  },
  "Self-Improving + Proactive Agent": {
    nameZh: "自进化主动助理",
    icon: "🧠",
    category: "productivity",
    descZh: "让助理在长期协作中自我进化：把每次任务的经验沉淀为可复用的规则与记忆，主动发现「该做而未做」的事并提前推进，同时用明确边界约束避免越权。",
    usageZh: [
      "长期使用同一工作区时启用，让它随协作累积经验",
      "它会主动提醒待办、追踪未闭环事项并给出下一步建议",
      "边界规则来自配套的 setup / learning / boundaries 文档",
    ],
    trigger: '对话中说 "self-improve"、「主动跟进这件事」',
    requiresZh: [
      "需要长期记忆写入能力（经验沉淀到记忆而非仅当轮上下文）",
      "配套 setup.md / learning.md / boundaries.md / operations.md / memory-template.md / heartbeat-rules.md 随安装一并注入",
    ],
  },
  /**
   * 本地工作区技能（source=openclaw-workspace）也会出现在运行时目录里，
   * 同样需要专属图标 / 中文卡片，避免落到默认图形与「其他」分类。
   */
  "pptx-generator": {
    nameZh: "PPTX 生成器（JSON 驱动）",
    icon: "📽️",
    category: "office",
    descZh: "JSON 驱动的标准可编辑 PPTX 生成：11 种幻灯片类型、5 套配色，支持图表 / 表格 / 时间线 / 图片，输出可直接编辑的 .pptx 文件。",
    usageZh: [
      "给出结构化 JSON 大纲（或让智能体先整理），交由本技能渲染为 .pptx",
      "按需选择幻灯片类型与配色方案，图表/表格/时间线自动排版",
      "适合批量生成标准化汇报与培训材料",
    ],
    trigger: '对话中说「用 pptx-generator 生成 PPT」、「JSON 转 PPTX」',
    requiresZh: [
      "依赖运行环境提供 python3（当前运行时检测为缺失，安装后仍不可直接执行）",
      "需要可写工作区以落地 .pptx 文件",
    ],
  },
  "汇报PPT助手": {
    nameZh: "汇报 PPT 助手",
    icon: "🎞️",
    category: "office",
    descZh: "规划并制作课程 / 工作 / 项目汇报与答辩 PPT：根据主题、时长、人员分工与参考资料，先生成页面框架、章节分配与逐页讲稿要点，确认后再按指定主题与视觉风格生成演示文件。",
    usageZh: [
      "说「做个汇报 PPT」，并给出主题、时长、听众与分工",
      "先确认页面框架与逐页讲稿要点，再进入视觉生成阶段",
      "适合课程汇报、答辩、项目复盘等场景",
    ],
    trigger: '对话中说「做个汇报 PPT」、「帮我规划汇报大纲」',
    requiresZh: [
      "生成幻灯片文件阶段需要可用的幻灯片渲染能力；缺失时会停在已确认的框架 + 逐页讲稿",
    ],
  },
};

export default META;
