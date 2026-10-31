import { z } from "zod"

/**
 * SurveySubmission —— 「4+X 数字员工」企业定制诊断问卷提交契约（单源）
 *
 * 落地 Contract-First：前端问卷工作台与服务端方案生成路由共享本 schema，
 * 类型一律 `z.infer`，禁止前端组件内写死无类型的松散 JSON。
 *
 * 结构：clientProfile（企业基线）+ 四大 Agent 模块答案组 + X 治理答案组
 * + fiveGetsChecklist（首访「五拿」立项签核单）。
 * 每个模块答案组为 questionId → 单选值或多选值 的扁平记录，
 * 由前端题库（apps/web lib/diagnosis/questions）定义题目与分组归属。
 */

/** 本契约独立版本（随字段演进递增）。 */
export const SURVEY_SUBMISSION_VERSION = "1.0"

/** 问卷模式：quick=⚡8分钟首访破冰（15 核心题） / deep=🔍30分钟深度立项（全量 40 题） */
export const SurveyModeSchema = z.enum(["quick", "deep"])
export type SurveyMode = z.infer<typeof SurveyModeSchema>

/** 行业业态 */
export const SurveyBusinessTypeSchema = z.enum([
  "health_aesthetic",
  "local_life",
  "b2b_services",
  "cross_border",
])
export type SurveyBusinessType = z.infer<typeof SurveyBusinessTypeSchema>

/** 90 天试点唯一核心目标（三本账选其一） */
export const SurveyCoreGoalSchema = z.enum(["save_labor", "save_money", "save_time"])
export type SurveyCoreGoal = z.infer<typeof SurveyCoreGoalSchema>

/** 企业基线（Step 0） */
export const SurveyClientProfileSchema = z.object({
  clientName: z.string().max(120),
  businessType: SurveyBusinessTypeSchema.nullable(),
  /** 香港分店数量 1-50 */
  branchCount: z.number().int().min(1).max(50),
  /** 前线顾问/CS/门店员工人数 1-200 */
  frontlineStaffCount: z.number().int().min(1).max(200),
  /** 前线员工平均月薪（HK$） */
  avgMonthlySalaryHKD: z.number().int().min(15000).max(45000),
  /** 预约"放飞机（No-Show）"或超时流失率预估（%） */
  noShowRatePct: z.number().min(5).max(50),
  coreGoal: SurveyCoreGoalSchema.nullable(),
})
export type SurveyClientProfile = z.infer<typeof SurveyClientProfileSchema>

/** 业务红线（模块附加数值：投放熔断 / 折扣红线 / 免审安抚额度） */
export const SurveyGuardrailsSchema = z.object({
  dailyContentBudgetCapHKD: z.number().int().min(0).max(1_000_000),
  minDiscountFloorPct: z.number().int().min(70).max(95),
  frontlineSoothingQuotaHKD: z.number().int().min(0).max(100_000),
})
export type SurveyGuardrails = z.infer<typeof SurveyGuardrailsSchema>

/** 单选值或多选值 */
export const SurveyAnswerValueSchema = z.union([
  z.string(),
  z.array(z.string()).max(12),
])
export type SurveyAnswerValue = z.infer<typeof SurveyAnswerValueSchema>

/** 单模块答案组：questionId → 答案值 */
export const SurveyModuleAnswersSchema = z.record(
  z.string().min(1),
  SurveyAnswerValueSchema,
)
export type SurveyModuleAnswers = z.infer<typeof SurveyModuleAnswersSchema>

/** 五大模块答案组键（对应问卷 Step 1-5） */
export const SurveyModuleGroupKeySchema = z.enum([
  "marketingAgent",
  "salesAgent",
  "csAgent",
  "opsAgent",
  "xGovernance",
])
export type SurveyModuleGroupKey = z.infer<typeof SurveyModuleGroupKeySchema>

/** 首访「五拿」立项签核单（会议最后 5 分钟与老板当场确认并填空锁定） */
export const SurveyFiveGetsChecklistSchema = z.object({
  /** ① 拿唯一目标：客户亲手认可三本账中最痛的切入场景 */
  uniqueGoalConfirmed: z.boolean(),
  /** ② 拿试点范围：先行的门店 / 团队 / 场景 */
  pilotScope: z.string().max(300),
  /** ③ 拿预算区间（HK$/月）与最终决策人 */
  budgetRange: z.string().max(120),
  decisionMaker: z.string().max(120),
  /** ④ 拿数据钥匙：首期开放清单已确认 */
  dataKeysConfirmed: z.boolean(),
  /** ⑤ 拿时间表：下次会议与立项启动日期（YYYY-MM-DD 或空串） */
  nextMeetingDate: z.string().max(20),
  kickoffDate: z.string().max(20),
  /** 签核区 */
  clientSigner: z.string().max(80),
  clientTitle: z.string().max(80),
  consultant: z.string().max(80),
})
export type SurveyFiveGetsChecklist = z.infer<typeof SurveyFiveGetsChecklistSchema>

/** 空白五拿清单（全部未确认） */
export function createEmptyFiveGetsChecklist(): SurveyFiveGetsChecklist {
  return {
    uniqueGoalConfirmed: false,
    pilotScope: "",
    budgetRange: "",
    decisionMaker: "",
    dataKeysConfirmed: false,
    nextMeetingDate: "",
    kickoffDate: "",
    clientSigner: "",
    clientTitle: "",
    consultant: "",
  }
}

/**
 * 问卷提交载荷（前后端共享 wire format）。
 * - contractVersion 固定为 SURVEY_SUBMISSION_VERSION
 * - fiveGetsChecklist 可选（会议后段才填写）
 */
export const SurveySubmissionSchema = z.object({
  contractVersion: z.literal(SURVEY_SUBMISSION_VERSION),
  mode: SurveyModeSchema,
  clientProfile: SurveyClientProfileSchema,
  guardrails: SurveyGuardrailsSchema,
  marketingAgent: SurveyModuleAnswersSchema,
  salesAgent: SurveyModuleAnswersSchema,
  csAgent: SurveyModuleAnswersSchema,
  opsAgent: SurveyModuleAnswersSchema,
  xGovernance: SurveyModuleAnswersSchema,
  fiveGetsChecklist: SurveyFiveGetsChecklistSchema.optional(),
})
export type SurveySubmission = z.infer<typeof SurveySubmissionSchema>

/** 五大模块答案组键清单（稳定顺序） */
export const SURVEY_MODULE_GROUP_KEYS: SurveyModuleGroupKey[] = [
  "marketingAgent",
  "salesAgent",
  "csAgent",
  "opsAgent",
  "xGovernance",
]

/** 合并五个模块答案组为扁平 questionId → 答案 映射（只读推导用） */
export function flattenSurveyAnswers(
  submission: Pick<
    SurveySubmission,
    "marketingAgent" | "salesAgent" | "csAgent" | "opsAgent" | "xGovernance"
  >,
): Record<string, SurveyAnswerValue> {
  const flat: Record<string, SurveyAnswerValue> = {}
  for (const key of SURVEY_MODULE_GROUP_KEYS) {
    const group = submission[key]
    for (const [qid, value] of Object.entries(group ?? {})) {
      flat[qid] = value
    }
  }
  return flat
}
