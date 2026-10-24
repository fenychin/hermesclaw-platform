/**
 * 「4+X / 6+X」排兵布阵推导 —— 由扁平答案映射 + 业务红线推导
 * 四大前线 Agent 与（6+X）HR / 财务 Agent 的子技能徽章激活状态，及 X 治理底座安全锁。
 * 纯函数，供右侧驾驶舱实时渲染；文案 100% 业务语言。
 */

import type { SurveyAnswerValue, SurveyGuardrails } from "@orrix/agent-os/event-contracts";

export type SkillStatus = "active" | "pending";

export interface SubSkillBadge {
  id: string;
  label: string;
  questionId: string;
  status: SkillStatus;
}

export interface AgentCard {
  id: string;
  name: string;
  role: string;
  skills: SubSkillBadge[];
  activeCount: number;
}

export interface GovernanceLock {
  id: string;
  label: string;
  detail: string;
  locked: boolean;
}

export interface BattleMap {
  agents: AgentCard[];
  locks: GovernanceLock[];
  approvalSummary: string;
  activeSkillTotal: number;
}

function picked(answers: Record<string, SurveyAnswerValue>, qid: string): string[] {
  const raw = answers[qid];
  if (raw == null) return [];
  return Array.isArray(raw) ? raw : [raw];
}

function hit(answers: Record<string, SurveyAnswerValue>, qid: string, values: string[]): boolean {
  return picked(answers, qid).some((v) => values.includes(v));
}

function withCount(agent: AgentCard): AgentCard {
  return { ...agent, activeCount: agent.skills.filter((s) => s.status === "active").length };
}

export interface DeriveBattleMapOptions {
  /** 是否启用 6+X 的 HR / 财务 Agent 卡片 */
  includeExtended?: boolean;
}

export function deriveBattleMap(
  answers: Record<string, SurveyAnswerValue>,
  guardrails: SurveyGuardrails,
  options: DeriveBattleMapOptions = {},
): BattleMap {
  // ── 四大前线 Agent ──────────────────────────
  const marketing: AgentCard = withCount({
    id: "marketing",
    name: "营销 Agent",
    role: "流量捕手与内容工厂",
    activeCount: 0,
    skills: [
      { id: "mkt-radar", label: "爆款拆解官", questionId: "mkt-trend-radar", status: hit(answers, "mkt-trend-radar", ["daily", "weekly"]) ? "active" : "pending" },
      { id: "mkt-trilingual", label: "多语种内容官", questionId: "mkt-trilingual", status: hit(answers, "mkt-trilingual", ["full_auto", "two_lang", "assist"]) ? "active" : "pending" },
      { id: "mkt-distribution", label: "全渠分发官", questionId: "mkt-distribution", status: picked(answers, "mkt-distribution").length > 0 ? "active" : "pending" },
      { id: "mkt-intercept", label: "投流截流官", questionId: "mkt-ads-intercept", status: hit(answers, "mkt-ads-intercept", ["yes"]) ? "active" : "pending" },
    ],
  });

  const sales: AgentCard = withCount({
    id: "sales",
    name: "销售 Agent",
    role: "7×24 锁客与毛利守门员",
    activeCount: 0,
    skills: [
      { id: "sal-grading", label: "S/A/B/C 分级官", questionId: "sal-lead-grading", status: hit(answers, "sal-lead-grading", ["auto_grade"]) ? "active" : "pending" },
      { id: "sal-quote", label: "极速查位报价官", questionId: "sal-quote-time", status: hit(answers, "sal-quote-time", ["over_30min", "10_30min"]) ? "active" : "pending" },
      { id: "sal-deposit", label: "定金锁客官", questionId: "sal-deposit-lock", status: hit(answers, "sal-deposit-lock", ["need"]) ? "active" : "pending" },
      { id: "sal-margin", label: "毛利护栏官", questionId: "sal-margin-guard", status: hit(answers, "sal-margin-guard", ["price_formula", "approval_flow", "both"]) ? "active" : "pending" },
    ],
  });

  const support: AgentCard = withCount({
    id: "support",
    name: "客服 Agent",
    role: "黄金 3 分钟查单与有据止损",
    activeCount: 0,
    skills: [
      { id: "sup-lookup", label: "3 分钟穿透查单官", questionId: "sup-cross-lookup", status: hit(answers, "sup-cross-lookup", ["need", "manual_slow"]) ? "active" : "pending" },
      { id: "sup-cooling", label: "情绪降温分流官", questionId: "sup-cantonese-cooling", status: hit(answers, "sup-cantonese-cooling", ["need", "script_hard", "boss_handles"]) ? "active" : "pending" },
      { id: "sup-evidence", label: "客诉证据包归集官", questionId: "sup-evidence-pack", status: hit(answers, "sup-evidence-pack", ["need", "manual_screenshot"]) ? "active" : "pending" },
      { id: "sup-review", label: "好评裂变官", questionId: "sup-review-flywheel", status: hit(answers, "sup-review-flywheel", ["need", "script_exists"]) ? "active" : "pending" },
    ],
  });

  const ops: AgentCard = withCount({
    id: "ops",
    name: "运营 Agent",
    role: "跨店调度与销冠复盘教练",
    activeCount: 0,
    skills: [
      { id: "ops-schedule", label: "跨店削峰填谷调度官", questionId: "ops-cross-store", status: hit(answers, "ops-cross-store", ["need", "siloed"]) ? "active" : "pending" },
      { id: "ops-urge", label: "三级夺命催办官", questionId: "ops-three-level-urge", status: hit(answers, "ops-three-level-urge", ["need"]) ? "active" : "pending" },
      { id: "ops-brief", label: "老板早报驾驶舱", questionId: "ops-morning-brief", status: hit(answers, "ops-morning-brief", ["daily_9am", "realtime"]) ? "active" : "pending" },
      { id: "ops-coach", label: "销冠话术萃取教练", questionId: "ops-top-sales-coach", status: hit(answers, "ops-top-sales-coach", ["need"]) ? "active" : "pending" },
    ],
  });

  const agents = [marketing, sales, support, ops];

  // ── 6+X：HR / 财务 Agent ─────────────────────
  if (options.includeExtended) {
    const hr: AgentCard = withCount({
      id: "hr",
      name: "HR Agent",
      role: "人才招聘与组织赋能",
      activeCount: 0,
      skills: [
        { id: "hr-cv", label: "CV 秒筛官", questionId: "hr-cv-screening", status: hit(answers, "hr-cv-screening", ["auto_screen", "auto_rank"]) ? "active" : "pending" },
        { id: "hr-coach", label: "AI 面试陪练官", questionId: "hr-interview-coach", status: hit(answers, "hr-interview-coach", ["need", "pilot"]) ? "active" : "pending" },
        { id: "hr-roster", label: "排班考勤官", questionId: "hr-roster-compliance", status: hit(answers, "hr-roster-compliance", ["need_full", "need_core"]) ? "active" : "pending" },
        { id: "hr-partner", label: "员工政委", questionId: "hr-attrition-radar", status: hit(answers, "hr-attrition-radar", ["need", "manual_late"]) ? "active" : "pending" },
      ],
    });
    const finance: AgentCard = withCount({
      id: "finance",
      name: "财务 Agent",
      role: "业财对账与资金风控",
      activeCount: 0,
      skills: [
        { id: "fin-recon", label: "多渠对账官", questionId: "fin-reconciliation", status: hit(answers, "fin-reconciliation", ["daily_auto", "weekly_auto"]) ? "active" : "pending" },
        { id: "fin-commission", label: "佣金精算师", questionId: "fin-commission", status: hit(answers, "fin-commission", ["auto_calc", "auto_plus_audit"]) ? "active" : "pending" },
        { id: "fin-invoice", label: "发票报销审计官", questionId: "fin-invoice-audit", status: hit(answers, "fin-invoice-audit", ["ocr_verify", "ocr_plus_match"]) ? "active" : "pending" },
        { id: "fin-cashflow", label: "现金流预警官", questionId: "fin-cashflow-guard", status: hit(answers, "fin-cashflow-guard", ["freeze_redline", "alert_forecast"]) ? "active" : "pending" },
      ],
    });
    agents.push(hr, finance);
  }

  // ── X 治理底座安全锁 ────────────────────────
  const compliancePicks = picked(answers, "gov-hk-compliance");
  const matrixPicks = picked(answers, "gov-approval-matrix");

  const locks: GovernanceLock[] = [
    {
      id: "privacy",
      label: "属地私隐脱敏锁",
      detail: "身份证 / 病历等敏感资料按属地法规自动打码，防外泄",
      locked: compliancePicks.includes("pdpo_mask"),
    },
    {
      id: "price-lock",
      label: "底价防套话锁",
      detail: `底价公式锁死，免审批最低折扣红线 ${guardrails.minDiscountFloorPct} 折`,
      locked: compliancePicks.includes("price_lock") || hit(answers, "sal-margin-guard", ["price_formula", "both"]),
    },
    {
      id: "optout",
      label: "拒收硬拦截锁",
      detail: "客户说一次不再接收，就永远不会再收到任何推广讯息",
      locked: compliancePicks.includes("optout_hard"),
    },
    {
      id: "no-self-approve",
      label: "跨人审批防线",
      detail: "谁发起、谁永不审批自己的单，严禁自审自批",
      locked: matrixPicks.includes("no_self_approve"),
    },
  ];

  const approvalParts: string[] = [];
  if (matrixPicks.includes("manager_discount")) approvalParts.push("L2 值班店长批常规折让");
  if (matrixPicks.includes("director_overbudget")) approvalParts.push("总监批超预算");
  if (matrixPicks.includes("boss_veto")) approvalParts.push("老板一票否决退现与改底价");
  const approvalSummary = approvalParts.length
    ? `跨人审批防线 · ${approvalParts.join(" · ")}`
    : "审批矩阵未确认（默认全部老板批）";

  return {
    agents,
    locks,
    approvalSummary,
    activeSkillTotal: agents.reduce((sum, agent) => sum + agent.activeCount, 0),
  };
}
