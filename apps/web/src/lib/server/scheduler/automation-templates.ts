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
 * 治理依据：
 *   - AGENTS.md §2.3：Industry Pack 通过 manifest 装载，仅通过公开 schema 注入资产
 *   - AGENTS.md §4.2：允许被 Level 2/3 评估与提案系统自动修改的对象包括 WorkflowTemplate / SkillBinding
 */

export type AutomationRiskLevel = "low" | "medium" | "high";
export type AutomationLevel = "L1" | "L2" | "L3" | "L4";

/**
 * v3.00.18.04-beta: 通知通道默认值,与 webhook-alarm-dispatcher.ScheduleNotifyChannel 对齐
 */
export type NotifyChannelDefault = "email" | "webhook" | "feishu" | "wecom";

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
 * 8 张标准自动化任务模板
 *
 * v3.00.18.04-beta 优化重点:
 *   1. 每张模板的 inputTemplate 补充更具体的 topic/keywords 字段
 *   2. 品牌舆情等需要用户配置品牌的模板,显式声明 brandKeywordsPlaceholder
 *   3. 所有模板默认通知通道为 ["email"],用户可在表单中扩展
 *   4. 每张模板都有 executionHint 告知具体执行动作,提升用户信任度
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
    brandKeywordsPlaceholder: "请填写股票代码或公司名称(如:AAPL / 贵州茅台)",
    notifyChannelsDefault: ["email"],
    executionHint:
      "交易日 9:00-15:00 每 30 分钟触发一次,以用户配置的股票代码/公司名称为查询词,检索最新股价与新闻,若波动超过 5% 阈值则生成预警邮件;正常情况下生成简短股价动态摘要。",
    requiredUserInputs: ["brandKeywords"],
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
