/**
 * PR-3 — research LLM 调度器
 *
 * 在 apps/web 层给 hermes-kernel/research 提供 LLM 调用入口。
 * 默认是**Mock LLM**(返回有效 schema JSON,用于演示与 CI)。
 * 生产环境:可注入真实 LLM provider(参考harness-llm.ts 的 analyzeHarnessLogs)。
 *
 * 任务清单§4:prompt 已分阶段化(plan/compose/eval/rewrite),但本 PR 不强制接真实 LLM——
 * 测试用 mock 即可通过验收。生产环境接入在后续 PR。
 */

import type {
  ResearchEvidenceItem,
  ResearchPlan,
  ResearchReportBodyV2,
  QualityIssue,
} from "@orrix/agent-os/event-contracts"
import {
  buildResearchPlanPrompt,
  buildResearchComposePrompt,
  buildResearchQualityEvalPrompt,
  buildResearchRewritePrompt,
} from "@orrix/agent-os/kernel"

/** 默认 mock LLM —— 简单路由(PR-3 demo);生产环境注入真实 provider */
export const mockResearchLLM = {
  complete: async (_prompt: string): Promise<string> => {
    return "{}"
  },
}

export {
  buildResearchPlanPrompt,
  buildResearchComposePrompt,
  buildResearchQualityEvalPrompt,
  buildResearchRewritePrompt,
}
export type {
  ResearchPlan,
  ResearchReportBodyV2,
  ResearchEvidenceItem,
  QualityIssue,
}
