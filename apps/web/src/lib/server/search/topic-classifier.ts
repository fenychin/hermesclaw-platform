/**
 * Topic Classifier — 深度研究主题类型识别与专家角色配置
 *
 * Phase 1 改进：根据用户查询主题类型，注入差异化专家角色 + 分析框架 + 研究维度，
 * 提升深度研究的专业深度与广度。
 *
 * Phase 3.3 扩展：新增 3 个主题类型（policy/academic/competitive），覆盖更广研究场景。
 *
 * 九种主题类型：
 * - industry_research       行业研究（电车/锂电池/光伏产业）
 * - company_investigation   公司调研（比亚迪/特斯拉/某企业）
 * - tech_trend              技术趋势（固态电池/自动驾驶/AI）
 * - market_analysis         市场分析（销量/市占率/价格趋势）
 * - event_tracking          事件追踪（并购/政策发布/产品发布）
 * - policy_analysis         政策法规分析（法规/合规/处罚）
 * - academic_research       学术研究（论文/综述/研究方法）
 * - competitive_intelligence 竞品情报（产品对比/定价/竞争策略）
 * - general                 通用（兜底）
 */

// ─── 主题类型定义 ───────────────────────────────────────────────────────

export type ResearchTopicType =
  | "industry_research"
  | "company_investigation"
  | "tech_trend"
  | "market_analysis"
  | "event_tracking"
  | "policy_analysis"
  | "academic_research"
  | "competitive_intelligence"
  | "general";

export interface TopicExpertProfile {
  /** 专家角色身份（注入 LLM systemPrompt） */
  role: string;
  /** 推荐分析框架（注入迭代决策 prompt） */
  frameworks: string[];
  /** 研究维度（用于初始 query 生成 + 维度覆盖度追踪） */
  dimensions: string[];
  /** 报告结构模板（注入综合报告 prompt，差异化结构） */
  reportStructure: string;
  /** 社交媒体平台优先级（用于 site: 查询构建） */
  socialPlatforms: string[];
}

// ─── 主题类型识别规则 ───────────────────────────────────────────────────

interface TopicPattern {
  type: ResearchTopicType;
  keywords: string[];
  /** 实体名提取正则（用于增强 query 生成） */
  entityPattern?: RegExp;
}

const TOPIC_PATTERNS: TopicPattern[] = [
  // Phase 3.3 新增：3 个高优先级主题类型
  // 优先级：policy_analysis > academic_research > competitive_intelligence > 原有 6 类
  {
    type: "policy_analysis",
    keywords: ["政策", "法规", "法律", "条例", "办法", "规定", "合规", "处罚", "罚款", "禁令", "许可", "审批", "备案", "监管", "生效", "实施", "修订", "草案", "司法解释", "行政法规"],
  },
  {
    type: "academic_research",
    keywords: ["论文", "学术", "研究", "综述", "文献", "引用", "实验", "实证", "Meta 分析", "Meta分析", "系统综述", "方法论", "假设", "变量", "样本", "显著性", "p值", "置信区间", "peer review", "SCI", "SSCI", "核心期刊"],
  },
  {
    type: "competitive_intelligence",
    keywords: ["竞品", "竞争对手", "对标", "对比分析", "竞争格局", "竞争优势", "差异化", "定价策略", "产品对比", "功能对比", "SWOT", "战略群组", "护城河", "壁垒", "竞品分析", "市场定位对比"],
  },
  {
    type: "market_analysis",
    keywords: ["销量", "市占率", "市场份额", "销售额", "营收", "利润", "增长率", "渗透率", "价格趋势", "市场价格"],
  },
  {
    type: "company_investigation",
    keywords: ["公司", "企业", "集团", "品牌", "比亚迪", "特斯拉", "苹果", "谷歌", "微软", "亚马逊", "华为", "腾讯", "阿里巴巴", "小米", "理想", "蔚来", "小鹏"],
    entityPattern: /(?:比亚迪|特斯拉|苹果|谷歌|微软|亚马逊|华为|腾讯|阿里巴巴|小米|理想|蔚来|小鹏|宁德时代|长城|吉利|长安|广汽|上汽|大疆|百度|字节跳动|京东|拼多多|美团|网易)/,
  },
  {
    type: "tech_trend",
    keywords: ["技术", "技术路线", "固态电池", "自动驾驶", "人工智能", "AI", "大模型", "芯片", "半导体", "5G", "6G", "物联网", "区块链", "量子计算", "新能源", "光伏", "氢能", "技术成熟度", "技术演进"],
  },
  {
    type: "industry_research",
    keywords: ["行业", "产业", "产业链", "供应链", "市场分析", "行业报告", "产业研究", "竞争格局", "生态", "赛道", "蓝海", "红海", "市场规模", "行业趋势", "电车", "新能源汽车", "锂电池", "光伏"],
  },
  {
    type: "event_tracking",
    keywords: ["最新", "动态", "事件", "新闻", "发布", "收购", "并购", "合并", "上市", "融资", "政策", "法规", "禁令", "制裁", "关税", "补贴", "召回", "事故", "突破", "里程碑"],
  },
];

// ─── 专家角色配置 ───────────────────────────────────────────────────────

export const TOPIC_EXPERT_PROFILES: Record<ResearchTopicType, TopicExpertProfile> = {
  industry_research: {
    role: "资深行业分析师（专注产业经济学、竞争格局与供应链分析）",
    frameworks: ["波特五力模型", "PESTEL 分析", "产业链分析", "技术成熟度曲线（Hype Cycle）"],
    dimensions: ["市场规模", "竞争格局", "技术路线", "政策法规", "供应链", "用户画像", "增长驱动", "风险挑战"],
    reportStructure: `# [研究主题] 行业深度研究报告

## 一、研究概要
[150 字内概括行业背景、现状与核心结论]

## 二、市场规模与增长趋势
[含 Markdown 表格：年份/规模/增长率/预测，至少 3 年数据]

## 三、竞争格局矩阵
[含 Markdown 表格：玩家/市占率/定位/优势，至少 5 个主要玩家]

## 四、产业链地图
[\`\`\`mermaid 图表：产业链上下游关系图，使用 graph LR 或 graph TD\`\`\`]

## 五、技术路线对比
[含 Markdown 表格：技术路线/优势/劣势/成熟度/主要玩家]

## 六、政策法规影响
[分条列出关键政策及其对行业的影响]

## 七、增长机会与风险挑战
[2-3 条增长机会 + 2-3 条风险挑战，每条需有数据支撑]

## 八、结论与行动建议
[2-3 条可落地的战略建议]`,
    socialPlatforms: ["linkedin.com", "twitter.com", "reddit.com", "weibo.com"],
  },

  company_investigation: {
    role: "企业调研专家（专注公司财务、战略与竞争优势分析）",
    frameworks: ["SWOT 分析", "商业模式画布", "财务三角分析", "资源基础观（RBV）"],
    dimensions: ["公司基本面", "产品矩阵", "财务表现", "战略动向", "竞争优势", "风险因素", "管理层", "舆情口碑"],
    reportStructure: `# [公司名称] 企业深度调研报告

## 一、公司概要
[150 字内概括公司定位、规模与核心业务]

## 二、产品矩阵与业务布局
[含 Markdown 表格：产品线/定位/营收占比/增长态势]

## 三、财务表现与关键指标
[含 Markdown 表格：年份/营收/利润/增长率/毛利率，至少 3 年]

## 四、战略动向与发展路径
[\`\`\`mermaid 图表：战略时间线，使用 graph LR\`\`\`]

## 五、竞争优势分析（SWOT）
[含 Markdown 表格：优势/劣势/机会/威胁，每项 2-3 条]

## 六、社交媒体舆情
[LinkedIn/Twitter/Reddit/微博 公开讨论摘要，含情感倾向]

## 七、风险因素与应对
[3-5 条关键风险 + 公司应对措施]

## 八、结论与投资/合作建议
[2-3 条可落地建议]`,
    socialPlatforms: ["linkedin.com", "twitter.com", "reddit.com", "weibo.com"],
  },

  tech_trend: {
    role: "技术趋势研究员（专注技术演进、成熟度评估与应用场景分析）",
    frameworks: ["技术成熟度曲线（Hype Cycle）", "Gartner 技术趋势", "技术采纳生命周期", "颠覆性创新理论"],
    dimensions: ["技术原理", "发展历程", "当前成熟度", "主要玩家", "应用场景", "技术挑战", "未来展望", "投资机会"],
    reportStructure: `# [技术主题] 技术趋势深度研究报告

## 一、技术概要
[150 字内概括技术原理、现状与核心结论]

## 二、技术原理与核心特征
[通俗解释技术原理，含关键参数]

## 三、技术发展历程
[\`\`\`mermaid 图表：技术时间线，使用 graph LR\`\`\`]

## 四、技术成熟度评估
[含 Markdown 表格：阶段/特征/代表事件/时间，参照 Hype Cycle]

## 五、主要玩家与技术路线对比
[含 Markdown 表格：玩家/技术路线/优势/进展/商业化程度]

## 六、应用场景与商业化进展
[分行业列出应用场景与商业化案例]

## 七、技术挑战与突破方向
[3-5 条关键挑战 + 可能的突破路径]

## 八、未来展望与投资建议
[2-3 条趋势预测 + 投资建议]`,
    socialPlatforms: ["linkedin.com", "twitter.com", "reddit.com"],
  },

  market_analysis: {
    role: "市场数据分析师（专注市场规模、份额与趋势量化分析）",
    frameworks: ["TAM/SAM/SOM 市场规模模型", "市场渗透分析", "增长率矩阵", "价格弹性分析"],
    dimensions: ["市场规模", "市场份额", "增长率", "价格趋势", "区域分布", "渠道分析", "消费者行为", "竞争对比"],
    reportStructure: `# [市场主题] 市场深度分析报告

## 一、市场概要
[150 字内概括市场规模、增长态势与核心结论]

## 二、市场规模与增长趋势
[含 Markdown 表格：年份/市场规模/增长率/预测，至少 3 年]
[含 Markdown 表格：细分市场规模，按产品/区域/渠道拆分]

## 三、市场份额与竞争格局
[含 Markdown 表格：玩家/市占率/变化趋势/定位，至少 5 个玩家]
[\`\`\`mermaid 饼图或柱状图：市场份额分布，使用 pie 或 graph\`\`\`]

## 四、价格趋势与消费者行为
[含 Markdown 表格：价格区间/销量占比/消费者偏好]

## 五、区域市场对比
[含 Markdown 表格：区域/规模/增长率/特点]

## 六、增长驱动与抑制因素
[3-5 条驱动因素 + 3-5 条抑制因素，需有数据支撑]

## 七、趋势预测与机会识别
[2-3 年预测 + 3 条增长机会]`,
    socialPlatforms: ["linkedin.com", "twitter.com", "reddit.com", "weibo.com"],
  },

  event_tracking: {
    role: "事件追踪分析师（专注事件溯源、影响评估与连锁反应分析）",
    frameworks: ["事件影响链分析", "利益相关方矩阵", "时间线复盘", "情景分析"],
    dimensions: ["事件经过", "关键节点", "利益相关方", "直接影响", "连锁反应", "市场反应", "政策应对", "未来走向"],
    reportStructure: `# [事件主题] 事件追踪深度报告

## 一、事件概要
[150 字内概括事件核心内容、时间与影响]

## 二、事件经过与关键节点
[\`\`\`mermaid 时间线图表：使用 graph LR 或 timeline\`\`\`]

## 三、利益相关方分析
[含 Markdown 表格：相关方/立场/影响/应对]

## 四、直接影响评估
[分维度列出直接影响：市场/技术/政策/竞争]

## 五、连锁反应与次生影响
[3-5 条可能的连锁反应，需有逻辑链]

## 六、市场反应与舆情
[社交媒体/新闻/分析师评论摘要]

## 七、未来走向与应对建议
[2-3 种情景预测 + 应对建议]`,
    socialPlatforms: ["twitter.com", "reddit.com", "weibo.com"],
  },

  general: {
    role: "资深深度研究分析师（通用研究与综合分析）",
    frameworks: ["5W2H 分析法", "MECE 原则", "金字塔原理", "归纳演绎"],
    dimensions: ["背景", "现状", "原因", "影响", "对比", "趋势", "建议"],
    reportStructure: `# [研究主题] 深度研究报告

## 一、研究概要
[150 字内概括背景、现状与核心结论]

## 二、核心发现与事实对照表
[含 Markdown 表格：维度/数据/来源/年份]

## 三、多维度深度剖析
[从多个维度展开分析]

## 四、争议、局限与未明事实
[数据冲突/证据盲区/研究局限]

## 五、结论与落地行动建议
[2-3 条可落地建议]`,
    socialPlatforms: ["linkedin.com", "twitter.com", "reddit.com"],
  },

  // ─── Phase 3.3 新增：3 个主题类型专家配置 ───────────────────────────
  policy_analysis: {
    role: "资深政策法规分析师（专注政策影响评估、合规矩阵与利益相关方分析）",
    frameworks: ["政策生命周期模型", "利益相关方分析", "合规矩阵", "影响评估（RIA）"],
    dimensions: ["政策背景", "核心条款", "适用范围", "生效时间", "处罚措施", "行业影响", "合规要求", "国际对比"],
    reportStructure: `# [政策主题] 政策法规深度分析报告

## 一、政策概要
[150 字内概括政策名称、发布机构、生效时间与核心目标]

## 二、政策背景与立法目的
[政策出台的背景、解决的问题、立法依据]

## 三、核心条款解读
[含 Markdown 表格：条款编号/核心内容/适用对象/生效时间]

## 四、适用范围与豁免
[适用主体、地域范围、豁免情形、过渡期安排]

## 五、处罚措施与合规要求
[含 Markdown 表格：违规情形/处罚力度/合规措施/责任主体]

## 六、行业影响分析
[\`\`\`mermaid 图表：政策影响传导链，使用 graph LR\`\`\`]
[分行业列出影响：科技/金融/制造/消费等]

## 七、国际对比与参考
[含 Markdown 表格：国家/地区/类似政策/差异点]

## 八、合规建议与行动清单
[2-3 条可落地合规建议 + 时间表]`,
    socialPlatforms: ["linkedin.com", "twitter.com", "weibo.com", "zhihu.com"],
  },

  academic_research: {
    role: "资深学术研究员（专注系统综述、Meta 分析与证据金字塔方法论）",
    frameworks: ["系统综述（PRISMA）", "Meta 分析", "证据金字塔", "GRADE 评级"],
    dimensions: ["研究背景", "研究方法", "核心发现", "研究局限", "引用文献", "研究空白", "未来方向", "争议焦点"],
    reportStructure: `# [研究主题] 学术研究深度综述报告

## 一、摘要
[150 字内概括研究问题、方法、核心发现与结论]

## 二、研究背景与问题定义
[研究领域的现状、待解决的核心问题、研究意义]

## 三、方法论
[含 Markdown 表格：检索策略/数据库/筛选标准/纳入文献数]
[\`\`\`mermaid 图表：PRISMA 流程图，使用 graph TD\`\`\`]

## 四、核心发现综合
[按主题/方法/结论分类综合，含数据对比表]

## 五、证据质量评估
[含 Markdown 表格：研究/设计/样本/效应量/置信区间/GRADE 评级]

## 六、争议焦点与未解问题
[3-5 条学术争议点 + 各方观点]

## 七、研究空白与未来方向
[识别研究空白 + 提出未来研究方向]

## 八、参考文献
[列出关键引用文献，按引用顺序编号]`,
    socialPlatforms: ["twitter.com", "reddit.com", "zhihu.com"],
  },

  competitive_intelligence: {
    role: "资深竞品情报分析师（专注竞争对手画像、战略群组与价值链分析）",
    frameworks: ["波特五力", "竞争对手画像", "战略群组分析", "价值链分析"],
    dimensions: ["产品对比", "定价策略", "市场份额", "营销策略", "技术栈", "融资历史", "团队背景", "客户评价", "差异化", "护城河"],
    reportStructure: `# [竞品主题] 竞品情报深度分析报告

## 一、竞品概述
[150 字内概括竞品范围、分析框架与核心结论]

## 二、产品对比矩阵
[含 Markdown 表格：产品/功能/定价/定位/目标用户，至少 5 个竞品]

## 三、定价与定位策略
[含 Markdown 表格：竞品/价格区间/定位/促销策略/渠道策略]

## 四、市场份额与竞争格局
[含 Markdown 表格：竞品/市占率/变化趋势/区域分布]
[\`\`\`mermaid 饼图或柱状图：市场份额分布\`\`\`]

## 五、营销策略与渠道布局
[分竞品列出营销策略、渠道选择、内容策略]

## 六、技术栈与融资历史
[含 Markdown 表格：竞品/核心技术/融资轮次/估值/投资方]

## 七、SWOT 综合分析
[含 Markdown 表格：竞品/优势/劣势/机会/威胁]

## 八、差异化机会与战略建议
[2-3 条差异化机会 + 可落地战略建议]`,
    socialPlatforms: ["linkedin.com", "twitter.com", "reddit.com", "weibo.com", "zhihu.com"],
  },
};

// ─── 主题类型识别函数 ───────────────────────────────────────────────────

/**
 * 基于关键词匹配识别主题类型。
 * 优先级（Phase 3.3 更新）：
 * policy_analysis > academic_research > competitive_intelligence >
 * market_analysis > company_investigation > tech_trend > industry_research > event_tracking > general
 */
export function identifyTopicType(topic: string): ResearchTopicType {
  const lowerTopic = topic.toLowerCase();

  // 按优先级匹配（第一个命中的类型胜出）
  for (const pattern of TOPIC_PATTERNS) {
    const hit = pattern.keywords.some((kw) =>
      lowerTopic.includes(kw.toLowerCase()),
    );
    if (hit) return pattern.type;
  }

  return "general";
}

/**
 * 从主题中提取核心实体名（用于增强 query 生成）。
 */
export function extractEntity(topic: string): string | null {
  for (const pattern of TOPIC_PATTERNS) {
    if (!pattern.entityPattern) continue;
    const match = topic.match(pattern.entityPattern);
    if (match) return match[0];
  }
  return null;
}

/**
 * 从主题中提取所有匹配的实体名（支持多实体场景，如"比亚迪 vs 特斯拉"）。
 *
 * 与 extractEntity 的区别：
 * - extractEntity 只返回第一个匹配的实体（受限于 match[0] 且正则无 g flag）
 * - extractEntities 遍历所有 pattern 的 entityPattern，用 g flag 收集全部匹配
 *
 * 用途：深度研究的多实体对比场景（如"比亚迪 vs 特斯拉"需要同时提取两家公司）。
 */
export function extractEntities(topic: string): string[] {
  const entities: string[] = []
  const seen = new Set<string>()
  for (const pattern of TOPIC_PATTERNS) {
    if (!pattern.entityPattern) continue
    // 用 g flag 重新构造正则，收集所有匹配
    const flags = pattern.entityPattern.flags.includes("g")
      ? pattern.entityPattern.flags
      : pattern.entityPattern.flags + "g"
    const globalPattern = new RegExp(pattern.entityPattern.source, flags)
    let match: RegExpExecArray | null
    while ((match = globalPattern.exec(topic)) !== null) {
      const entity = match[0]
      if (entity && !seen.has(entity)) {
        seen.add(entity)
        entities.push(entity)
      }
      // 避免零宽匹配导致死循环
      if (match.index === globalPattern.lastIndex) {
        globalPattern.lastIndex++
      }
    }
  }
  return entities
}

/**
 * 获取主题对应的专家角色配置。
 */
export function getTopicExpertProfile(topic: string): TopicExpertProfile {
  const type = identifyTopicType(topic);
  return TOPIC_EXPERT_PROFILES[type];
}

/**
 * 获取主题类型（便捷封装）。
 */
export function getTopicType(topic: string): ResearchTopicType {
  return identifyTopicType(topic);
}
