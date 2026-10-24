/**
 * 数字员工定制蓝图（Digital Worker Agent Blueprint）
 *
 * 套餐拓扑的升格：从「UI 徽章展示」升级为【企业数字员工定制核心指导基础】。
 * 每个子技能三态定性并携带问卷证据：
 *   - active      问卷明确选择（有答案依据）
 *   - recommended 未明确，但行业痛点锚点或历史方案高频命中 → 最佳适配推荐
 *   - pending     无依据，待二次访谈
 * 蓝图消费方：右侧拓扑面板（三态渲染）、LLM 方案生成（岗位编排的定制依据，
 * 随载荷注入 prompt）、HarnessProposal.proposedChange/evidence（交付提案的
 * 结构化 payload）。
 *
 * 纯函数：无 IO；历史洞察由调用方（insights API 聚合）注入。
 */

import {
  flattenCompassAnswers,
  type CompassSubmission,
  type SurveyAnswerValue,
} from "@orrix/agent-os/event-contracts";
import { findIndustry } from "./country-industry-const";
import { ALL_COMPASS_QUESTIONS } from "./compass-draft";

export type BlueprintSkillStatus = "active" | "recommended" | "pending";

/** 子技能的问卷证据（答案 + 客户补充原话） */
export interface BlueprintEvidence {
  questionId: string;
  questionTitle: string;
  answerLabels: string[];
  supplement?: string;
}

export interface BlueprintSkill {
  id: string;
  label: string;
  status: BlueprintSkillStatus;
  evidence?: BlueprintEvidence;
  /** recommended 态的推荐理由（行业锚点 / 历史高频） */
  recommendationReason?: string;
}

export interface BlueprintAgent {
  id: string;
  name: string;
  role: string;
  skills: BlueprintSkill[];
  activeCount: number;
  recommendedCount: number;
  /** 该数字员工的定制要点（一句话，供提案与方案引用） */
  customizationSummary: string;
}

export interface CompassBlueprint {
  agents: BlueprintAgent[];
  activeSkillTotal: number;
  recommendedTotal: number;
  /** 历史洞察校准说明（如「基于本工作区 12 份历史方案高频痛点」） */
  insightNote?: string;
}

/** 历史洞察：questionId → 命中次数（来自 insights API 聚合） */
export type CompassInsightCounts = Record<string, number>;

/** 子技能定义表：与 battle-map 的 24 技能一一对应（含推导 questionId 与激活值） */
export interface SkillSpec {
  id: string;
  label: string;
  agentId: string;
  agentName: string;
  role: string;
  questionId: string;
  /** 激活值（问卷明确选择 → active） */
  activateValues: string[];
  /** 多选题：有任意勾选即激活 */
  anyPickActivates?: boolean;
}

/** 蓝图主 Agent 清单（6 数字员工）—— 标准编队（lib/fleet）与诊断罗盘共用的唯一事实源 */
export const COMPASS_FLEET_MAINS: { id: string; name: string; role: string }[] = [
  { id: "marketing", name: "营销 Agent", role: "流量捕手与内容工厂" },
  { id: "sales", name: "销售 Agent", role: "7×24 锁客与毛利守门员" },
  { id: "support", name: "客服 Agent", role: "黄金 3 分钟查单与有据止损" },
  { id: "ops", name: "运营 Agent", role: "跨店调度与销冠复盘教练" },
  { id: "hr", name: "HR Agent", role: "人才招聘与组织赋能" },
  { id: "finance", name: "财务 Agent", role: "业财对账与资金风控" },
];

/** 蓝图子技能官清单（24 个）—— 标准编队子 Agent 的唯一事实源（含问卷映射） */
export const COMPASS_SKILL_SPECS: SkillSpec[] = [
  { id: "mkt-radar", label: "爆款拆解官", agentId: "marketing", agentName: "营销 Agent", role: "流量捕手与内容工厂", questionId: "mkt-trend-radar", activateValues: ["daily", "weekly"] },
  { id: "mkt-trilingual", label: "多语种内容官", agentId: "marketing", agentName: "营销 Agent", role: "流量捕手与内容工厂", questionId: "mkt-trilingual", activateValues: ["full_auto", "two_lang", "assist"] },
  { id: "mkt-distribution", label: "全渠分发官", agentId: "marketing", agentName: "营销 Agent", role: "流量捕手与内容工厂", questionId: "mkt-distribution", activateValues: [], anyPickActivates: true },
  { id: "mkt-intercept", label: "投流截流官", agentId: "marketing", agentName: "营销 Agent", role: "流量捕手与内容工厂", questionId: "mkt-ads-intercept", activateValues: ["yes"] },
  { id: "sal-grading", label: "S/A/B/C 分级官", agentId: "sales", agentName: "销售 Agent", role: "7×24 锁客与毛利守门员", questionId: "sal-lead-grading", activateValues: ["auto_grade"] },
  { id: "sal-quote", label: "极速查位报价官", agentId: "sales", agentName: "销售 Agent", role: "7×24 锁客与毛利守门员", questionId: "sal-quote-time", activateValues: ["over_30min", "10_30min"] },
  { id: "sal-deposit", label: "定金锁客官", agentId: "sales", agentName: "销售 Agent", role: "7×24 锁客与毛利守门员", questionId: "sal-deposit-lock", activateValues: ["need"] },
  { id: "sal-margin", label: "毛利护栏官", agentId: "sales", agentName: "销售 Agent", role: "7×24 锁客与毛利守门员", questionId: "sal-margin-guard", activateValues: ["price_formula", "approval_flow", "both"] },
  { id: "sup-lookup", label: "3 分钟穿透查单官", agentId: "support", agentName: "客服 Agent", role: "黄金 3 分钟查单与有据止损", questionId: "sup-cross-lookup", activateValues: ["need", "manual_slow"] },
  { id: "sup-cooling", label: "情绪降温分流官", agentId: "support", agentName: "客服 Agent", role: "黄金 3 分钟查单与有据止损", questionId: "sup-cantonese-cooling", activateValues: ["need", "script_hard", "boss_handles"] },
  { id: "sup-evidence", label: "客诉证据包归集官", agentId: "support", agentName: "客服 Agent", role: "黄金 3 分钟查单与有据止损", questionId: "sup-evidence-pack", activateValues: ["need", "manual_screenshot"] },
  { id: "sup-review", label: "好评裂变官", agentId: "support", agentName: "客服 Agent", role: "黄金 3 分钟查单与有据止损", questionId: "sup-review-flywheel", activateValues: ["need", "script_exists"] },
  { id: "ops-schedule", label: "跨店削峰填谷调度官", agentId: "ops", agentName: "运营 Agent", role: "跨店调度与销冠复盘教练", questionId: "ops-cross-store", activateValues: ["need", "siloed"] },
  { id: "ops-urge", label: "三级夺命催办官", agentId: "ops", agentName: "运营 Agent", role: "跨店调度与销冠复盘教练", questionId: "ops-three-level-urge", activateValues: ["need"] },
  { id: "ops-brief", label: "老板早报驾驶舱", agentId: "ops", agentName: "运营 Agent", role: "跨店调度与销冠复盘教练", questionId: "ops-morning-brief", activateValues: ["daily_9am", "realtime"] },
  { id: "ops-coach", label: "销冠话术萃取教练", agentId: "ops", agentName: "运营 Agent", role: "跨店调度与销冠复盘教练", questionId: "ops-top-sales-coach", activateValues: ["need"] },
  { id: "hr-cv", label: "CV 秒筛官", agentId: "hr", agentName: "HR Agent", role: "人才招聘与组织赋能", questionId: "hr-cv-screening", activateValues: ["auto_screen", "auto_rank"] },
  { id: "hr-coach", label: "AI 面试陪练官", agentId: "hr", agentName: "HR Agent", role: "人才招聘与组织赋能", questionId: "hr-interview-coach", activateValues: ["need", "pilot"] },
  { id: "hr-roster", label: "排班考勤官", agentId: "hr", agentName: "HR Agent", role: "人才招聘与组织赋能", questionId: "hr-roster-compliance", activateValues: ["need_full", "need_core"] },
  { id: "hr-partner", label: "员工政委", agentId: "hr", agentName: "HR Agent", role: "人才招聘与组织赋能", questionId: "hr-attrition-radar", activateValues: ["need", "manual_late"] },
  { id: "fin-recon", label: "多渠对账官", agentId: "finance", agentName: "财务 Agent", role: "业财对账与资金风控", questionId: "fin-reconciliation", activateValues: ["daily_auto", "weekly_auto"] },
  { id: "fin-commission", label: "佣金精算师", agentId: "finance", agentName: "财务 Agent", role: "业财对账与资金风控", questionId: "fin-commission", activateValues: ["auto_calc", "auto_plus_audit"] },
  { id: "fin-invoice", label: "发票报销审计官", agentId: "finance", agentName: "财务 Agent", role: "业财对账与资金风控", questionId: "fin-invoice-audit", activateValues: ["ocr_verify", "ocr_plus_match"] },
  { id: "fin-cashflow", label: "现金流预警官", agentId: "finance", agentName: "财务 Agent", role: "业财对账与资金风控", questionId: "fin-cashflow-guard", activateValues: ["freeze_redline", "alert_forecast"] },
];

function picked(values: SurveyAnswerValue | undefined): string[] {
  if (values == null) return [];
  return Array.isArray(values) ? values : [values];
}

function answerLabelsFor(questionId: string, pickedValues: string[]): string[] {
  const q = ALL_COMPASS_QUESTIONS.find((item) => item.id === questionId);
  if (!q) return pickedValues;
  return pickedValues.map(
    (v) => q.options.find((opt) => opt.value === v)?.label ?? v,
  );
}

/**
 * 推导数字员工定制蓝图。
 * @param submission 诊断契约载荷（唯一事实源）
 * @param insights   历史方案高频统计（questionId → 次数），可选
 */
export function deriveAgentBlueprint(
  submission: CompassSubmission,
  insights?: CompassInsightCounts,
): CompassBlueprint {
  const answers = flattenCompassAnswers(submission);
  const industry = findIndustry(submission.country, submission.clientProfile.industryId);
  const is6x = submission.packageMode === "enterprise_6x";

  // 行业锚点：prefillAnswers 的 questionId 即该行业推荐开启的技能依据
  const industryPrefill = industry?.prefillAnswers ?? {};
  const insightTotal = insights
    ? Object.values(insights).reduce((sum, n) => sum + n, 0)
    : 0;

  const agentById = new Map(COMPASS_FLEET_MAINS.map((a) => [a.id, { ...a, skills: [] as BlueprintSkill[], activeCount: 0, recommendedCount: 0, customizationSummary: "" }]));

  for (const spec of COMPASS_SKILL_SPECS) {
    const agent = agentById.get(spec.agentId)!;
    // HR / 财务仅在 6+X 套餐进入蓝图
    if ((spec.agentId === "hr" || spec.agentId === "finance") && !is6x) continue;

    const rawValue = answers[spec.questionId];
    const pickedValues = picked(rawValue);
    const supplement = submission.supplements[spec.questionId]?.trim() || undefined;
    const question = ALL_COMPASS_QUESTIONS.find((q) => q.id === spec.questionId);
    const evidence: BlueprintEvidence | undefined = pickedValues.length
      ? {
          questionId: spec.questionId,
          questionTitle: question?.title ?? spec.questionId,
          answerLabels: answerLabelsFor(spec.questionId, pickedValues),
          supplement,
        }
      : supplement
        ? {
            questionId: spec.questionId,
            questionTitle: question?.title ?? spec.questionId,
            answerLabels: [],
            supplement,
          }
        : undefined;

    const isActive =
      pickedValues.length > 0 &&
      (spec.anyPickActivates || pickedValues.some((v) => spec.activateValues.includes(v)));

    if (isActive) {
      agent.skills.push({ id: spec.id, label: spec.label, status: "active", evidence });
      agent.activeCount += 1;
      continue;
    }

    // 推荐态：行业锚点命中 或 历史高频命中
    const industryHit = Object.prototype.hasOwnProperty.call(industryPrefill, spec.questionId);
    const insightCount = insights?.[spec.questionId] ?? 0;
    const insightHit = insightTotal > 0 && insightCount / Math.max(insightTotal, 1) >= 0.3;

    if (industryHit || insightHit) {
      const reason = industryHit
        ? `行业最佳适配：${industry!.name}的高频痛点锚点（${industry!.painPoints[0]}等）`
        : `历史高频：本工作区历史方案中该场景命中 ${insightCount} 次`;
      agent.skills.push({
        id: spec.id,
        label: spec.label,
        status: "recommended",
        evidence,
        recommendationReason: reason,
      });
      agent.recommendedCount += 1;
      continue;
    }

    agent.skills.push({ id: spec.id, label: spec.label, status: "pending", evidence });
  }

  const agents = [...agentById.values()]
    .filter((a) => a.skills.length > 0)
    .map((a) => ({
      ...a,
      customizationSummary:
        `${a.name}：${a.activeCount} 项已确认` +
        (a.recommendedCount > 0 ? `、${a.recommendedCount} 项行业推荐` : "") +
        `（${a.skills
          .filter((s) => s.status !== "pending")
          .slice(0, 3)
          .map((s) => s.label)
          .join("、")}${a.skills.filter((s) => s.status !== "pending").length > 3 ? " 等" : ""}）`,
    }));

  return {
    agents,
    activeSkillTotal: agents.reduce((sum, a) => sum + a.activeCount, 0),
    recommendedTotal: agents.reduce((sum, a) => sum + a.recommendedCount, 0),
    insightNote: insightTotal > 0 ? `基于本工作区历史方案（覆盖 ${Object.keys(insights ?? {}).length} 个高频场景）动态校准` : undefined,
  };
}
