/**
 * 罗盘 V2 运行时草稿与契约转换（Contract-First 边界）
 *
 * 工作台内部以扁平 answers 维护作答状态（便于题目查找），
 * 提交前经 toCompassSubmission 分组为七大模块答案组（契约 wire format），
 * 服务端以 CompassSubmissionSchema 严格校验。
 */

import {
  COMPASS_SUBMISSION_VERSION,
  CompassSubmissionSchema,
  createEmptyFiveGetsChecklist,
  type CompassCountry,
  type CompassFiveGetsChecklist,
  type CompassPackageMode,
  type CompassSubmission,
  type KnowledgePipeline,
  type SurveyAnswerValue,
  type SurveyClientProfile,
  type SurveyGuardrails,
  type SurveyMode,
  type SurveySupplements,
} from "@orrix/agent-os/event-contracts";
import { ALL_QUESTIONS, SURVEY_MODULES } from "@/lib/diagnosis/questions";
import { FINANCE_QUESTIONS, HR_QUESTIONS } from "./extended-questions";
import type { ModuleId } from "@/lib/diagnosis/types";

/** 罗盘 V2 企业基线（跨国通用：本地货币薪资 + 行业 ID，替代 V1 的业态/HKD 专属字段） */
export type CompassClientProfile = Omit<
  SurveyClientProfile,
  "avgMonthlySalaryHKD" | "businessType"
> & {
  /** 细分行业 ID（来自行业字典；空串 = 未选择） */
  industryId: string;
  /** 前线员工平均月薪（按所选国家本地货币） */
  avgMonthlySalary: number;
};

/** 罗盘 V2 运行时草稿 */
export interface CompassDraft {
  mode: SurveyMode;
  packageMode: CompassPackageMode;
  country: CompassCountry;
  profile: CompassClientProfile;
  guardrails: SurveyGuardrails;
  /** 五大基础模块 + HR/财务 + X 治理 的扁平作答（questionId → 值） */
  answers: Record<string, SurveyAnswerValue>;
  /** 现场补充说明（questionId → 客户原话/现场数据/特殊约束），提升方案真实性与可落地性 */
  supplements: SurveySupplements;
  knowledge: KnowledgePipeline;
  fiveGets: CompassFiveGetsChecklist;
}

/** 全量题目索引（40 基础 + 12 扩展） */
export const ALL_COMPASS_QUESTIONS = [
  ...ALL_QUESTIONS,
  ...HR_QUESTIONS,
  ...FINANCE_QUESTIONS,
];

/**
 * 草稿 → 契约提交载荷（按题目归属分组成七大模块答案组）。
 * 服务端以 CompassSubmissionSchema 严格校验本输出。
 */
export function toCompassSubmission(draft: CompassDraft): CompassSubmission {
  const grouped: Record<string, Record<string, SurveyAnswerValue>> = {
    marketingAgent: {},
    salesAgent: {},
    csAgent: {},
    opsAgent: {},
    hrAgent: {},
    financeAgent: {},
    xGovernance: {},
  };
  const groupIdByModule: Record<ModuleId, string> = {
    marketing: "marketingAgent",
    sales: "salesAgent",
    support: "csAgent",
    ops: "opsAgent",
    hr: "hrAgent",
    finance: "financeAgent",
    governance: "xGovernance",
  };
  const answerableModules = new Set(
    SURVEY_MODULES.map((m) => m.id),
  );
  for (const q of ALL_COMPASS_QUESTIONS) {
    const value = draft.answers[q.id];
    if (value == null) continue;
    // 扩展题库（HR/财务）仅在套餐 2 提交；基础题库始终提交
    const isExtended = !answerableModules.has(q.module);
    if (isExtended && draft.packageMode !== "enterprise_6x") continue;
    grouped[groupIdByModule[q.module]][q.id] = value;
  }
  const supplements = Object.fromEntries(
    Object.entries(draft.supplements).filter(([, text]) => text.trim().length > 0),
  );
  return CompassSubmissionSchema.parse({
    contractVersion: COMPASS_SUBMISSION_VERSION,
    mode: draft.mode,
    country: draft.country,
    packageMode: draft.packageMode,
    clientProfile: draft.profile,
    guardrails: draft.guardrails,
    supplements,
    marketingAgent: grouped.marketingAgent,
    salesAgent: grouped.salesAgent,
    csAgent: grouped.csAgent,
    opsAgent: grouped.opsAgent,
    hrAgent: grouped.hrAgent,
    financeAgent: grouped.financeAgent,
    xGovernance: grouped.xGovernance,
    knowledgePipeline: draft.knowledge,
    fiveGetsChecklist: draft.fiveGets,
  });
}

/** 默认知识库管线配置（均衡推荐值） */
export function createDefaultKnowledgePipeline(): KnowledgePipeline {
  return {
    assetTypes: ["complex_docs"],
    totalDocPages: 10_000,
    totalAvHours: 50,
    cleaningOperators: ["table_restore", "multilingual_ocr_asr"],
    chunkingMode: "semantic",
    chunkSizeTokens: 512,
    chunkOverlapPct: 15,
    hybridRetrieval: true,
    graphExtraction: false,
    embeddingModel: "bge_m3",
    vectorStore: "pgvector",
  };
}

/** 空白初始草稿（默认值随国家基线联动由调用方覆写薪资） */
export function createInitialCompassDraft(country: CompassCountry = "hk"): CompassDraft {
  return {
    mode: "quick",
    packageMode: "growth_4x",
    country,
    profile: {
      clientName: "",
      industryId: "",
      branchCount: 3,
      frontlineStaffCount: 12,
      avgMonthlySalary: 22_000,
      noShowRatePct: 20,
      coreGoal: null,
    },
    guardrails: {
      dailyContentBudgetCapHKD: 2000,
      minDiscountFloorPct: 85,
      frontlineSoothingQuotaHKD: 300,
    },
    answers: {},
    supplements: {},
    knowledge: createDefaultKnowledgePipeline(),
    fiveGets: {
      ...createEmptyFiveGetsChecklist(),
      knowledgeSampleHandoverConfirmed: false,
    },
  };
}
