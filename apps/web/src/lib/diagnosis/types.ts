/**
 * 诊断罗盘 —— 前端 UI 类型与标签（V2.0）
 *
 * Contract-First：wire format 类型一律由契约层 zod schema 推导
 * （@orrix/agent-os/event-contracts），本文件只补充 UI 专用类型
 * （题库/金句/模块标识）与客户可见标签，严禁组件内写死无类型的松散 JSON。
 */

import {
  type SurveyAnswerValue,
  type SurveyBusinessType,
  type SurveyClientProfile,
  type SurveyCoreGoal,
  type SurveyFiveGetsChecklist,
  type SurveyGuardrails,
} from "@orrix/agent-os/event-contracts";

// ── 契约类型再导出（前后端共享类型，禁止本地重复声明）──────────────────
export type { SurveyMode, SurveySubmission } from "@orrix/agent-os/event-contracts";
export type BusinessType = SurveyBusinessType;
export type CoreGoal = SurveyCoreGoal;
export type ClientProfile = SurveyClientProfile;
export type BusinessGuardrails = SurveyGuardrails;
export type AnswerValue = SurveyAnswerValue;
export type FiveGetsChecklist = SurveyFiveGetsChecklist;

/**
 * 问卷模块（UI 分组标识，与契约模块组键一一对应；hr/finance 为 6+X 扩展）
 * 分组归属由 compass-draft.toCompassSubmission 依题目 module 字段处理。
 */
export type ModuleId =
  | "marketing"
  | "sales"
  | "support"
  | "ops"
  | "hr"
  | "finance"
  | "governance";

/** 问卷选项 */
export interface SurveyOption {
  value: string;
  label: string;
  hint?: string;
}

/** 金牌销售现场追问金句 & 抗拒点拆解（仅销售端展示，导出自动隐藏） */
export interface SalesTip {
  /** 现场追问金句 */
  ask: string;
  /** 老板常见抗拒点 */
  objection: string;
  /** 拆解回应 */
  rebuttal: string;
}

/** 单道诊断题 */
export interface SurveyQuestion {
  id: string;
  module: ModuleId;
  kind: "single" | "multi";
  title: string;
  subtitle?: string;
  /** ⚡8分钟首访破冰模式收录的核心题 */
  core: boolean;
  options: SurveyOption[];
  tip: SalesTip;
}

export const CORE_GOAL_LABELS: Record<CoreGoal, string> = {
  save_labor: "省人账 · 解放 WhatsApp 重复问答",
  save_money: "省钱账 · 砍外包试错与防 No-Show / 乱打折",
  save_time: "抢时账 · 死守黄金 15 分钟防退单",
};
