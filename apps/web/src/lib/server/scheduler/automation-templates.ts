/**
 * 模板分组（对应自动化页面 UI 卡片分类）
 * v3.00.20.02-beta：与 /workspace/automations 重构后的分组保持一致
 */
export type AutomationCategory = "news" | "productivity" | "research" | "lifestyle" | "development";

/**
 * 自动化任务模板 manifest（M11.3 Phase 3 v3.43.00-dev）
 *
 * 三域归属：Industry Pack Layer（行业插件层资产）
 * —— Phase 3 以 lib/server 静态 manifest 形式实现，Phase 4 将迁移至 Industry Pack
 *
 * v3.00.18.04-beta 优化:
 *   - 每张模板补充 brandKeywordsPlaceholder(品牌关键词占位提示)
 *   - 每张模板补充 notifyChannelsDefault(默认通知通道)
 *   - 每张模板补充 executionHint(执行说明,告知用户具体执行动作)
 *   - 细化 inputTemplate,使 LLM 与搜索引擎能生成更精准的查询
 *
 * v3.00.20.02-beta 重构:
 *   - 新增 category 字段：用于自动化页面分组展示（新闻 / 生产力 / 开发）
 *   - 新增 instructionPrompt 字段：直接给到 AI 的口语化指令模板
 *     （替代原本的 description 作为创建表单的"指令"默认文本）
 *
 * 治理依据：
 *   - AGENTS.md §2.3：Industry Pack 通过 manifest 装载，仅通过公开 schema 注入资产
 *   - AGENTS.md §4.2：允许被 Level 2/3 评估与提案系统自动修改的对象包括 WorkflowTemplate / SkillBinding
 */

export type AutomationRiskLevel = "low" | "medium" | "high";
export type AutomationLevel = "L1" | "L2" | "L3" | "L4";

/**
 * v3.00.18.04-beta: 通知通道默认值,与 webhook-alarm-dispatcher.ScheduleNotifyChannel 对齐
 */
export type NotifyChannelDefault = "email" | "webhook" | "feishu" | "wecom" | "openclaw";

export interface AutomationTemplate {
  /** 模板唯一 ID */
  id: string;
  /** 显示标题 */
  title: string;
  /** 描述(执行动作与价值,用于 UI 展示) */
  description: string;
  /** lucide icon 名（前端按名查找） */
  icon: string;
  /** 默认 cron 表达式（5 段 unix cron） */
  defaultCron: string;
  /** 默认 cron 人类可读标签 */
  defaultCronLabel: string;
  /** 风险等级 */
  riskLevel: AutomationRiskLevel;
  /** 需要的自动化授权等级 */
  requiredAutomationLevel: AutomationLevel;
  /** 关联能力 key（用于路由到对应 skill / workflow） */
  capabilityKey: string;
  /** 关联 WorkflowTemplate ID（用于启动 WorkflowRun；null 表示仅记录不启动） */
  targetWorkflowTemplateId: string | null;
  /** 输入模板（填充 TaskEnvelope.input） */
  inputTemplate: Record<string, unknown>;
  /** 是否启用 */
  enabled: boolean;

  // ============================================================
  // v3.00.20.02-beta 新增字段
  // ============================================================
  /**
   * 模板分组（用于自动化页面卡片分类）
   * - news：新闻类（AI 新闻、舆情、竞品、行情）
   * - productivity：生产率类（邮件、回顾、计划、任务）
   * - research：研究类（竞品观察、论文、深度探索）
   * - lifestyle：生活方式类（健身、膳食、语言）
   * - development：开发类（安全、Bug、测试、变更）
   */
  category: AutomationCategory;
  /**
   * 口语化 AI 指令模板（创建表单中"指令"文本框默认值）
   * —— 比 description 更接近"你想让 AI 做什么"
   * —— 用户在创建弹窗里可以直接修改
   */
  instructionPrompt: string;

  // ============================================================
  // v3.00.18.04-beta 新增字段 — 细化可执行落地
  // ============================================================
  /**
   * 品牌关键词占位提示(前端表单 placeholder)。
   * null 表示此模板不需要品牌关键词(如 bug-scan / test-coverage)。
   * 非空字符串将作为输入框的 placeholder 引导用户填写。
   */
  brandKeywordsPlaceholder: string | null;
  /**
   * 默认通知通道(创建任务时的默认勾选)。
   * 用户可在表单中修改,如关闭邮件改用飞书。
   */
  notifyChannelsDefault: NotifyChannelDefault[];
  /**
   * 执行说明(告知用户此任务具体会做什么)。
   * 用于表单底部说明 + 邮件通知正文。
   */
  executionHint: string;
  /**
   * 需要用户配置的字段提示(如 ["brandKeywords"])。
   * 空数组表示无必填配置,选模板即可立即启用。
   */
  requiredUserInputs: string[];
}

/**
 * 18 张标准自动化任务模板（新闻 4 + 生产率 4 + 研究 3 + 生活方式 3 + 开发 4）
 *
 * v3.00.18.04-beta 优化重点:
 *   1. 每张模板的 inputTemplate 补充更具体的 topic/keywords 字段
 *   2. 品牌舆情等需要用户配置品牌的模板,显式声明 brandKeywordsPlaceholder
 *   3. 所有模板默认通知通道为 ["email"],用户可在表单中扩展
 *   4. 每张模板都有 executionHint 告知具体执行动作,提升用户信任度
 *
 * 分组顺序（与页面 CATEGORY_ORDER 保持一致，开发类移到最后）：
 *   news → productivity → research → lifestyle → development
 */
export const AUTOMATION_TEMPLATES: AutomationTemplate[] = [
  {
    id: "tpl-daily-news",
    title: "每日 AI 新闻简报",
    description: "自动搜集 AI 行业新闻与动态，生成简报并发送邮件通知",
    icon: "Newspaper",
    defaultCron: "0 9 * * *",
    defaultCronLabel: "每天 09:00",
    riskLevel: "low",
    requiredAutomationLevel: "L2",
    capabilityKey: "intel-news-daily",
    targetWorkflowTemplateId: "auto-schedule-default",
    inputTemplate: {
      action: "collect_news",
      // v3.00.18.04-beta: 细化 topic 为更精准的搜索查询
      topic: "AI 人工智能 行业新闻 最新动态",
      searchQuery: "AI 人工智能 行业新闻 最新动态",
      keywords: ["AI", "人工智能", "大模型", "LLM"],
      period: "daily",
      output_format: "daily_brief",
      notify_email: true,
    },
    enabled: true,
    // v3.00.20.02-beta: 分组与口语化指令
    category: "news",
    instructionPrompt:
      "帮我整理今天的 AI 行业早报：过去 24 小时全球、商业、科技三个维度的头条新闻，每条一句话概括，再列出隔夜美股主要动向和我所在城市的今日天气。最后挑一篇值得深读的长文并说明为什么。整篇要保持可扫读。",
    brandKeywordsPlaceholder: null, // 新闻类无需品牌配置
    notifyChannelsDefault: ["email"],
    executionHint:
      "每日 09:00 自动调用深度研究服务(planner+execution+aggregator 三阶段),拆解 AI 行业子问题,并行检索多源信息,生成 2000-4000 字 Markdown 简报,通过邮件推送到 workspace owner。",
    requiredUserInputs: [],
  },
  {
    id: "tpl-brand-sentiment",
    title: "品牌舆情监控周报",
    description: "每周汇总指定品牌在公开网络的舆情态势，生成分析周报",
    icon: "Megaphone",
    defaultCron: "0 10 * * 1",
    defaultCronLabel: "每周一 10:00",
    riskLevel: "low",
    requiredAutomationLevel: "L2",
    capabilityKey: "intel-sentiment-weekly",
    targetWorkflowTemplateId: "auto-schedule-default",
    inputTemplate: {
      action: "monitor_sentiment",
      scope: "brand",
      period: "weekly",
      output_format: "sentiment_report",
      // v3.00.18.04-beta: 不再硬编码 topic,留给用户通过 brandKeywords 配置
      // user-cron-runner 提取优先级: task.brandKeywords > input.topic > input.searchQuery > input.keywords > description 提炼
    },
    enabled: true,
    // v3.00.20.02-beta: 分组与口语化指令
    category: "news",
    instructionPrompt:
      "帮我盯一下「{{brand}}」这个品牌过去一周的公开网络表现：新闻报道、社交媒体讨论、用户投诉、用户口碑四个维度分别看一遍。哪些是正面的，哪些是负面的，整体声量是涨了还是跌了，最后给我一份周报。",
    brandKeywordsPlaceholder: "请填写要监控的品牌名称(如:华为 / Nike / 星巴克)",
    notifyChannelsDefault: ["email"],
    executionHint:
      "每周一 10:00 自动调用深度研究服务,以用户配置的品牌名称为查询词,拆解为舆情子问题(新闻/社交媒体/投诉/口碑),并行检索多源信息,生成 2000-4000 字品牌舆情周报,通过邮件推送。",
    requiredUserInputs: ["brandKeywords"],
  },
  {
    id: "tpl-rival-tracking",
    title: "竞品动态追踪",
    description: "定期追踪竞品官网、产品发布与价格变动，输出对比报告",
    icon: "Crosshair",
    defaultCron: "0 8 * * 1-5",
    defaultCronLabel: "工作日 08:00",
    riskLevel: "low",
    requiredAutomationLevel: "L2",
    capabilityKey: "intel-rival-weekly",
    targetWorkflowTemplateId: "auto-schedule-default",
    inputTemplate: {
      action: "track_competitors",
      track_fields: ["website", "products", "pricing"],
      output_format: "comparison_report",
    },
    enabled: true,
    // v3.00.20.02-beta: 分组与口语化指令
    category: "news",
    instructionPrompt:
      "帮我盯一下这几个竞品（{{brand}}）的官网动态、新品发布和价格调整。看看跟我的产品相比有哪些值得借鉴的、有哪些需要注意的，工作日早上给我一份对比简报。",
    brandKeywordsPlaceholder: "请填写要追踪的竞品名称(如:苹果 / 小米 / Samsung)",
    notifyChannelsDefault: ["email"],
    executionHint:
      "工作日 08:00 自动调用深度研究服务,以用户配置的竞品名称为查询词,拆解为官网动态/产品发布/价格变动子问题,并行检索多源信息,生成 2000-4000 字竞品对比报告,通过邮件推送。",
    requiredUserInputs: ["brandKeywords"],
  },
  {
    id: "tpl-stock-alert",
    title: "股价监控与预警",
    description: "监控目标股票价格波动，超过阈值时触发邮件预警",
    icon: "TrendingUp",
    defaultCron: "*/30 9-15 * * 1-5",
    defaultCronLabel: "交易日每 30 分钟",
    riskLevel: "medium",
    requiredAutomationLevel: "L3",
    capabilityKey: "intel-stock-alert",
    targetWorkflowTemplateId: "auto-schedule-default",
    inputTemplate: {
      action: "monitor_stock",
      threshold_pct: 5,
      notify_email: true,
    },
    enabled: true,
    // v3.00.20.02-beta: 分组与口语化指令
    category: "news",
    instructionPrompt:
      "盯一下「{{brand}}」这只票的价格，交易日每 30 分钟看一次。波动超过 5% 就立刻预警发出来，平时发个简短的价格动态就行。",
    brandKeywordsPlaceholder: "请填写股票代码或公司名称(如:AAPL / 贵州茅台)",
    notifyChannelsDefault: ["email"],
    executionHint:
      "交易日 9:00-15:00 每 30 分钟触发一次,以用户配置的股票代码/公司名称为查询词,检索最新股价与新闻,若波动超过 5% 阈值则生成预警邮件;正常情况下生成简短股价动态摘要。",
    requiredUserInputs: ["brandKeywords"],
  },
  {
    id: "tpl-email-replier",
    title: "电子邮件自动回复器",
    description: "每天早上针对重要的邮件往来，撰写简明了的回复草稿。",
    icon: "Mail",
    defaultCron: "0 9 * * *",
    defaultCronLabel: "每天上午 9:00",
    riskLevel: "low",
    requiredAutomationLevel: "L2",
    capabilityKey: "email-replier",
    targetWorkflowTemplateId: "auto-schedule-default",
    inputTemplate: {
      action: "draft_email_replies",
      scope: "inbox",
      period: "daily",
      output_format: "draft_replies",
    },
    enabled: true,
    category: "productivity",
    instructionPrompt:
      "早上帮我过一遍收件箱里重要的邮件往来，给每封需要回应的邮件起草简明得体的回复草稿，语气专业、重点突出，我在发送前再自行微调。",
    brandKeywordsPlaceholder: null,
    notifyChannelsDefault: ["email"],
    executionHint:
      "每日 09:00 自动调用深度研究服务,分析收件箱中重要的邮件往来,生成简明专业的回复草稿,通过邮件推送到 workspace owner。",
    requiredUserInputs: [],
  },
  {
    id: "tpl-weekly-review",
    title: "每周回顾",
    description: "总结一周：你做了什么，有哪些未完成的事情，以及接下来的重点工作。",
    icon: "CalendarCheck",
    defaultCron: "0 16 * * 5",
    defaultCronLabel: "周五下午 4:00",
    riskLevel: "low",
    requiredAutomationLevel: "L2",
    capabilityKey: "weekly-review",
    targetWorkflowTemplateId: "auto-schedule-default",
    inputTemplate: {
      action: "weekly_review",
      period: "weekly",
      output_format: "weekly_review",
    },
    enabled: true,
    category: "productivity",
    instructionPrompt:
      "帮我回顾这一周：我完成了哪些事情、还有哪些没做完，以及下周最该重点推进的工作是什么。按「已完成 / 未完成 / 下周重点」三块整理出来。",
    brandKeywordsPlaceholder: null,
    notifyChannelsDefault: ["email"],
    executionHint:
      "每周五 16:00 自动调用深度研究服务,总结本周完成/未完成事项与下周重点工作,生成周度回顾,通过邮件推送。",
    requiredUserInputs: [],
  },
  {
    id: "tpl-task-extractor",
    title: "任务提取器",
    description: "从最近的消息中提取待办事项并总结后续步骤。",
    icon: "ListChecks",
    defaultCron: "0 17 * * *",
    defaultCronLabel: "每天下午 5:00",
    riskLevel: "low",
    requiredAutomationLevel: "L2",
    capabilityKey: "task-extractor",
    targetWorkflowTemplateId: "auto-schedule-default",
    inputTemplate: {
      action: "extract_tasks",
      source: "recent_messages",
      period: "daily",
      output_format: "task_list",
    },
    enabled: true,
    category: "productivity",
    instructionPrompt:
      "把我最近消息里出现的待办事项都提取出来，整理成一份清晰的待办清单，并标明每项的后续步骤和优先级，方便我逐条落实。",
    brandKeywordsPlaceholder: null,
    notifyChannelsDefault: ["email"],
    executionHint:
      "每日 17:00 自动调用深度研究服务,从最近消息中提取待办事项与后续步骤,生成带优先级的任务清单,通过邮件推送。",
    requiredUserInputs: [],
  },
  {
    id: "tpl-daily-planner",
    title: "每日计划表",
    description: "制定一个切实可行的今日计划，重点突出，并力求快速取得成果。",
    icon: "CalendarDays",
    defaultCron: "30 8 * * *",
    defaultCronLabel: "每天上午 8:30",
    riskLevel: "low",
    requiredAutomationLevel: "L2",
    capabilityKey: "daily-planner",
    targetWorkflowTemplateId: "auto-schedule-default",
    inputTemplate: {
      action: "daily_plan",
      period: "daily",
      output_format: "daily_plan",
    },
    enabled: true,
    category: "productivity",
    instructionPrompt:
      "帮我制定一份切实可行的今日计划：把最重要的一两三件事排在最前面，再穿插安排琐碎事务，让我能快速拿到成果、晚上回顾时一目了然。",
    brandKeywordsPlaceholder: null,
    notifyChannelsDefault: ["email"],
    executionHint:
      "每日 08:30 自动调用深度研究服务,结合用户事务安排制定当日计划(突出关键成果/快速见效),通过邮件推送。",
    requiredUserInputs: [],
  },
  {
    id: "tpl-competitor-watch",
    title: "竞争对手观察",
    description: "每周汇总竞争对手的产品发布、定价和招聘信息。",
    icon: "Radar",
    defaultCron: "0 9 * * 1",
    defaultCronLabel: "周一上午 9:00",
    riskLevel: "low",
    requiredAutomationLevel: "L2",
    capabilityKey: "competitor-watch",
    targetWorkflowTemplateId: "auto-schedule-default",
    inputTemplate: {
      action: "observe_competitors",
      track_fields: ["product_launches", "pricing", "hiring"],
      period: "weekly",
      output_format: "competitor_digest",
    },
    enabled: true,
    category: "research",
    instructionPrompt:
      "帮我汇总这一周竞品的关键动向：有没有新产品发布、价格有没有调整、招了哪些关键岗位。按「产品 / 定价 / 招聘」三块整理成一份简明的竞品观察。",
    brandKeywordsPlaceholder: null,
    notifyChannelsDefault: ["email"],
    executionHint:
      "每周一 09:00 自动调用深度研究服务,汇总竞品产品发布/定价/招聘动向,生成竞品观察摘要,通过邮件推送。",
    requiredUserInputs: [],
  },
  {
    id: "tpl-paper-digest",
    title: "纸浆",
    description: "本周最有趣的研究，用通俗易懂的语言进行解释。",
    icon: "Microscope",
    defaultCron: "0 9 * * 3",
    defaultCronLabel: "周三上午 9:00",
    riskLevel: "low",
    requiredAutomationLevel: "L2",
    capabilityKey: "paper-digest",
    targetWorkflowTemplateId: "auto-schedule-default",
    inputTemplate: {
      action: "digest_research",
      focus: "latest_papers",
      period: "weekly",
      output_format: "plain_language_digest",
    },
    enabled: true,
    category: "research",
    instructionPrompt:
      "挑出本周最有意思的几项研究，用通俗易懂、不带术语堆砌的语言讲清楚它们解决了什么问题、有什么价值，让我这类非专业人士也能读懂。",
    brandKeywordsPlaceholder: null,
    notifyChannelsDefault: ["email"],
    executionHint:
      "每周三 09:00 自动调用深度研究服务,筛选本周最有趣的研究,以通俗语言解释其价值与结论,通过邮件推送。",
    requiredUserInputs: [],
  },
  {
    id: "tpl-weekend-deep-dive",
    title: "周末深度探索",
    description: "每周收到一份关于您关注主题的简报备忘录。",
    icon: "Lightbulb",
    defaultCron: "0 10 * * 6",
    defaultCronLabel: "周六上午 10:00",
    riskLevel: "low",
    requiredAutomationLevel: "L2",
    capabilityKey: "weekend-deep-dive",
    targetWorkflowTemplateId: "auto-schedule-default",
    inputTemplate: {
      action: "deep_dive",
      topic: "{{brand}}",
      period: "weekly",
      output_format: "brief_memo",
    },
    enabled: true,
    category: "research",
    instructionPrompt:
      "围绕我关注的主题（{{brand}}）做一次深度探索，把本周值得读的资料梳理成一份简报备忘录，结构清晰、重点突出，方便我周末慢慢看。",
    brandKeywordsPlaceholder: "请填写你关注的研究主题(如:可控核聚变 / 自动驾驶 / Web3)",
    notifyChannelsDefault: ["email"],
    executionHint:
      "每周六 10:00 自动调用深度研究服务,以用户关注主题为查询词做深度检索,生成简报备忘录,通过邮件推送。",
    requiredUserInputs: ["brandKeywords"],
  },
  {
    id: "tpl-fitness-coach",
    title: "健身教练",
    description: "每天45分钟的课程，每周轮换一次。",
    icon: "Heart",
    defaultCron: "30 6 * * *",
    defaultCronLabel: "每天早上 6:30",
    riskLevel: "low",
    requiredAutomationLevel: "L2",
    capabilityKey: "fitness-coach",
    targetWorkflowTemplateId: "auto-schedule-default",
    inputTemplate: {
      action: "fitness_coach",
      session_minutes: 45,
      period: "daily",
      output_format: "workout_plan",
    },
    enabled: true,
    category: "lifestyle",
    instructionPrompt:
      "给我安排一节 45 分钟的训练课程，动作组合每周灵活轮换一次，兼顾强度与恢复。写清楚每个动作的组数、次数和休息时长，让我照着练就行。",
    brandKeywordsPlaceholder: null,
    notifyChannelsDefault: ["email"],
    executionHint:
      "每天早上 06:30 自动调用深度研究服务,生成 45 分钟训练课程(每周轮换动作组合),通过邮件推送。",
    requiredUserInputs: [],
  },
  {
    id: "tpl-meal-plan",
    title: "膳食计划表",
    description: "七份工作日晚餐食谱，外加一份综合购物清单。",
    icon: "ChefHat",
    defaultCron: "0 17 * * 0",
    defaultCronLabel: "周日下午 5:00",
    riskLevel: "low",
    requiredAutomationLevel: "L2",
    capabilityKey: "meal-plan",
    targetWorkflowTemplateId: "auto-schedule-default",
    inputTemplate: {
      action: "meal_plan",
      focus: "weekday_dinners",
      period: "weekly",
      output_format: "meal_plan_with_shopping_list",
    },
    enabled: true,
    category: "lifestyle",
    instructionPrompt:
      "帮我安排一周五个工作日晚上的晚餐食谱，各有侧重、营养均衡，再生成一份综合购物清单，让我照着采购就好。",
    brandKeywordsPlaceholder: null,
    notifyChannelsDefault: ["email"],
    executionHint:
      "每周日 17:00 自动调用深度研究服务,生成五份工作日晚餐食谱与综合购物清单,通过邮件推送。",
    requiredUserInputs: [],
  },
  {
    id: "tpl-language-practice",
    title: "语言练习",
    description: "每日简短课程，词汇、一个语法点、翻译。",
    icon: "Globe",
    defaultCron: "0 19 * * *",
    defaultCronLabel: "每天晚上 7:00",
    riskLevel: "low",
    requiredAutomationLevel: "L2",
    capabilityKey: "language-practice",
    targetWorkflowTemplateId: "auto-schedule-default",
    inputTemplate: {
      action: "language_practice",
      focus: "vocabulary_grammar_translation",
      period: "daily",
      output_format: "mini_lesson",
    },
    enabled: true,
    category: "lifestyle",
    instructionPrompt:
      "给我一节简短的语言练习课：几个新词汇、一个语法点、一段中英互译练习，难度循序渐进，每天晚上花十几分钟就能完成。",
    brandKeywordsPlaceholder: null,
    notifyChannelsDefault: ["email"],
    executionHint:
      "每晚 19:00 自动调用深度研究服务,生成包含词汇/语法/翻译的每日简短语言课程,通过邮件推送。",
    requiredUserInputs: [],
  },
  {
    id: "tpl-security-scan",
    title: "安全漏洞扫描",
    description: "定期扫描依赖库与代码仓库的安全漏洞，生成修复建议",
    icon: "ShieldCheck",
    defaultCron: "0 2 * * *",
    defaultCronLabel: "每天 02:00",
    riskLevel: "high",
    requiredAutomationLevel: "L3",
    capabilityKey: "security-scan",
    targetWorkflowTemplateId: "auto-schedule-default",
    inputTemplate: {
      action: "security_scan",
      scan_scope: "dependencies",
      output_format: "vulnerability_report",
    },
    enabled: true,
    // v3.00.20.02-beta: 分组与口语化指令
    category: "development",
    instructionPrompt:
      "扫一遍当前项目依赖库和代码仓库的安全漏洞，看看最新 CVE 公告里有没有影响我们的。给一份报告，标出来哪些是高危的、需要立刻修。",
    brandKeywordsPlaceholder: null, // 安全扫描针对项目依赖,无需品牌
    notifyChannelsDefault: ["email"],
    executionHint:
      "每日 02:00 自动调用深度研究服务,检索最新 CVE 漏洞公告与修复方案,针对项目依赖库生成安全扫描报告,通过邮件推送(高危漏洞建议立即处理)。",
    requiredUserInputs: [],
  },
  {
    id: "tpl-bug-scan",
    title: "扫描提交发现 Bug",
    description: "定期扫描最近提交记录，使用 LLM 识别潜在 Bug 与回归风险",
    icon: "Bug",
    defaultCron: "0 6 * * *",
    defaultCronLabel: "每天 06:00",
    riskLevel: "low",
    requiredAutomationLevel: "L2",
    capabilityKey: "bug-scan",
    targetWorkflowTemplateId: "auto-schedule-default",
    inputTemplate: {
      action: "scan_commits",
      lookback_hours: 24,
      use_llm: true,
      output_format: "bug_report",
    },
    enabled: true,
    // v3.00.20.02-beta: 分组与口语化指令
    category: "development",
    instructionPrompt:
      "看一遍过去 24 小时的提交记录，帮我识别一下哪里有潜在 Bug 或者回归风险。给一份扫描报告，列出具体提交和风险等级。",
    brandKeywordsPlaceholder: null, // 针对 Git 提交,无需品牌
    notifyChannelsDefault: ["email"],
    executionHint:
      "每日 06:00 自动调用深度研究服务,检索过去 24 小时项目提交记录相关讨论,使用 LLM 识别潜在 Bug 与回归风险,生成 Bug 扫描报告,通过邮件推送。",
    requiredUserInputs: [],
  },
  {
    id: "tpl-test-coverage",
    title: "补充测试覆盖",
    description: "分析测试覆盖率缺口，生成测试用例草案等待人工审批",
    icon: "FileCheck",
    defaultCron: "0 0 * * 0",
    defaultCronLabel: "每周日 00:00",
    riskLevel: "low",
    requiredAutomationLevel: "L2",
    capabilityKey: "test-coverage",
    targetWorkflowTemplateId: "auto-schedule-default",
    inputTemplate: {
      action: "analyze_coverage",
      generate_drafts: true,
      require_approval: true,
    },
    enabled: true,
    // v3.00.20.02-beta: 分组与口语化指令
    category: "development",
    instructionPrompt:
      "分析一下项目当前的测试覆盖率，找出缺口，帮我生成一些测试用例草案。草案先不合并，等我审批。",
    brandKeywordsPlaceholder: null, // 针对项目测试,无需品牌
    notifyChannelsDefault: ["email"],
    executionHint:
      "每周日 00:00 自动调用深度研究服务,检索项目测试覆盖率最佳实践与缺口分析,生成测试用例草案(等待人工审批后合并),通过邮件推送。",
    requiredUserInputs: [],
  },
  {
    id: "tpl-changelog-daily",
    title: "每日变更摘要",
    description: "汇总当日 Git 提交与 PR 合并情况，生成团队变更日报",
    icon: "GitCommitHorizontal",
    defaultCron: "0 20 * * *",
    defaultCronLabel: "每天 20:00",
    riskLevel: "low",
    requiredAutomationLevel: "L2",
    capabilityKey: "changelog-daily",
    targetWorkflowTemplateId: "auto-schedule-default",
    inputTemplate: {
      action: "generate_changelog",
      period: "daily",
      output_format: "team_digest",
    },
    enabled: true,
    // v3.00.20.02-beta: 分组与口语化指令
    category: "development",
    instructionPrompt:
      "帮我汇总一下今天项目里的 Git 提交和 PR 合并情况，按功能/修复/重构分类整理，给团队一份变更日报。",
    brandKeywordsPlaceholder: null, // 针对 Git 变更,无需品牌
    notifyChannelsDefault: ["email"],
    executionHint:
      "每日 20:00 自动调用深度研究服务,检索当日项目 Git 提交与 PR 合并情况,生成团队变更日报(含功能/修复/重构分类),通过邮件推送。",
    requiredUserInputs: [],
  },
];

/**
 * 按 ID 查找模板
 */
export function findTemplate(templateId: string): AutomationTemplate | null {
  return AUTOMATION_TEMPLATES.find((t) => t.id === templateId) ?? null;
}

/**
 * 获取所有启用的模板
 */
export function getEnabledTemplates(): AutomationTemplate[] {
  return AUTOMATION_TEMPLATES.filter((t) => t.enabled);
}

/**
 * v3.00.18.04-beta 新增:获取模板的简明执行说明(用于邮件通知正文)
 */
export function getTemplateExecutionHint(templateId: string): string | null {
  const tpl = findTemplate(templateId);
  return tpl?.executionHint ?? null;
}
