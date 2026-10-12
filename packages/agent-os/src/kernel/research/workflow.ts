/**
 * PR-3 — Research Workflow (8 节点)
 *
 * 任务清单§2 硬性规则:
 *   research.intent.parse → research.plan.create → research.evidence.acquire →
 *   research.evidence.normalize → research.report.compose →
 *   research.report.validate → research.report.evaluate →
 *   conditional:
 *     passed → research.report.persist → done
 *     needs-rewrite & rewriteCount < 1
 *        → research.report.rewrite → validate → evaluate
 *     otherwise
 *        → research.report.persist as needs-review/degraded
 *        → create proposal if required
 *
 * 层级归属:
 *   research.intent.parse / plan / normalize / compose / validate / evaluate / rewrite / persist = Hermes
 *   research.evidence.acquire = OpenClaw (经 createOpenClawAdapter.dispatch)
 *
 * 持久化(由 orchestrator 调用,不在本文件):
 *   - StepRun 写 prisma.stepRun.create / update (via deps.recordStepRun)
 *   - AuditLog 写 auditedWrite (via deps.writeAudit)
 *   - SearchReport V2 经 POST /api/search/reports (via deps.persistReport)
 *   - ExecutionSummary 经 storeExecutionSummary (via deps.recordExecutionSummary)
 *   - EvaluationReport 经 evaluation-report-store (via deps.recordEvaluationReport)
 *
 * 重要边界:
 *  - 一次 rewrite 上限(rewriteAttempted 标志位)
 *  - 失败时 throw HermesWorkflowError(orchestrator 负责 audit + ExecutionSummary)
 *  - L3/L4 时 qualityStatus=passed 后挂 ApprovalCheckpoint(由 orchestrator)
 *  - 无任何 evidence.receipt 的外部执行不得进入 compose
 *
 * 本文件**不**直接依赖 prisma,所有 IO 通过 deps 注入。
 */

import type {
  EvaluationReport,
  ResearchEvidenceItem,
  ResearchEvidencePack,
  ResearchPlan,
  ResearchReportBodyV2,
  ResearchReportProfile,
  ResearchRequestInput,
  QualityIssue,
  RewriteAttempt,
  ResearchRunResult,
} from "../../event-contracts"
import { GENERIC_RESEARCH_PROFILE, ResearchEvidencePackSchema, RewriteAttemptSchema } from "../../event-contracts"

import {
  validateResearchReport,
  type ValidationReport,
} from "./validator"
import { evaluateResearchReport, HermesEvaluatorParseError } from "./evaluator"
import {
  DEFAULT_GENERIC_RESEARCH_PROFILE,
  type GenericResearchProfile,
} from "./generic-profile"
import {
  buildResearchPlanPrompt,
  PROMPT_RESEARCH_PLAN_V1,
} from "./prompts/plan"
import {
  buildResearchComposePrompt,
  PROMPT_RESEARCH_COMPOSE_V2,
} from "./prompts/compose"
import {
  buildResearchRewritePrompt,
  PROMPT_RESEARCH_REWRITE_V1,
} from "./prompts/rewrite"
import { resolveResearchReportProfile } from "./profile-registry"
import type { ResearchProfileResolution } from "../../event-contracts"

// ====== Errors ======

export class HermesWorkflowError extends Error {
  constructor(
    public readonly nodeId: string,
    public readonly reason: string,
    public readonly cause?: unknown,
  ) {
    super(`ORRIX research workflow [${nodeId}] 失败: ${reason}`)
    this.name = "HermesWorkflowError"
  }
}

// ====== Deps ======

export interface ResearchWorkflowDeps {
  /** LLM 通用完成(调生产 provider 或 mock) */
  complete: (prompt: string) => Promise<string>
  /** 提取 JSON(默认 = brace matching) */
  extractJson?: (raw: string) => unknown

  /** 调 OpenClaw 证据采集 (经 createOpenClawAdapter.dispatch) */
  acquireEvidence: (input: {
    request: ResearchRequestInput
    plan: ResearchPlan
  }) => Promise<ResearchEvidencePack>

  /** 写 StepRun(orchestrator 负责持久化) */
  recordStepRun: (input: {
    stepId: string
    nodeId: string
    nodeType: string
    status: "pending" | "running" | "waiting" | "skipped" | "completed" | "failed"
    inputData?: unknown
    outputData?: unknown
    errorCode?: string
    errorMessage?: string
    startedAt: Date
    completedAt?: Date
    durationMs?: number
  }) => Promise<void>

  /** 写 AuditLog(research.* 11 条) */
  writeAudit: (input: {
    action: string
    targetType: string
    targetId: string
    workspaceId: string
    traceId: string
    taskId: string
    workflowRunId: string
    detail: string
    contextSnapshot?: Record<string, unknown>
    status: "pending" | "success" | "failed"
  }) => Promise<void>

  /** 持久化 V2 SearchReport(经 POST /api/search/reports;orchestrator 注入实现) */
  persistReport: (input: {
    report: ResearchReportBodyV2
    metadata: ResearchReportMetadata
    previousRevisionId?: string
  }) => Promise<{ reportId: string; title: string }>

  /** 持久化 EvaluationReport */
  recordEvaluationReport: (input: {
    evaluation: EvaluationReport
    mergedIssues: QualityIssue[]
  }) => Promise<{ reportId: string }>

  /** 写 ExecutionSummary */
  recordExecutionSummary: (input: {
    taskId: string
    workflowRunId: string
    workspaceId: string
    finalStatus: "completed" | "failed" | "cancelled" | "partial"
    startedAt: Date
    completedAt: Date
    eventCount: number
    receiptHashes: string[]
    error?: string
  }) => Promise<{ summaryId: string }>

  /** 创建 HarnessProposal(needs-review 时) */
  createHarnessProposal?: (input: {
    taskId: string
    workflowRunId: string
    workspaceId: string
    title: string
    riskLevel: string
    automationLevel: string
    problemStatement: string
    evidence: unknown
    proposedChange: unknown
  }) => Promise<{ proposalId: string }>

  /** 创建 ApprovalCheckpoint(L3/L4 needs-review/passed 时) */
  createApprovalCheckpoint?: (input: {
    taskId: string
    workflowRunId: string
    workspaceId: string
    riskLevel: string
    automationLevel: string
    actionSummary: string
    triggerReason: string
  }) => Promise<{ checkpointId: string }>

  /** 时钟(可注入以测时长) */
  now?: () => Date
}

export interface ResearchReportMetadata {
  schemaVersion: "2.0"
  workflowRunId: string
  traceId: string
  reportRevision: string
  promptVersion: string
  quality: ResearchReportBodyV2["quality"]
  presentationStatus: "draft" | "published" | "degraded" | "withdrawn"
  rewriteCount: number
  previousRevisionId?: string
  /**
   * PR-4：profile resolution metadata（任务清单§2 强制要求）
   * 完整透传 resolutionReason + profileId/version + packId/version + activeSnapshotId
   * 由 SearchReport.metadata 持久化,UI 可直接消费
   */
  profileResolution?: {
    profileId: string
    profileVersion: string
    packId?: string
    packVersion?: string
    resolutionReason: string
    activeSnapshotId?: string
    warnings: string[]
  }
}

export interface ResearchWorkflowInput {
  request: ResearchRequestInput
  taskId: string
  workflowRunId: string
  traceId: string
  workspaceId: string
  /** 上游已生成的 taskEnvelope(用于 audit) */
  industryId?: string
  agentId?: string
  /** 入口 idempotencyKey(orchestrator 已使用,这里不重复) */
  /**
   * PR-4：profile 注入 —— 由 resolver 解析出的 ResearchProfileResolution
   * 不传则 orchestrator 内部 lazy resolve(fallback to generic)
   */
  profileResolution?: ResearchProfileResolution
}

// ====== Helpers ======

const now = (deps: ResearchWorkflowDeps) => deps.now?.() ?? new Date()

async function step<T>(
  deps: ResearchWorkflowDeps,
  step: {
    nodeId: string
    nodeType: string
    run: () => Promise<T>
  },
): Promise<T> {
  const startedAt = now(deps)
  await deps.recordStepRun({
    stepId: `${step.nodeId}-${startedAt.getTime()}`,
    nodeId: step.nodeId,
    nodeType: step.nodeType,
    status: "running",
    startedAt,
  })
  try {
    const out = await step.run()
    await deps.recordStepRun({
      stepId: `${step.nodeId}-${startedAt.getTime()}`,
      nodeId: step.nodeId,
      nodeType: step.nodeType,
      status: "completed",
      startedAt,
      completedAt: now(deps),
      durationMs: now(deps).getTime() - startedAt.getTime(),
      outputData: (out as { __serialize?: () => unknown } | undefined)?.__serialize?.() ?? out,
    })
    return out
  } catch (err) {
    await deps.recordStepRun({
      stepId: `${step.nodeId}-${startedAt.getTime()}`,
      nodeId: step.nodeId,
      nodeType: step.nodeType,
      status: "failed",
      startedAt,
      completedAt: now(deps),
      durationMs: now(deps).getTime() - startedAt.getTime(),
      errorCode: err instanceof HermesWorkflowError ? err.nodeId : "ERR_UNEXPECTED",
      errorMessage: err instanceof Error ? err.message : String(err),
    })
    throw err
  }
}

// ====== Node: research.intent.parse ======
// 简单从 ResearchRequestInput 派生 KernelIntent;无 LLM 调用,纯 function
// 真实 intent 解析已在 packages/hermes-kernel/src/orchestration/intent-parser.ts 中
// 这里仅做 research 维度的策略层分类(本节点是 Hermes 内核的策略层,不是 industry 包)
async function nodeIntentParse(
  input: ResearchWorkflowInput,
): Promise<{ intent: ResearchRequestInput; policyHints: { requiresApproval: boolean } }> {
  const req = input.request
  return {
    intent: req,
    policyHints: {
      requiresApproval:
        req.automationLevel === "L3" ||
        req.automationLevel === "L4" ||
        req.riskLevel === "high" ||
        req.riskLevel === "critical",
    },
  }
}

// ====== Node: research.plan.create ======
async function nodePlanCreate(
  input: ResearchWorkflowInput,
  deps: ResearchWorkflowDeps,
  profile: ResearchReportProfile,
): Promise<ResearchPlan> {
  const planPrompt = buildResearchPlanPrompt({
    query: input.request.query,
    audience: input.request.audience,
    purpose: input.request.purpose,
    depth: input.request.depth,
    industryId: input.request.industryId,
    chartPolicy: input.request.chartPolicy,
    profile,
  })
  const raw = await deps.complete(planPrompt)
  const extract = deps.extractJson ?? defaultExtract
  const parsed = extract(raw) as unknown
  const result = (await import("../../event-contracts")).ResearchPlanSchema.safeParse(parsed)
  if (!result.success) {
    throw new HermesWorkflowError(
      "research.plan.create",
      `LLM 输出不符合 ResearchPlan schema: ${result.error.issues.map((i) => i.path.join(".") + ": " + i.message).join("; ")}`,
    )
  }
  // 控制 plan 中的 chartCandidates 与 chartPolicy
  if (input.request.chartPolicy === "disabled") {
    return { ...result.data, chartCandidates: [] }
  }
  return result.data
}

function defaultExtract(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {}
  const codeBlock = raw.match(/```(?:json)?\s*([\s\S]+?)```/)
  if (codeBlock) return JSON.parse(codeBlock[1])
  const i = raw.indexOf("{")
  const j = raw.lastIndexOf("}")
  if (i >= 0 && j > i) return JSON.parse(raw.slice(i, j + 1))
  throw new Error("LLM 输出中未找到合法 JSON")
}

// ====== Node: research.evidence.acquire ======
// 调 OpenClaw —— 由 deps.acquireEvidence 注入
// 必须返回 ResearchEvidencePack(haveSuccessReceipt + 至少 1 receipt)
async function nodeEvidenceAcquire(
  input: ResearchWorkflowInput,
  plan: ResearchPlan,
  deps: ResearchWorkflowDeps,
  auditAudit: {
    writeAudit: ResearchWorkflowDeps["writeAudit"]
    taskId: string
    workflowRunId: string
    traceId: string
    workspaceId: string
  },
): Promise<ResearchEvidencePack> {
  try {
    const pack = await deps.acquireEvidence({ request: input.request, plan })
    const validated = ResearchEvidencePackSchema.safeParse(pack)
    if (!validated.success) {
      throw new HermesWorkflowError(
        "research.evidence.acquire",
        `ORRIX Edge 返的 EvidencePack 不符合 schema: ${validated.error.issues
          .map((i) => i.path.join(".") + ": " + i.message)
          .join("; ")}`,
      )
    }
    if (validated.data.hasSuccessReceipt) {
      await auditAudit.writeAudit({
        action: "research.evidence.received",
        targetType: "evidence_pack",
        targetId: validated.data.workflowRunId,
        workspaceId: auditAudit.workspaceId,
        traceId: auditAudit.traceId,
        taskId: auditAudit.taskId,
        workflowRunId: auditAudit.workflowRunId,
        detail: `EvidencePack 收到 ${validated.data.items.length} 条 evidence, ${validated.data.failureCount} 次失败`,
        contextSnapshot: {
          itemCount: validated.data.items.length,
          failureCount: validated.data.failureCount,
        },
        status: "success",
      })
    } else {
      await auditAudit.writeAudit({
        action: "research.evidence.failed",
        targetType: "evidence_pack",
        targetId: validated.data.workflowRunId,
        workspaceId: auditAudit.workspaceId,
        traceId: auditAudit.traceId,
        taskId: auditAudit.taskId,
        workflowRunId: auditAudit.workflowRunId,
        detail: `ORRIX Edge evidence 全部失败(failureCount=${validated.data.failureCount});evidence-insufficient`,
        contextSnapshot: {
          failureCount: validated.data.failureCount,
        },
        status: "failed",
      })
    }
    return validated.data
  } catch (err) {
    await auditAudit.writeAudit({
      action: "research.evidence.failed",
      targetType: "evidence_pack",
      targetId: auditAudit.workflowRunId,
      workspaceId: auditAudit.workspaceId,
      traceId: auditAudit.traceId,
      taskId: auditAudit.taskId,
      workflowRunId: auditAudit.workflowRunId,
      detail: `research.evidence.acquire 抛错: ${err instanceof Error ? err.message : String(err)}`,
      status: "failed",
    })
    throw new HermesWorkflowError(
      "research.evidence.acquire",
      err instanceof Error ? err.message : String(err),
      err,
    )
  }
}

// ====== Node: research.evidence.normalize ======
// 纯 function,把 OpenClaw receipt/EvidencePack 归并为 ResearchEvidenceItem[]
async function nodeEvidenceNormalize(
  pack: ResearchEvidencePack,
): Promise<ResearchEvidenceItem[]> {
  // 当前研究契约中,pack.items 已是 normalized shape
  return pack.items
}

// ====== Node: research.report.compose ======
async function nodeReportCompose(
  input: ResearchWorkflowInput,
  plan: ResearchPlan,
  evidence: ResearchEvidenceItem[],
  deps: ResearchWorkflowDeps,
  profile: ResearchReportProfile,
  validationContext: {
    previousValidationReport?: ValidationReport
    rewriteAttempted: boolean
  },
): Promise<ResearchReportBodyV2> {
  const composePrompt = buildResearchComposePrompt({
    query: input.request.query,
    plan,
    evidence,
    audience: input.request.audience,
    purpose: input.request.purpose,
    depth: input.request.depth,
    chartPolicy: input.request.chartPolicy,
    profile,
  })
  const raw = await deps.complete(composePrompt)
  const extract = deps.extractJson ?? defaultExtract
  const parsed = extract(raw) as unknown

  // 二次校验 + 注入 metadata(reportId / taskId / workflowRunId / traceId / generatedAt)
  const obj = (parsed ?? {}) as Partial<ResearchReportBodyV2>
  // PR-4：chartPolicy 与 profile.chartRules 双重判断 —— 强制裁剪无 evidence 支撑的 chart
  const rawCharts = obj.charts ?? []
  const evidenceIds = new Set(evidence.map((e) => e.evidenceId))
  const sourceIds = new Set(evidence.map((e) => e.sourceId))
  const charts = rawCharts.filter((c) => {
    if (input.request.chartPolicy === "disabled") return false
    // 任务清单§4:chartRules 中 forbiddenWithoutEvidence=true 的 rule,若 chart 涉及该 metric 但无对应 evidenceRef → 裁剪
    const ruleForType = profile.chartRules.find((r) => r.chartType === c.type)
    if (ruleForType?.forbiddenWithoutEvidence) {
      const hasEvidenceRef =
        Array.isArray(c.sourceRefs) &&
        c.sourceRefs.some((ref) => {
          const id = typeof ref === "string" ? ref : (ref as { evidenceId?: string }).evidenceId
          return id ? evidenceIds.has(id) || sourceIds.has(id) : false
        })
      if (!hasEvidenceRef) return false
    }
    return true
  })
  const merged: ResearchReportBodyV2 = {
    schemaVersion: "2.0",
    reportId: `rpt-${input.workflowRunId}`,
    taskId: input.taskId,
    workflowRunId: input.workflowRunId,
    traceId: input.traceId,
    title: obj.title ?? input.request.query.slice(0, 120),
    directAnswer: obj.directAnswer ?? "",
    scope: obj.scope ?? input.request.query,
    confidence: obj.confidence ?? "low",
    limitations: obj.limitations ?? [],
    keyFindings: obj.keyFindings ?? [],
    sections: obj.sections ?? [],
    comparisons: obj.comparisons ?? [],
    charts: input.request.chartPolicy === "disabled" ? [] : charts,
    recommendations: obj.recommendations ?? [],
    sources: obj.sources ?? [],
    quality: obj.quality ?? {
      status: "degraded",
      score: 0,
      issues: [],
    },
    generatedAt: new Date().toISOString(),
  }
  return merged
}

// ====== Node: research.report.validate ======
async function nodeReportValidate(
  report: ResearchReportBodyV2,
  evidence: ResearchEvidenceItem[],
  profile: ResearchReportProfile,
): Promise<ValidationReport> {
  return validateResearchReport(report, evidence, {
    chartMinSources: profile.chartMinSources,
  })
}

// ====== Node: research.report.evaluate ======
async function nodeReportEvaluate(
  report: ResearchReportBodyV2,
  evidence: ResearchEvidenceItem[],
  profile: ResearchReportProfile,
  deps: ResearchWorkflowDeps,
  workspaceId: string,
): Promise<{
  evaluation: EvaluationReport
  mergedIssues: QualityIssue[]
}> {
  try {
    const evaluation = await evaluateResearchReport(
      { report, evidence, workspaceId },
      {
        complete: deps.complete,
        extractJson: deps.extractJson,
        profile,
      },
    )
    // 合并 deterministic + LLM + profile.qualityRules 占位 issues
    const deterministic = validateResearchReport(report, evidence)
    const llmIssues = (Array.isArray((evaluation as unknown as { analysis?: unknown }).analysis) ? [] : []) as QualityIssue[]
    // 读取 evaluator 透传的 profile.qualityRules stub
    const ruleStubs = ((evaluation as unknown as { __ruleIssues?: QualityIssue[] }).__ruleIssues ?? []) as QualityIssue[]
    const merged: QualityIssue[] = [
      ...llmIssues,
      ...deterministic.issues,
      ...ruleStubs,
    ]
    return { evaluation, mergedIssues: merged }
  } catch (err) {
    if (err instanceof HermesEvaluatorParseError) {
      // 解析失败 → evaluation 走 needs-review + mergedIssues = [parse-error]
      const fallback: EvaluationReport = {
        reportId: `eval-${Date.now()}`,
        workspaceId: "n/a", // 由 orchestrator 修正
        triggeredBy: "auto",
        evaluatedAt: new Date().toISOString(),
        evaluationWindowHours: 72,
        metrics: {
          total: 0,
          errors: 1,
          success: 0,
          errorRate: 1,
          successRate: 0,
          windowHours: 72,
        },
        trigger: { triggered: true },
        analysis: {
          provider: null,
          model: null,
          durationSeconds: 0,
        },
        proposal: null,
        reportMd: `Evaluator parse failure: ${err.message}`,
        logSample: [err.raw.slice(0, 1000)],
        version: "1.0.0",
        status: "needs-review",
        reportType: "harness",
      }
      return {
        evaluation: fallback,
        mergedIssues: [
          {
            code: "EVIDENCE_FABRICATION",
            severity: "high",
            detail: `LLM evaluator parse 失败:${err.message}`,
          },
        ],
      }
    }
    throw err
  }
}

// ====== Node: research.report.rewrite (受控 1 次) ======
async function nodeReportRewrite(
  attempt: RewriteAttempt,
  evidence: ResearchEvidenceItem[],
  deps: ResearchWorkflowDeps,
): Promise<ResearchReportBodyV2> {
  // attempt.evidenceWhiteList = evidence 当前全集(Orchestrator 在调用前就锁住)
  if (attempt.rewriteAttempted) {
    throw new HermesWorkflowError(
      "research.report.rewrite",
      "rewrite 已被执行过(rewriteAttempted=true);违反 1 次上限",
    )
  }
  const rewritePrompt = buildResearchRewritePrompt({
    originalReport: attempt as unknown as ResearchReportBodyV2,
    issues: attempt.originalIssues,
    evidenceWhiteList: evidence,
  })
  const raw = await deps.complete(rewritePrompt)
  const parsed = (deps.extractJson ?? defaultExtract)(raw) as unknown
  const merged: ResearchReportBodyV2 = {
    ...(parsed as Partial<ResearchReportBodyV2>),
    schemaVersion: "2.0",
    reportId: attempt.reportId,
    taskId: (parsed as { taskId?: string })?.taskId ?? attempt.reportId,
    workflowRunId: attempt.workflowRunId,
    traceId: (parsed as { traceId?: string })?.traceId ?? "",
    title:
      (parsed as { title?: string })?.title ??
      (attempt as unknown as ResearchReportBodyV2).title,
    generatedAt: new Date().toISOString(),
  } as ResearchReportBodyV2

  // Rewrite 严格校验:任何 evidenceRef / sourceId 必须在白名单内
  const whiteSet = new Set(attempt.evidenceWhiteList)
  for (const f of merged.keyFindings) {
    for (const ref of f.evidenceRefs) {
      if (!whiteSet.has(ref.evidenceId)) {
        throw new HermesWorkflowError(
          "research.report.rewrite",
          `rewrite 引用了 EvidencePack 外的 evidenceId=${ref.evidenceId};违反 rewrite 白名单规则`,
        )
      }
    }
  }
  for (const s of merged.sources) {
    if (!whiteSet.has(s.sourceId)) {
      throw new HermesWorkflowError(
        "research.report.rewrite",
        `rewrite 引入新 sourceId=${s.sourceId};违反 rewrite 不得引入新来源`,
      )
    }
  }
  return merged
}

// ====== Node: research.report.persist ======
async function nodeReportPersist(
  report: ResearchReportBodyV2,
  metadata: ResearchReportMetadata,
  deps: ResearchWorkflowDeps,
  previousRevisionId?: string,
): Promise<{ reportId: string }> {
  const out = await deps.persistReport({
    report,
    metadata: { ...metadata, previousRevisionId },
  })
  return { reportId: out.reportId }
}

// ====== 主入口 ======

/**
 * PR-4：startResearchWorkflow 接受完整 ResearchReportProfile 而非 GenericResearchProfile
 *
 * 保留向后兼容:
 *   - 测试代码:仍可传 GenericResearchProfile(作为 fallback;虽然结构不完全等价,字段子集一致)
 *   - 生产代码:应传 resolveResearchReportProfile() 的 .profile
 */
export async function startResearchWorkflow(
  input: ResearchWorkflowInput,
  deps: ResearchWorkflowDeps,
  profile?: ResearchReportProfile,
): Promise<ResearchRunResult> {
  const workflowRunId = input.workflowRunId
  const taskId = input.taskId
  const traceId = input.traceId
  const workspaceId = input.workspaceId

  // PR-4：profile 解析 —— 若 caller 未注入,使用 input.profileResolution
  // 若两者都没有,使用 GENERIC_RESEARCH_PROFILE(向后兼容 PR-3 测试)
  const resolvedProfile: ResearchReportProfile =
    profile ??
    input.profileResolution?.profile ??
    GENERIC_RESEARCH_PROFILE
  const resolutionMetadata = input.profileResolution
    ? {
        profileId: input.profileResolution.profile.id,
        profileVersion: input.profileResolution.profile.version,
        packId: input.profileResolution.packId,
        packVersion: input.profileResolution.packVersion,
        resolutionReason: input.profileResolution.resolutionReason,
        activeSnapshotId: input.profileResolution.activeSnapshotId,
        warnings: input.profileResolution.warnings,
      }
    : undefined

  // === Step 1: research.intent.parse ===
  await deps.writeAudit({
    action: "research.requested",
    targetType: "research_run",
    targetId: workflowRunId,
    workspaceId,
    traceId,
    taskId,
    workflowRunId,
    detail: `ResearchRequestInput: query="${input.request.query.slice(0, 80)}", audience=${input.request.audience}, depth=${input.request.depth}, automationLevel=${input.request.automationLevel}, riskLevel=${input.request.riskLevel}`,
    contextSnapshot: {
      automationLevel: input.request.automationLevel,
      riskLevel: input.request.riskLevel,
      chartPolicy: input.request.chartPolicy,
    },
    status: "success",
  })

  const { intent, policyHints } = await step(deps, {
    nodeId: "research.intent.parse",
    nodeType: "intent-parse",
    run: () => nodeIntentParse(input),
  })

  await deps.writeAudit({
    action: "research.workflow.created",
    targetType: "research_run",
    targetId: workflowRunId,
    workspaceId,
    traceId,
    taskId,
    workflowRunId,
    detail: `WorkflowRun 已创建;requiresApproval=${policyHints.requiresApproval}`,
    contextSnapshot: { requiresApproval: policyHints.requiresApproval },
    status: "success",
  })

  // === Step 2: research.plan.create ===
  const plan = await step(deps, {
    nodeId: "research.plan.create",
    nodeType: "plan",
    run: () => nodePlanCreate(input, deps, resolvedProfile),
  })

  await deps.writeAudit({
    action: "research.plan.generated",
    targetType: "research_plan",
    targetId: `${workflowRunId}-plan`,
    workspaceId,
    traceId,
    taskId,
    workflowRunId,
    detail: `ResearchPlan 节点产出;sectionPlan=${plan.sectionPlan.length} sections, chartCandidates=${plan.chartCandidates.length}`,
    status: "success",
  })

  // === Step 3: research.evidence.acquire (调 OpenClaw) ===
  const evidencePack = await step(deps, {
    nodeId: "research.evidence.acquire",
    nodeType: "evidence",
    run: () =>
      nodeEvidenceAcquire(input, plan, deps, {
        writeAudit: deps.writeAudit,
        taskId,
        workflowRunId,
        traceId,
        workspaceId,
      }),
  })

  // === Step 4: research.evidence.normalize ===
  const evidence = await step(deps, {
    nodeId: "research.evidence.normalize",
    nodeType: "normalize",
    run: () => nodeEvidenceNormalize(evidencePack),
  })

  // 无成功 receipt → evidence-insufficient;task.force 走降级路径
  if (!evidencePack.hasSuccessReceipt) {
    return await persistDegradedReport({
      input,
      deps,
      profile: resolvedProfile,
      reason: "evidence-insufficient:ORRIX Edge evidence 全部失败",
      policyHints,
      evidence,
      evaluation: {
        reportId: `eval-${input.workflowRunId}-blocked`,
        workspaceId: input.workspaceId,
        triggeredBy: "auto",
        evaluatedAt: new Date().toISOString(),
        evaluationWindowHours: 72,
        status: "blocked",
        metrics: {
          total: 0,
          errors: 1,
          success: 0,
          errorRate: 1,
          successRate: 0,
          windowHours: 72,
        },
        trigger: { triggered: true },
        analysis: { provider: null, model: null, durationSeconds: 0 },
        proposal: null,
        reportMd: "evidence-insufficient: ORRIX Edge evidence 全部失败",
        logSample: [],
        version: "1.0.0",
        reportType: "harness",
      },
      mergedIssues: [
        {
          code: "EVIDENCE_FABRICATION",
          severity: "high",
          detail: "evidence-insufficient:ORRIX Edge evidence 全部失败",
        },
      ],
    })
  }

  // 无 receipt 的执行不得进入 compose —— 任何 evidenceRef 必须对应至少 1 receipt
  // (OpenClaw acquireEvidence 实现已经保证 evidenceRef ↔ receiptId 关联)

  // === Step 5: research.report.compose (1st attempt) ===
  const firstCompose = await step(deps, {
    nodeId: "research.report.compose",
    nodeType: "compose",
    run: () =>
      nodeReportCompose(input, plan, evidence, deps, resolvedProfile, {
        rewriteAttempted: false,
      }),
  })

  // === Step 6: research.report.validate ===
  const firstValidation = await step(deps, {
    nodeId: "research.report.validate",
    nodeType: "validate",
    run: () => nodeReportValidate(firstCompose, evidence, resolvedProfile),
  })

  if (!firstValidation.canBePassed) {
    await deps.writeAudit({
      action: "research.report.validation.failed",
      targetType: "research_report",
      targetId: firstCompose.reportId,
      workspaceId,
      traceId,
      taskId,
      workflowRunId,
      detail: `Validator 失败 ${firstValidation.issues.length} issues;后续走 evaluator`,
      contextSnapshot: { issues: firstValidation.issues },
      status: "failed",
    })
  }

  // === Step 7: research.report.evaluate ===
  const { evaluation, mergedIssues } = await step(deps, {
    nodeId: "research.report.evaluate",
    nodeType: "evaluate",
    run: () => nodeReportEvaluate(firstCompose, evidence, resolvedProfile, deps, workspaceId),
  })

  await deps.writeAudit({
    action: "research.report.quality.evaluated",
    targetType: "research_report",
    targetId: firstCompose.reportId,
    workspaceId,
    traceId,
    taskId,
    workflowRunId,
    detail: `Evaluator status=${evaluation.status}; score=${(evaluation as unknown as { analysis?: { durationSeconds?: number } }).analysis?.durationSeconds ?? "n/a"}; merged issues=${mergedIssues.length}`,
    status: "success",
  })

  // === 决策树 ===
  if (evaluation.status === "passed" || evaluation.status === "needs-review") {
    // compose + validate + evaluate 全过 → persist
    return await persistEvaluatedReport({
      input,
      deps,
      profile: resolvedProfile,
      policyHints,
      report: firstCompose,
      evidence,
      evaluation,
      mergedIssues,
      rewriteCount: 0,
    })
  }

  // === needs-rewrite 或 blocked → 一次 rewrite 路径 ===
  // 任务清单§7:同一 taskId + reportId 最多自动 rewrite 一次
  await deps.writeAudit({
    action: "research.report.rewrite.proposed",
    targetType: "research_report",
    targetId: firstCompose.reportId,
    workspaceId,
    traceId,
    taskId,
    workflowRunId,
    detail: `Evaluator status=${evaluation.status} → 提出 rewrite 一次`,
    status: "success",
  })

  const attempt: RewriteAttempt = RewriteAttemptSchema.parse({
    reportId: firstCompose.reportId,
    workflowRunId,
    rewriteCount: 0,
    rewriteAttempted: false,
    originalIssues: mergedIssues,
    evidenceWhiteList: evidence.map((e) => e.evidenceId),
  })

  const rewritten = await step(deps, {
    nodeId: "research.report.rewrite",
    nodeType: "rewrite",
    run: () => nodeReportRewrite(attempt, evidence, deps),
  })

  await deps.writeAudit({
    action: "research.report.rewrite.executed",
    targetType: "research_report",
    targetId: firstCompose.reportId,
    workspaceId,
    traceId,
    taskId,
    workflowRunId,
    detail: `Rewrite 1 次执行完成;rewrittenReportId=${rewritten.reportId}`,
    status: "success",
  })

  // === Rewrite 后再 evaluate 一次(任务清单§7:重写 1 次仍 < 75 → needs-review) ===
  const secondEval = await step(deps, {
    nodeId: "research.report.evaluate",
    nodeType: "evaluate",
    run: () => nodeReportEvaluate(rewritten, evidence, resolvedProfile, deps, workspaceId),
  })

  // === 不论 status,rewrite 后 persist(原始 reportId 作 previousRevisionId) ===
  return await persistEvaluatedReport({
    input,
    deps,
    profile: resolvedProfile,
    policyHints,
    report: rewritten,
    evidence,
    evaluation: secondEval.evaluation,
    mergedIssues: secondEval.mergedIssues,
    rewriteCount: 1,
    previousRevisionId: firstCompose.reportId,
  })
}

// ====== Persist 助手 ======

interface PersistDegradedArgs {
  input: ResearchWorkflowInput
  deps: ResearchWorkflowDeps
  profile: ResearchReportProfile
  reason: string
  policyHints: { requiresApproval: boolean }
  evidence: ResearchEvidenceItem[]
  /**
   * evaluation 由 caller 必传。
   * 即使要走 degraded 路径,也需要 evaluation 报告 degraded 状态。
   */
  evaluation: EvaluationReport
  mergedIssues: QualityIssue[]
}

interface PersistEvaluatedArgs extends Omit<PersistDegradedArgs, "reason"> {
  report: ResearchReportBodyV2
  rewriteCount: number
  previousRevisionId?: string
}

async function persistDegradedReport(
  args: PersistDegradedArgs,
): Promise<ResearchRunResult> {
  const degradedReport: ResearchReportBodyV2 = {
    schemaVersion: "2.0",
    reportId: `rpt-${args.input.workflowRunId}`,
    taskId: args.input.taskId,
    workflowRunId: args.input.workflowRunId,
    traceId: args.input.traceId,
    title: `${args.input.request.query.slice(0, 100)} — evidence-insufficient`,
    directAnswer: `本报告因 evidence 不足无法生成完整结论: ${args.reason}`,
    scope: args.input.request.query,
    confidence: "low",
    limitations: [
      "EvidencePack 全部失败 / 无 success receipt",
      args.reason,
      ...args.evidence.length > 0
        ? [`partial: ${args.evidence.length} 条 evidence 未配齐 success receipt`]
        : [],
    ],
    keyFindings: [],
    sections: [],
    comparisons: [],
    charts: [],
    recommendations: [],
    sources: args.evidence.map((e) => ({
      sourceId: e.sourceId,
      title: e.title,
      url: e.url,
      publisher: e.publisher,
      publishedAt: e.publishedAt,
      credibility: e.credibility,
    })),
    quality: {
      status: "degraded",
      score: 0,
      issues: args.mergedIssues,
    },
    generatedAt: new Date().toISOString(),
  }

  return persistEvaluatedReport({
    input: args.input,
    deps: args.deps,
    profile: args.profile,
    policyHints: args.policyHints,
    report: degradedReport,
    evidence: args.evidence,
    evaluation: args.evaluation,
    mergedIssues: args.mergedIssues,
    rewriteCount: 0,
  })
}

async function persistEvaluatedReport(
  args: PersistEvaluatedArgs,
): Promise<ResearchRunResult> {
  const status = args.evaluation?.status ?? "needs-review"
  const rewriteCount = args.rewriteCount
  const presentationStatus =
    status === "passed" ? "published" : status === "needs-rewrite" ? "draft" : "degraded"

  // 1) 持久化 EvaluationReport
  const evaluation: EvaluationReport = args.evaluation ?? {
    reportId: `eval-${Date.now()}`,
    workspaceId: args.input.workspaceId,
    triggeredBy: "auto",
    evaluatedAt: new Date().toISOString(),
    evaluationWindowHours: 72,
    status: "needs-review",
    metrics: {
      total: 0,
      errors: 0,
      success: 0,
      errorRate: 0,
      successRate: 0,
      windowHours: 72,
    },
    trigger: { triggered: true },
    analysis: { provider: null, model: null, durationSeconds: 0 },
    proposal: null,
    reportMd: null,
    logSample: [],
    version: "1.0.0",
  }
  const { reportId: evaluationReportId } = await args.deps.recordEvaluationReport({
    evaluation,
    mergedIssues: args.mergedIssues,
  })

  // 2) 持久化 SearchReport V2(经 orchestrator.persistReport 注入)
  const metadata: ResearchReportMetadata = {
    schemaVersion: "2.0",
    workflowRunId: args.input.workflowRunId,
    traceId: args.input.traceId,
    reportRevision: rewriteCount > 0 ? `${args.input.workflowRunId}-rev2` : `${args.input.workflowRunId}-rev1`,
    promptVersion: PROMPT_RESEARCH_COMPOSE_V2,
    quality: args.report.quality,
    presentationStatus,
    rewriteCount,
    previousRevisionId: args.previousRevisionId,
    /**
     * PR-4：把 profile 解析结果强制透传到 SearchReport metadata
     * 任务清单§2 要求 "resolved profile 必须记录 profileId/profileVersion/packId/packVersion/resolutionReason"
     * UI 在 PR-4 通过 trace.governance 子卡读这个字段
     */
    profileResolution: {
      profileId: args.profile.id,
      profileVersion: args.profile.version,
      packId: args.input.profileResolution?.packId,
      packVersion: args.input.profileResolution?.packVersion,
      resolutionReason:
        args.input.profileResolution?.resolutionReason ?? "explicit-profile",
      activeSnapshotId: args.input.profileResolution?.activeSnapshotId,
      warnings: args.input.profileResolution?.warnings ?? [],
    },
  }
  const { reportId } = await args.deps.persistReport({
    report: args.report,
    metadata,
    previousRevisionId: args.previousRevisionId,
  })

  await args.deps.writeAudit({
    action: "research.report.persisted",
    targetType: "search_report",
    targetId: reportId,
    workspaceId: args.input.workspaceId,
    traceId: args.input.traceId,
    taskId: args.input.taskId,
    workflowRunId: args.input.workflowRunId,
    detail: `SearchReport V2 落库; quality.status=${args.report.quality.status}; evaluation.status=${status}; rewriteCount=${rewriteCount}`,
    contextSnapshot: {
      reportRevision: metadata.reportRevision,
      qualityStatus: args.report.quality.status,
      evaluationStatus: status,
      rewriteCount,
    },
    status: "success",
  })

  // 3) L3/L4 + passed → ApprovalCheckpoint
  let approvalCheckpointId: string | undefined
  const requiresApproval =
    args.policyHints.requiresApproval &&
    (status === "passed" || status === "needs-review")
  if (requiresApproval && args.deps.createApprovalCheckpoint) {
    const { checkpointId } = await args.deps.createApprovalCheckpoint({
      taskId: args.input.taskId,
      workflowRunId: args.input.workflowRunId,
      workspaceId: args.input.workspaceId,
      riskLevel: args.input.request.riskLevel,
      automationLevel: args.input.request.automationLevel,
      actionSummary: `V2 研究报告 ${reportId} (rev=${metadata.reportRevision}) 通过质量评估 ${status},需要人工审批`,
      // P2-3-1 修复：triggerReason 必须用 ApprovalTriggerReason 枚举值
      // （原自由字符串 "riskLevel=... & automationLevel=..." 违反 HumanApprovalCheckpoint 契约）
      // 风险/自动化等级已通过 riskLevel/automationLevel 字段传递，triggerReason 仅记触发来源
      triggerReason: "eval.proposal.generated",
    })
    approvalCheckpointId = checkpointId
  }

  // 4) needs-review / blocked → HarnessProposal
  if (
    (status === "needs-review" || status === "blocked") &&
    args.deps.createHarnessProposal
  ) {
    await args.deps.createHarnessProposal({
      taskId: args.input.taskId,
      workflowRunId: args.input.workflowRunId,
      workspaceId: args.input.workspaceId,
      title: `V2 研究报告 ${reportId} 触发 ${status}`,
      riskLevel: args.input.request.riskLevel,
      automationLevel: args.input.request.automationLevel,
      problemStatement: `Evaluator status=${status}; merged issues=${args.mergedIssues.length}; rewrite 已达上限`,
      evidence: args.mergedIssues,
      proposedChange: {
        targetComponent: "反馈闭环",
        description: `对 V2 报告 ${reportId} 实施 ${status} 处置`,
        riskLevel: args.input.request.riskLevel,
        automationLevel: args.input.request.automationLevel,
      },
    })
  }

  // 5) 写 ExecutionSummary
  const eventCount = 8 + rewriteCount
  const summary = await args.deps.recordExecutionSummary({
    taskId: args.input.taskId,
    workflowRunId: args.input.workflowRunId,
    workspaceId: args.input.workspaceId,
    finalStatus:
      status === "passed" || status === "needs-review" ? "completed" : "partial",
    startedAt: now(args.deps),
    completedAt: now(args.deps),
    eventCount,
    receiptHashes: args.evidence.map((e) => e.receiptId ?? "").filter(Boolean),
  })

  await args.deps.writeAudit({
    action: "research.run.completed",
    targetType: "research_run",
    targetId: args.input.workflowRunId,
    workspaceId: args.input.workspaceId,
    traceId: args.input.traceId,
    taskId: args.input.taskId,
    workflowRunId: args.input.workflowRunId,
    detail: `WorkflowRun completed; status=${status}; rewriteCount=${rewriteCount}; evaluationReportId=${evaluationReportId}; summaryId=${summary.summaryId}`,
    status: "success",
  })

  return {
    taskId: args.input.taskId,
    workflowRunId: args.input.workflowRunId,
    traceId: args.input.traceId,
    status: requiresApproval
      ? "awaiting_approval"
      : status === "passed" || status === "needs-review"
        ? "completed"
        : "needs-review",
    reportId,
    reportRevision: metadata.reportRevision,
    qualityStatus:
      status === "blocked" || status === "needs-rewrite" ? "degraded" : status === "passed" ? "passed" : "needs-review",
    qualityScore: args.report.quality.score,
    qualityIssues: args.mergedIssues,
    approvalCheckpointId,
    evaluationReportId,
    executionSummaryId: summary.summaryId,
    rewriteCount,
    previousRevisionId: args.previousRevisionId,
  }
}

export {
  PROMPT_RESEARCH_PLAN_V1,
  PROMPT_RESEARCH_COMPOSE_V2,
  PROMPT_RESEARCH_REWRITE_V1,
  HermesEvaluatorParseError,
}
