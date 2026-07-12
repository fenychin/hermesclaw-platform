/**
 * 自动化任务模板 manifest（M11.3 Phase 3 v3.43.00-dev）
 *
 * 三域归属：Industry Pack Layer（行业插件层资产）
 * —— Phase 3 以 lib/server 静态 manifest 形式实现，Phase 4 将迁移至 Industry Pack
 *
 * 治理依据：
 *   - AGENTS.md §2.3：Industry Pack 通过 manifest 装载，仅通过公开 schema 注入资产
 *   - AGENTS.md §4.2：允许被 Level 2/3 评估与提案系统自动修改的对象包括 WorkflowTemplate / SkillBinding
 *
 * 每张模板定义：
 *   - 基础元信息（id / title / description / icon）
 *   - 默认调度（cron 表达式 + 人类可读标签）
 *   - 风险与自动化等级（riskLevel + requiredAutomationLevel）
 *   - 关联能力（capabilityKey / targetWorkflowTemplateId）
 *   - 输入模板（inputTemplate）—— 用于填充 TaskEnvelope.input
 */

export type AutomationRiskLevel = "low" | "medium" | "high";
export type AutomationLevel = "L1" | "L2" | "L3" | "L4";

export interface AutomationTemplate {
  /** 模板唯一 ID */
  id: string;
  /** 显示标题 */
  title: string;
  /** 描述 */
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
}

/**
 * 8 张标准自动化任务模板
 *
 * 分 3 类：
 *   - 情报类（news / sentiment / rival）—— L2, low
 *   - 监控类（stock / security）—— L3, medium/high
 *   - 工程类（bug-scan / test-coverage / changelog）—— L2, low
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
      topic: "AI industry news",
      output_format: "daily_brief",
      notify_email: true,
    },
    enabled: true,
  },
  {
    id: "tpl-brand-sentiment",
    title: "品牌舆情监控周报",
    description: "每周汇总品牌在公开网络的舆情态势，生成分析周报",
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
    },
    enabled: true,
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
