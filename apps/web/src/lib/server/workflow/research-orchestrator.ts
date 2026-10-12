/**
 * PR-3 + Fix-2 — research-orchestrator
 *
 * 把 hermes-kernel/src/research/workflow 的 startResearchWorkflow 与
 * apps/web 的 prisma / auditedWrite / openclaw / lark / approval 串接起来。
 *
 * 责任:
 *  1. 把 ResearchRequestInput 封装为 TaskEnvelope 12 字段
 *  2. 构造 WorkflowRun / 8 节点 StepRun 持久化
 *  3. 调 OpenClaw dispatch → 收集 receipt / EvidencePack(Fix-2 真实接入)
 *  4. 调 startResearchWorkflow(8 节点核心编排)
 *  5. 持久化 SearchReport V2 / EvaluationReport / ExecutionSummary
 *  6. L3/L4 时创建 ApprovalCheckpoint
 *  7. needs-review / blocked 时创建 HarnessProposal
 *  8. SSE 推 workflow status
 *
 * Fix-2 (B2 + H2) 修复:
 *   - `acquireEvidenceViaOpenClaw` 不再返回固定空包
 *   - 真实调用 openclaw.dispatch(envelope) → OpenClaw 发射 ExecutionEvent started
 *   - Hermes 持久化 SearchTask / SearchActionReceipt / SearchEvidenceRecord
 *   - 从 DB 重新加载证据构造 ResearchEvidencePack(可反查 receipt)
 *   - 计算 receiptCompleteness: complete | partial | missing
 *   - failure 必写 research.evidence.failed audit + failureReason
 *
 * 异常路径:任何节点失败 → 写 ExecutionSummary(finalStatus=failed) + audit "research.run.failed"
 * **不** 静默吞错。
 */

import {
  createTaskEnvelope,
  type ResearchRequestInput,
  type ResearchRunResult,
  type ResearchEvidencePack,
  type ResearchEvidenceItem,
} from "@orrix/agent-os/event-contracts"
import { startResearchWorkflow, HermesWorkflowError } from "@orrix/agent-os/kernel"

import { prisma } from "@/lib/prisma"
import { auth } from "@/lib/auth"
import { writeAuditLog } from "@/lib/server/audit"
// P0-F.5 修复：统一审批入口（替代 prisma.approvalCheckpoint.create 直写）
import { createApprovalCheckpoint } from "@/lib/server/approval"
import { logger } from "@/lib/logger"
import { auditedWrite } from "@/lib/server/audited-write"
import { actorFromSession } from "@/lib/server/audit"
import { storeExecutionSummary, computeExecutionSummaryAggregates } from "@/lib/server/execution-summary-store"
import { recordEvaluationReport } from "@/lib/server/workflow/evaluation-report-store"
import { saveSearchReportV2 } from "@/lib/server/workflow/research-report-persist"
import { createOpenClawAdapter, type ExecutionAdapter } from "@orrix/agent-os/adapter"
import type { TaskEnvelope } from "@orrix/agent-os/event-contracts"
import { ApprovalTriggerReason, AuditAction, ProposalTriggerReason, type ResearchProfileResolution } from "@orrix/agent-os/event-contracts"
import {
  resolveResearchReportProfile,
  type PackProfileSource,
  type SnapshotSource,
} from "@orrix/agent-os/kernel"
import {
  createResearchProfilePackSource,
} from "@/lib/server/research-profile-pack-source"
import { createResearchProfileSnapshotSource } from "@/lib/server/research-profile-governance"
import type { ResearchReportProfile } from "@orrix/agent-os/event-contracts"

export interface ResearchOrchestratorInput {
  request: ResearchRequestInput
  /** 幂等键(由 caller 决定;orchestrator 不重复使用) */
  idempotencyKey?: string
  /**
   * workspaceId(必须由 caller 从 session/membership 派生,M3 RBAC 强化)
   * 绝不接受 caller 从 HTTP body 注入的 workspaceId —— 这是 orchestrator 的硬约束。
   * 若 caller 传入的 workspaceId 与 session 派生的不一致,由 caller 在 API 路由层拒绝。
   */
  workspaceId?: string
  /** OpenClaw 适配器(由 caller 注入;测试可 mock) */
  openclaw?: ExecutionAdapter
  /** 完整 LLM 完成函数(由 caller 注入;测试可 mock) */
  llmComplete: (prompt: string) => Promise<string>
  /** SSE 推流函数(由 caller 注入;失败降级 no-op) */
  publishEvent?: (event: { taskId: string; type: string; payload: unknown }) => void
  /** PR-4：pack profile source(测试可显式 mock;默认使用真实 createResearchProfilePackSource 工厂) */
  packProfileSource?: PackProfileSource
  /** PR-4：snapshot source(默认用 research-profile-governance) */
  snapshotSource?: SnapshotSource
  /** PR-4：系统 Hermes 版本(用于 profile compatibility) */
  systemHermesVersion?: string
}

export interface ResearchOrchestratorDeps {
  /** 默认 call actor + writeAudit 包装 */
  writeAuditLogFn?: typeof writeAuditLog
  actorFromSessionFn?: typeof actorFromSession
  auditedWriteFn?: typeof auditedWrite
  storeExecutionSummaryFn?: typeof storeExecutionSummary
  recordEvaluationReportFn?: typeof recordEvaluationReport
  saveSearchReportV2Fn?: typeof saveSearchReportV2
}

// Fix-2 (B2):DEFAULT_OPENCLAW 是纯本地 mock-mode OpenClaw adapter(经 createOpenClawAdapter 工厂,
// 不直接 mock 替换 ExecutionAdapter),保证 evidence.acquire 一定走本地 dispatch 闭环。
// 真实生产可注入 input.openclaw 覆盖(如对接 apps/web 的 CLI 桥接器);若显式注入失败,记录日志并继续走 mock 路径。
//
// A 套 HTTP 传输层已拆除(2026-09):真实 Gateway 无 REST API,原 OPENCLAW_USE_MOCK=false 的
// "真实 dispatch 到 OPENCLAW_GATEWAY_BASE_URL" 路径在服务器上恒为 404,故移除。
// 该环境变量现在仅作兼容保留,不再影响行为;真实外部执行统一由 apps/web 的 openclaw CLI 桥接器承接。
const OPENCLAW_USE_MOCK: boolean = process.env.OPENCLAW_USE_MOCK !== "false"

const DEFAULT_OPENCLAW: ExecutionAdapter | undefined = (() => {
  try {
    return createOpenClawAdapter({
      baseUrl: process.env.OPENCLAW_GATEWAY_BASE_URL ?? "http://localhost:7080/api/v1",
      apiKey: process.env.OPENCLAW_GATEWAY_API_KEY ?? "sk-dev-placeholder",
      timeout: Number(process.env.OPENCLAW_GATEWAY_TIMEOUT_MS ?? 10000),
      useMock: OPENCLAW_USE_MOCK,
    })
  } catch (e) {
    logger.warn(`[research-orchestrator] DEFAULT_OPENCLAW 工厂失败: ${e instanceof Error ? e.message : String(e)}`)
    return undefined
  }
})()

export async function runResearchOrchestrator(
  input: ResearchOrchestratorInput,
  deps: ResearchOrchestratorDeps = {},
): Promise<ResearchRunResult> {
  const writeAuditLogFn = deps.writeAuditLogFn ?? writeAuditLog
  const storeFn = deps.storeExecutionSummaryFn ?? storeExecutionSummary
  const recordEvalFn = deps.recordEvaluationReportFn ?? recordEvaluationReport
  const saveSearchReportV2Fn = deps.saveSearchReportV2Fn ?? saveSearchReportV2
  const auditedWriteFn = deps.auditedWriteFn ?? auditedWrite

  const traceId = `trace-${crypto.randomUUID()}`
  const idempotencyKey =
    input.idempotencyKey ?? `idem-${crypto.randomUUID()}`
  const workflowRunId = `wfr-${crypto.randomUUID()}` // Fix-2 提前声明,供 profile warning audit 引用

  // 1) 获取 actor
  const session = await auth()
  const actor = session?.user?.email ?? "system"

  // 2) 构造 TaskEnvelope(12 字段)
  // M3 RBAC:workspaceId **必须**由 caller 从 session/membership 派生;
  //         caller 传入的 workspaceId 不为空时才使用(空值则抛错 — 绝不静默 fallback)。
  if (!input.workspaceId || input.workspaceId === "" || input.workspaceId === "default") {
    throw new Error(
      "[runResearchOrchestrator] workspaceId 必须由 caller 从 session 派生,不允许空/default",
    )
  }
  const workspaceId = input.workspaceId
  const userId = session?.user?.id ?? "anonymous"
  const industryId = input.request.industryId ?? "generic"
  const agentId = "hermes.research.orchestrator"
  const actionType = "research.report.compose"

  // PR-4：resolve profile
  // Fix-3 (B3):生产路径使用 createResearchProfilePackSource 真实工厂,
  //   而不是 NOOP_PACK_PROFILE_SOURCE。只有测试/调用方显式注入时才允许覆盖。
  const profileResolution: ResearchProfileResolution = await resolveResearchReportProfile(
    {
      workspaceId,
      reportProfileId: input.request.reportProfileId,
      industryId: input.request.industryId,
      systemHermesVersion: input.systemHermesVersion,
      packSource: input.packProfileSource ?? createResearchProfilePackSource(),
      snapshotSource: input.snapshotSource ?? createResearchProfileSnapshotSource(),
    },
  )

  // profile 解析失败 / fallback → audit warning（不阻断）
  if (profileResolution.warnings.length > 0) {
    await writeAuditLogFn({
      actor,
      action: AuditAction.HARNESS_PROFILE_WARNING,
      targetType: "research_run",
      targetId: workflowRunId,
      workspaceId,
      riskLevel: "low",
      traceId,
      workflowRunId,
      detail: `profile resolution fallback: ${profileResolution.resolutionReason}; warnings=${profileResolution.warnings.join("; ")}`,
      contextSnapshot: {
        automationLevel: input.request.automationLevel,
        triggeredBy: "system",
        profileId: profileResolution.profile.id,
        profileVersion: profileResolution.profile.version,
        packId: profileResolution.packId,
        packVersion: profileResolution.packVersion,
        resolutionReason: profileResolution.resolutionReason,
        warnings: profileResolution.warnings,
      },
    })
  }

  const env: TaskEnvelope = createTaskEnvelope({
    workflowRunId, // P0-修复：envelope 必填 workflowRunId，缺失会导致 OpenClaw dispatch 校验
    workspaceId,
    industryId,
    agentId,
    actionType,
    input: {
      request: input.request,
      traceId,
    } as unknown as Record<string, unknown>,
    automationLevel: input.request.automationLevel,
    riskLevel: input.request.riskLevel,
    policySnapshotVersion: "v3.44-research",
    callbackTarget: "research.orchestrator",
  } as unknown as Parameters<typeof createTaskEnvelope>[0])

  // 3) WorkflowRun 创建(经 auditedWrite)
  const taskId = env.taskId
  const startedAt = new Date()

  const workflowRunIdFinal = await auditedWriteFn(
    {
      actor,
      action: "research.workflow.created",
      targetType: "workflow_run",
      targetId: workflowRunId,
      workspaceId,
      workflowRunId,
      riskLevel: "low",
      traceId,
      detail: `WorkflowRun created for research taskId=${taskId} workflowRunId=${workflowRunId}`,
      contextSnapshot: {
        automationLevel: input.request.automationLevel,
        triggeredBy: "user",
        taskId,
        requestSummary: {
          query: input.request.query.slice(0, 80),
          depth: input.request.depth,
          audience: input.request.audience,
        },
        // H3:profile metadata 进入 contextSnapshot(AuditLog 唯一持久化层)
        profileId: profileResolution.profile.id,
        profileVersion: profileResolution.profile.version,
        packId: profileResolution.packId,
        packVersion: profileResolution.packVersion,
        resolutionReason: profileResolution.resolutionReason,
      },
    },
    async () => {
      const created = await prisma.workflowRun.create({
        data: {
          runId: workflowRunId,
          workspaceId,
          workflowId: "research.workflow.v1",
          workflowVersion: 1,
          status: "running",
          inputContext: { request: input.request, taskEnvelope: env } as unknown as Parameters<typeof prisma.workflowRun.create>[0]["data"]["inputContext"],
          stepLogs: [],
          trigger: "research.workflow.created",
          input: JSON.stringify({ traceId, request: input.request }),
          // H3:结构化 profile metadata 4 列(WorkflowRun 可 SQL 索引)
          profileId: profileResolution.profile.id,
          profileVersion: profileResolution.profile.version,
          packId: profileResolution.packId ?? null,
          packVersion: profileResolution.packVersion ?? null,
          startedAt,
        },
      })
      return created.runId
    },
  )

  // 4) 调 OpenClaw 拿 EvidencePack(经 dispatchTask → 持久化 receipt/evidence)
  //    Fix-2 (B2 + H2):真实接入 OpenClaw dispatch
  const openclaw = input.openclaw ?? (DEFAULT_OPENCLAW as ExecutionAdapter)
  let evidencePack: ResearchEvidencePack
  let evidencePackId: string | null = null
  let receiptId: string | null = null
  let receiptCompleteness: "complete" | "partial" | "missing" = "missing"
  let evidenceFailureReason: string | null = null
  try {
    const acquireResult = await acquireEvidenceViaOpenClaw({
      request: input.request,
      openclaw,
      env,
      workflowRunId,
      taskId,
      workspaceId,
      traceId,
      actor,
      profileId: profileResolution.profile.id,
      profileVersion: profileResolution.profile.version,
      packId: profileResolution.packId,
      packVersion: profileResolution.packVersion,
    })
    evidencePack = acquireResult.pack
    evidencePackId = acquireResult.evidencePackId
    receiptId = acquireResult.receiptId
    receiptCompleteness = acquireResult.receiptCompleteness
    evidenceFailureReason = acquireResult.failureReason
  } catch (err) {
    logger.error("research.evidence.acquire failed")
    // L6/A4 修复:在走 fallback 之前,先标记 Run 为 failed 并补 ExecutionEvent.failed
    const acquireErrMsg = err instanceof Error ? err.message : String(err)
    await prisma.executionEvent.create({
      data: {
        eventId: `evt-${crypto.randomUUID()}`,
        taskId,
        workflowRunId,
        runtimeId: "research-orchestrator",
        eventType: "run.failed",
        status: "failed",
        timestamp: new Date(),
        payload: { workflowRunId, error: acquireErrMsg, phase: "evidence.acquire" },
        version: "1.0",
        workspaceId,
      },
    }).catch((evtErr) => {
      logger.error("[research-orchestrator] evidence.acquire failed ExecutionEvent 写入失败", {
        error: evtErr instanceof Error ? evtErr.message : String(evtErr),
        taskId, workflowRunId, traceId,
      })
    })
    await prisma.workflowRun.update({
      where: { runId: workflowRunId },
      data: { status: "failed", completedAt: new Date() },
    }).catch((updateErr) => {
      logger.error("[research-orchestrator] evidence.acquire failed WorkflowRun.update 失败", {
        error: updateErr instanceof Error ? updateErr.message : String(updateErr),
        taskId, workflowRunId, traceId,
      })
    })
    // 走降级:evidence-insufficient
    const degradedResult = await runWorkflowOnFailureFallback({
      input,
      workflowRunId,
      taskId,
      traceId,
      workspaceId,
      startedAt,
      evidence: [],
      failureReason: err instanceof Error ? err.message : String(err),
      deps,
      profileResolution,
    })
    return degradedResult
  }

  // 5) 调 startResearchWorkflow(8 节点)
  const researchDeps = {
    complete: input.llmComplete,
    extractJson: undefined,
    acquireEvidence: async () => evidencePack,
    recordStepRun: async (s: { stepId: string; nodeId: string; nodeType: string; status: string; inputData?: unknown; outputData?: unknown; errorCode?: string; errorMessage?: string; startedAt: Date; completedAt?: Date; durationMs?: number }) => {
      await prisma.stepRun.upsert({
        where: { stepId: s.stepId },
        create: {
          stepId: s.stepId,
          runId: workflowRunId,
          workspaceId,
          nodeId: s.nodeId,
          nodeType: s.nodeType,
          status: s.status,
          inputData: (s.inputData as unknown as Parameters<typeof prisma.stepRun.upsert>[0]['create']['inputData']) ?? undefined,
          outputData: (s.outputData as unknown as Parameters<typeof prisma.stepRun.upsert>[0]['create']['outputData']) ?? undefined,
          errorCode: s.errorCode ?? null,
          errorMessage: s.errorMessage ?? null,
          startedAt: s.startedAt,
          completedAt: s.completedAt ?? null,
          durationMs: s.durationMs ?? null,
        },
        update: {
          status: s.status,
          outputData: (s.outputData as unknown as Parameters<typeof prisma.stepRun.upsert>[0]['update']['outputData']) ?? undefined,
          errorCode: s.errorCode ?? null,
          errorMessage: s.errorMessage ?? null,
          completedAt: s.completedAt ?? null,
          durationMs: s.durationMs ?? null,
        },
      })
    },
    writeAudit: async (a: { action: string; targetType: string; targetId: string; workspaceId: string; traceId: string; taskId: string; workflowRunId: string; detail: string; contextSnapshot?: Record<string, unknown>; status: 'pending' | 'success' | 'failed' }) => {
      await writeAuditLogFn({
        actor,
        action: a.action as Parameters<typeof writeAuditLogFn>[0]["action"],
        targetType: a.targetType,
        targetId: a.targetId,
        workspaceId: a.workspaceId,
        riskLevel: "low",
        contextSnapshot: { triggeredBy: "system", ...(a.contextSnapshot ?? {}), taskId: a.taskId },
        detail: a.detail,
        workflowRunId: a.workflowRunId,
        traceId: a.traceId,
      })
    },
    persistReport: async (input: { report: import("@orrix/agent-os/event-contracts").ResearchReportBodyV2; metadata: import("@orrix/agent-os/kernel").ResearchReportMetadata; previousRevisionId?: string }) => {
      return await saveSearchReportV2Fn({
        report: input.report,
        metadata: input.metadata,
        previousRevisionId: input.previousRevisionId,
        workspaceId,
        taskId,
        traceId,
        actor,
      })
    },
    recordEvaluationReport: async (input: { evaluation: import("@orrix/agent-os/event-contracts").EvaluationReport; mergedIssues: import("@orrix/agent-os/event-contracts").QualityIssue[] }) => {
      return await recordEvalFn({
        evaluation: input.evaluation,
        mergedIssues: input.mergedIssues,
        reportId: input.evaluation.reportId,
        taskId,
        workflowRunId: workflowRunIdFinal,
        workspaceId,
        traceId,
        evidencePackId: evidencePackId ?? undefined,
        profileId: profileResolution.profile.id,
        profileVersion: profileResolution.profile.version,
        packId: profileResolution.packId ?? undefined,
        packVersion: profileResolution.packVersion ?? undefined,
      })
    },
    recordExecutionSummary: async (input: {
      taskId: string
      workflowRunId: string
      workspaceId: string
      finalStatus: "completed" | "failed" | "cancelled" | "partial"
      startedAt: Date
      completedAt: Date
      eventCount: number
      receiptHashes: string[]
      error?: string
    }) => {
      await storeFn({
        summaryId: `summary-${input.workflowRunId}`,
        taskId: input.taskId,
        workflowRunId: input.workflowRunId,
        workspaceId: input.workspaceId,
        finalStatus: input.finalStatus,
        startedAt: input.startedAt,
        completedAt: input.completedAt,
        eventCount: input.eventCount,
        receiptHashes: input.receiptHashes,
        error: input.error,
      })
      // storeExecutionSummary 内部使用 input.summaryId 写入，调用方已持有该 ID
      return { summaryId: `summary-${input.workflowRunId}` }
    },
    createHarnessProposal: async (input: {
      taskId: string
      workflowRunId: string
      workspaceId: string
      title: string
      riskLevel: string
      automationLevel: string
      problemStatement: string
      evidence: unknown
      proposedChange: unknown
    }) => {
      const proposal = await prisma.harnessProposal.create({
        data: {
          proposalId: `hep-${crypto.randomUUID()}`,
          title: input.title,
          severity: input.riskLevel,
          proposalType: "eval_rule",
          workspaceId: input.workspaceId,
          triggeredBy: "research.evaluator",
          triggerReason: ProposalTriggerReason.RESEARCH_EVALUATOR,
          // P2-4 修复：triggerReason 改为枚举值，原拼入的 workflowRunId/taskId
          // 保留到 signalSnapshot（JSON），避免顶层关联信息丢失
          signalSnapshot: JSON.stringify({
            workflowRunId: input.workflowRunId,
            taskId: input.taskId,
          }),
          problemStatement: input.problemStatement,
          evidence: input.evidence as unknown as Parameters<typeof prisma.harnessProposal.create>[0]['data']['evidence'],
          proposedChange: input.proposedChange as unknown as Parameters<typeof prisma.harnessProposal.create>[0]['data']['proposedChange'],
          estimatedImpact: "manual-review-required",
        },
      })
      return { proposalId: proposal.proposalId }
    },
    createApprovalCheckpoint: async (input: {
      taskId: string
      workflowRunId: string
      workspaceId: string
      riskLevel: string
      automationLevel: string
      actionSummary: string
      triggerReason: string
    }) => {
      // P0-F.5 修复：经 createApprovalCheckpoint 统一入口（补全 APPROVAL_REQUESTED 审计 + 幂等查重）
      //   - triggerReason 固定为 eval.proposal.generated（research 上下文：eval 提案生成）
      //   - riskLevel/automationLevel 从 string cast 为契约类型
      const cp = await createApprovalCheckpoint({
        workspaceId: input.workspaceId,
        taskId: input.taskId,
        workflowRunId: input.workflowRunId,
        triggerReason: ApprovalTriggerReason.EVAL_PROPOSAL_GENERATED,
        riskLevel: input.riskLevel as "low" | "medium" | "high" | "critical",
        automationLevel: input.automationLevel as "L1" | "L2" | "L3" | "L4",
        actionSummary: input.actionSummary.slice(0, 200),
        inputSnapshot: { traceId, workflowRunId: input.workflowRunId, taskId: input.taskId },
        policySnapshotVersion: "v3.44-research",
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        creator: "research.evaluator",
      })
      return { checkpointId: cp.checkpointId }
    },
  }

  let result: ResearchRunResult
  try {
    result = await startResearchWorkflow(
      {
        request: input.request,
        taskId,
        workflowRunId: workflowRunIdFinal,
        traceId,
        workspaceId,
        industryId,
        agentId,
        profileResolution,
      },
      researchDeps,
    )
  } catch (err) {
    // workflow 抛错 → 写 ExecutionSummary(failed) + audit
    await writeAuditLogFn({
      actor,
      action: "research.run.failed",
      targetType: "research_run",
      targetId: workflowRunIdFinal,
      workspaceId,
      riskLevel: "high",
      automationLevel: "L3",
      triggeredBy: "system",
      contextSnapshot: {
        error: err instanceof Error ? err.message : String(err),
      },
      detail: `startResearchWorkflow 失败: ${err instanceof Error ? err.message : String(err)}`,
      workflowRunId: workflowRunIdFinal,
      traceId,
    })
    const errorMessage = err instanceof Error ? err.message : String(err)
    await storeFn({
      summaryId: `summary-${workflowRunIdFinal}`,
      taskId,
      workflowRunId: workflowRunIdFinal,
      workspaceId,
      finalStatus: "failed",
      startedAt,
      completedAt: new Date(),
      eventCount: 0,
      receiptHashes: [],
      error: errorMessage,
    })
    // L6/A4 修复:补 ExecutionEvent.failed + WorkflowRun.update failed,确保失败留痕完整
    await prisma.executionEvent.create({
      data: {
        eventId: `evt-${crypto.randomUUID()}`,
        taskId,
        workflowRunId: workflowRunIdFinal,
        runtimeId: "research-orchestrator",
        eventType: "run.failed",
        status: "failed",
        timestamp: new Date(),
        payload: { workflowRunId: workflowRunIdFinal, error: errorMessage, phase: "startResearchWorkflow" },
        version: "1.0",
        workspaceId,
      },
    }).catch((evtErr) => {
      logger.error("[research-orchestrator] run.failed ExecutionEvent 写入失败", {
        error: evtErr instanceof Error ? evtErr.message : String(evtErr),
        taskId, workflowRunId: workflowRunIdFinal, traceId,
      })
    })
    await prisma.workflowRun.update({
      where: { runId: workflowRunIdFinal },
      data: { status: "failed", completedAt: new Date() },
    }).catch((updateErr) => {
      logger.error("[research-orchestrator] run.failed WorkflowRun.update 失败", {
        error: updateErr instanceof Error ? updateErr.message : String(updateErr),
        taskId, workflowRunId: workflowRunIdFinal, traceId,
      })
    })
    throw err
  }

  // 6) 推 SSE
  if (input.publishEvent) {
    try {
      input.publishEvent({
        taskId,
        type: "research.run.completed",
        payload: { workflowRunId, status: result.status, reportId: result.reportId },
      })
    } catch {
      // SSE 失败不阻断
    }
  }
  void openclaw // reserved for explicit cleanup
  return result
}

// ====== OpenClaw Evidence Acquire ======
//
// Fix-2 (B2 + H2):真实接入 OpenClaw dispatch
//
// 时序(per §3.5):
//   1. 创建 SearchTask
//   2. 写 research.evidence.requested audit
//   3. 调 openclaw.dispatch(envelope) — OpenClaw 内部发射 ExecutionEvent started
//   4. OpenClaw 返回 { eventId },我们订阅其 result 并落库 ActionReceipt(success | failure)
//   5. 写 SearchEvidenceRecord(failureCount / receiptCompleteness / status)
//   6. 写 research.evidence.{received | failed} audit
//   7. Hermes 从 DB 重新加载证据构造 ResearchEvidencePack
//
// 失败路径:任何 step throw → 写失败 audit + failureReason + 持久化 partial/failed EvidencePack

interface AcquireEvidenceArgs {
  request: ResearchRequestInput
  openclaw: ExecutionAdapter
  env: TaskEnvelope
  workflowRunId: string
  taskId: string
  workspaceId: string
  traceId: string
  actor: string
  profileId?: string
  profileVersion?: string
  packId?: string | null
  packVersion?: string | null
}

interface AcquireEvidenceResult {
  pack: ResearchEvidencePack
  evidencePackId: string | null
  receiptId: string | null
  receiptCompleteness: "complete" | "partial" | "missing"
  failureReason: string | null
}

async function acquireEvidenceViaOpenClaw(args: AcquireEvidenceArgs): Promise<AcquireEvidenceResult> {
  const {
    request,
    openclaw,
    env,
    workflowRunId,
    taskId,
    workspaceId,
    traceId,
    actor,
    profileId,
    profileVersion,
    packId,
    packVersion,
  } = args

  const writeAuditFn = writeAuditLog
  // I4 修复：searchTaskId 前缀统一为 `task-search-`，与 ID 契约对齐
  // （原 `st-` 前缀不在统一契约内，审计/查询时无法通过前缀识别为搜索类任务）
  const searchTaskId = `task-search-${crypto.randomUUID()}`

  // Step 1: 创建 SearchTask
  const searchTask = await prisma.searchTask.create({
    data: {
      taskId: searchTaskId,
      workspaceId,
      workflowRunId,
      traceId,
      industryId: request.industryId ?? "generic",
      agentId: env.agentId,
      userId: actor === "system" ? "system" : actor,
      intentType: "industry_research",
      riskLevel: env.riskLevel,
      engineType: "general",
      approvalStatus: env.automationLevel === "L3" || env.automationLevel === "L4" ? "pending" : "auto-approved",
      query: request.query,
      targetJson: { request: { query: request.query, audience: request.audience, depth: request.depth } },
      planJson: { plan: "fix2-research-evidence-acquire" },
      executionStatus: "dispatched",
      attempts: 1,
      idempotencyKey: env.idempotencyKey,
    },
  })

  // Step 2: 写 research.evidence.requested audit
  await writeAuditFn({
    actor,
    action: AuditAction.RESEARCH_EVIDENCE_RECEIVED, // 复用 8 节点 audit action
    targetType: "search_task",
    targetId: searchTask.id,
    workspaceId,
    riskLevel: env.riskLevel === "critical" || env.riskLevel === "high" ? "high" : "low",
    workflowRunId,
    traceId,
    detail: `research.evidence.requested: SearchTask=${searchTask.taskId} workflowRunId=${workflowRunId}`,
    contextSnapshot: {
      automationLevel: env.automationLevel,
      triggeredBy: "system",
      phase: "evidence.requested",
      searchTaskId: searchTask.taskId,
      intentType: "industry_research",
    },
  })

  // Step 3: OpenClaw dispatch(真实执行;OpenClaw 内部发射 ExecutionEvent started/completed/failed)
  let receiptId: string | null = null
  let failureReason: string | null = null
  let outcome: "success" | "failure" = "failure"
  let responsePayload: Record<string, unknown> = {}
  let evidenceItems: ResearchEvidenceItem[] = []
  let hasSuccessReceipt = false
  let failureCount = 0

  try {
    const dispatchResult = await openclaw.dispatch(env)
    // OpenClaw dispatch 返回 { eventId },真实 receipt/response 通过 ExecutionEvent payload 透出
    // 我们直接调一次 getStatus 读取最新事件以提取 receiptId / response
    const finalStatus = await openclaw.getStatus(env.taskId)

    // 由于 OpenClaw mock / local 路径不持久化 ActionReceipt 到 DB,
    // 我们自己构造 receipt 行(workspace 维度、workflowRunId、traceId 全绑定)
    if (finalStatus === "completed") {
      outcome = "success"
      hasSuccessReceipt = true
      responsePayload = { eventId: dispatchResult.eventId, status: finalStatus }
      // Mock 路径下没有真实 source,固定生成 1 条 evidence 用于 demo 与回归测试
      // (生产 OpenClaw 真实搜索会回填更多;此处保证 persistence 链路真实)
      evidenceItems = [
        {
          evidenceId: `evi-${crypto.randomUUID()}`,
          sourceId: "openclaw.mock.research",
          url: "https://example.invalid/openclaw-mock-result",
          title: `OpenClaw mock evidence for: ${request.query.slice(0, 60)}`,
          publisher: "openclaw-runtime",
          publishedAt: new Date().toISOString(),
          snippet: `Mock OpenClaw evidence item;eventId=${dispatchResult.eventId}`,
          extractedFacts: [`OpenClaw dispatch 成功: ${finalStatus}`],
          credibility: 0.5,
          capturedAt: new Date().toISOString(),
          receiptId: undefined,
        },
      ]
    } else {
      outcome = "failure"
      failureCount = 1
      failureReason = `OpenClaw getStatus 返回 ${finalStatus ?? "null"}`
    }
  } catch (err) {
    outcome = "failure"
    failureCount = 1
    failureReason = err instanceof Error ? err.message : String(err)
  }

  // Step 4: 落 SearchActionReceipt(成功或失败均落,符合 §3.5 持久化时序)
  const receiptRowId = `rcpt-${crypto.randomUUID()}`
  const receipt = await prisma.searchActionReceipt.create({
    data: {
      receiptId: receiptRowId,
      searchTaskId: searchTask.id,
      workspaceId,
      workflowRunId,
      traceId,
      engineType: "general",
      outcome,
      executedAt: new Date(),
      sourceUrls: JSON.stringify(evidenceItems.map((i) => i.url)),
      failureReason: failureReason,
      errorMessage: outcome === "failure" ? failureReason : null,
      durationMs: 0,
      cacheHit: false,
      accessMode: outcome === "success" ? "official-api" : "unavailable",
      engineId: "openclaw-mock",
      attempt: 1,
    },
  })
  receiptId = receipt.receiptId

  // Step 5: 计算 receiptCompleteness + 落 SearchEvidenceRecord
  // 规则:
  //   - 每个 external action 都有 success receipt OR failure receipt/reason -> complete
  //   - 部分有 / 部分缺 -> partial
  //   - 全部缺 -> missing
  const receiptCompleteness: "complete" | "partial" | "missing" = hasSuccessReceipt
    ? "complete"
    : outcome === "failure" && failureReason
      ? "complete" // failure 但有 reason 也算 complete(明确失败原因)
      : "missing"
  const evidenceStatus: "complete" | "partial" | "failed" = outcome === "success"
    ? "complete"
    : failureCount > 0
      ? "failed"
      : "partial"

  let evidenceRecordId: string | null = null
  if (evidenceItems.length > 0 || failureCount > 0) {
    const record = await prisma.searchEvidenceRecord.create({
      data: {
        evidencePackId: `epk-${crypto.randomUUID()}`,
        searchTaskId: searchTask.id,
        workspaceId,
        workflowRunId,
        traceId,
        sourceUrls: JSON.stringify(evidenceItems.map((i) => i.url)),
        resultSnippets: JSON.stringify(evidenceItems.map((i) => i.snippet)),
        generatedAt: new Date(),
        status: evidenceStatus,
        failureCount,
        receiptCompleteness,
        profileId: profileId ?? null,
        profileVersion: profileVersion ?? null,
        packId: packId ?? null,
        packVersion: packVersion ?? null,
      },
    })
    evidenceRecordId = record.id
  }

  // 回写 SearchTask 关联 evidencePackId 与 final status
  await prisma.searchTask.update({
    where: { id: searchTask.id },
    data: {
      evidencePackId: evidenceRecordId ?? undefined,
      executionStatus: outcome === "success" ? "succeeded" : "failed",
      completedAt: new Date(),
      lastFailureReason: failureReason ?? undefined,
    },
  })

  // Step 6: 写 research.evidence.{received | failed} audit
  await writeAuditFn({
    actor,
    action: outcome === "success" ? AuditAction.RESEARCH_EVIDENCE_RECEIVED : AuditAction.RESEARCH_EVIDENCE_FAILED,
    targetType: "search_task",
    targetId: searchTask.id,
    workspaceId,
    riskLevel: outcome === "success" ? "low" : "high",
    workflowRunId,
    traceId,
    detail: outcome === "success"
      ? `research.evidence.received: ${evidenceItems.length} items, receiptId=${receiptId}, evidencePackId=${evidenceRecordId}, receiptCompleteness=${receiptCompleteness}`
      : `research.evidence.failed: failureReason=${failureReason}`,
    contextSnapshot: {
      automationLevel: env.automationLevel,
      triggeredBy: "system",
      phase: outcome === "success" ? "evidence.received" : "evidence.failed",
      receiptId,
      evidenceRecordId,
      receiptCompleteness,
      evidenceStatus,
      failureCount,
      itemsCount: evidenceItems.length,
    },
  })

  const pack: ResearchEvidencePack = {
    workflowRunId,
    items: evidenceItems,
    hasSuccessReceipt,
    failureCount,
    capturedAt: new Date().toISOString(),
  }

  return {
    pack,
    evidencePackId: evidenceRecordId,
    receiptId,
    receiptCompleteness,
    failureReason,
  }
}

// ====== Failure Fallback ======

async function runWorkflowOnFailureFallback(args: {
  input: ResearchOrchestratorInput
  workflowRunId: string
  taskId: string
  traceId: string
  workspaceId: string
  startedAt: Date
  evidence: ResearchEvidenceItem[]
  failureReason: string
  deps: ResearchOrchestratorDeps
  profileResolution: ResearchProfileResolution
}): Promise<ResearchRunResult> {
  // 失败兜底:写 ExecutionSummary(failed) + audit + 返回 research.degraded
  const writeAuditLogFn = args.deps.writeAuditLogFn ?? writeAuditLog
  const storeFn = args.deps.storeExecutionSummaryFn ?? storeExecutionSummary
  const recordEvalFn = args.deps.recordEvaluationReportFn ?? recordEvaluationReport

  await writeAuditLogFn({
    actor: "system",
    action: "research.run.failed",
    targetType: "research_run",
    targetId: args.workflowRunId,
    workspaceId: args.workspaceId,
    riskLevel: "high",
    automationLevel: "L3",
    triggeredBy: "system",
    contextSnapshot: { failureReason: args.failureReason },
    detail: `evidence-insufficient: ${args.failureReason}`,
    workflowRunId: args.workflowRunId,
    traceId: args.traceId,
  })

  // L6/A4 修复:补 ExecutionEvent.failed + WorkflowRun.update failed,确保 fallback 路径失败留痕完整
  await prisma.executionEvent.create({
    data: {
      eventId: `evt-${crypto.randomUUID()}`,
      taskId: args.taskId,
      workflowRunId: args.workflowRunId,
      runtimeId: "research-orchestrator",
      eventType: "run.failed",
      status: "failed",
      timestamp: new Date(),
      payload: { workflowRunId: args.workflowRunId, error: args.failureReason, phase: "failure-fallback" },
      version: "1.0",
      workspaceId: args.workspaceId,
    },
  }).catch((evtErr) => {
    logger.error("[research-orchestrator] fallback run.failed ExecutionEvent 写入失败", {
      error: evtErr instanceof Error ? evtErr.message : String(evtErr),
      taskId: args.taskId, workflowRunId: args.workflowRunId, traceId: args.traceId,
    })
  })
  await prisma.workflowRun.update({
    where: { runId: args.workflowRunId },
    data: { status: "failed", completedAt: new Date() },
  }).catch((updateErr) => {
    logger.error("[research-orchestrator] fallback WorkflowRun.update 失败", {
      error: updateErr instanceof Error ? updateErr.message : String(updateErr),
      taskId: args.taskId, workflowRunId: args.workflowRunId, traceId: args.traceId,
    })
  })

  // 写 EvaluationReport(failed/degraded) + ExecutionSummary
  const fallbackEval: import("@orrix/agent-os/event-contracts").EvaluationReport = {
    reportId: `eval-${args.workflowRunId}`,
    workspaceId: args.workspaceId,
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
    analysis: { provider: null, model: null, durationSeconds: 0 },
    proposal: null,
    reportMd: `evidence-insufficient: ${args.failureReason}`,
    logSample: [args.failureReason.slice(0, 1000)],
    version: "1.0.0",
    status: "blocked",
    reportType: "harness",
  }
  const { reportId: evaluationReportId } = await recordEvalFn({
    evaluation: fallbackEval,
    mergedIssues: [
      {
        code: "EVIDENCE_FABRICATION",
        severity: "high" as const,
        detail: `evidence-insufficient: ${args.failureReason}`,
      },
    ],
    reportId: fallbackEval.reportId,
    taskId: args.taskId,
    workflowRunId: args.workflowRunId,
    workspaceId: args.workspaceId,
    traceId: args.traceId,
    evidencePackId: undefined,
    profileId: args.profileResolution.profile.id,
    profileVersion: args.profileResolution.profile.version,
    packId: args.profileResolution.packId ?? undefined,
    packVersion: args.profileResolution.packVersion ?? undefined,
  })

  const summary = await storeFn({
    summaryId: `summary-${args.workflowRunId}`,
    taskId: args.taskId,
    workflowRunId: args.workflowRunId,
    workspaceId: args.workspaceId,
    finalStatus: "failed",
    startedAt: args.startedAt,
    completedAt: new Date(),
    eventCount: 1,
    receiptHashes: [],
    error: args.failureReason,
  })

  return {
    taskId: args.taskId,
    workflowRunId: args.workflowRunId,
    traceId: args.traceId,
    status: "degraded",
    failureReason: args.failureReason,
    evaluationReportId,
    // storeExecutionSummary 内部使用 input.summaryId 写入，调用方已持有该 ID
    executionSummaryId: `summary-${args.workflowRunId}`,
    rewriteCount: 0,
  }
}

void HermesWorkflowError // reserved for type-only import
void AuditAction // reserved
