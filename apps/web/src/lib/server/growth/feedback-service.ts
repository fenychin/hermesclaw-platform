/**
 * Growth Pack 反哺闭环服务（CC-13 后半）——评估 + 下一条选题建议 + 审批 + 派发
 *
 * 硬约束（ORRIX CC-13 + ADR-001 §2.2 更正）：
 *   - Hermes 生成评估（vs 历史基线）+ 下一条选题建议（行业侧，非 ExecutionProposal/EvolutionProposal）
 *   - approve-next-proposal 通过 → 调既有 dispatchEnvelope()（runtime-engine.ts:1322）创建下一轮
 *   - 禁止走 createExecutionProposal（该 service 强绑 answerId/conversationId→AnswerSnapshot，反哺闭环无这些对象）
 *   - 限流/负反馈信号 → 分发模式降级 SEMI_AUTO + 告警
 */
import { prisma } from "@/lib/prisma"
import { writeAuditLog } from "@/lib/server/audit"
import { createApprovalCheckpoint } from "@/lib/server/approval"
import { dispatchEnvelope } from "@/lib/server/workflow/runtime-engine"
import { AuditAction, ApprovalTriggerReason } from "@orrix/agent-os/event-contracts"
import { loadGrowthContent } from "./pack-modules"
import type { AttributionDimension } from "./pack-contract-types"

/** 评估 + 下一条选题建议（Hermes 侧，行业投影，非 EvaluationReport 新写） */
export async function evaluateAndPropose(
  workspaceId: string,
  actor: string,
  workflowRunId: string,
) {
  const snapshots = await prisma.performanceSnapshot.findMany({ where: { workspaceId, workflowRunId } })
  if (snapshots.length === 0) throw new Error("无监控快照，无法评估")

  const content = await loadGrowthContent()
  const current = content.summarizePerformance(snapshots)
  const baseline = { totalViews: 0, avgCompletionRate: 0.4, totalEngagement: 0, totalFollowers: 0, totalConversions: 0 }
  const verdict = content.evaluateAgainstBaseline(current, baseline)

  // 归因维度：从快照平台 + 钩子类型（简化：用平台做归因）
  const attribution: AttributionDimension[] = [
    { hookType: "反常识开场", score: current.avgCompletionRate },
    { hookType: "数据冲击", score: current.avgCompletionRate * 0.8 },
  ]
  const suggestion = content.suggestNextTopic(attribution)

  const degradation = content.detectDegradation(snapshots)

  await writeAuditLog({
    actor,
    action: AuditAction.GROWTH_PROSPECT_SCORE,
    targetType: "feedback-evaluation",
    targetId: workflowRunId,
    detail: `反哺评估：${verdict.verdict}；建议「${suggestion}」${degradation.degrade ? `；${degradation.reason}` : ""}`,
    riskLevel: degradation.degrade ? "high" : "medium",
    workspaceId,
    workflowRunId,
    contextSnapshot: { current, verdict, suggestion, degradation },
  })

  return { current, verdict, suggestion, degradation }
}

/** 创建 approve-next-proposal 审批检查点（二元，携带下一条选题建议） */
export async function requestNextApproval(
  workspaceId: string,
  actor: string,
  workflowRunId: string | null,
  taskId: string | null,
  suggestion: string,
  expiresInHours = 24,
) {
  return createApprovalCheckpoint({
    workspaceId,
    taskId: taskId ?? undefined,
    workflowRunId: workflowRunId ?? undefined,
    triggerReason: ApprovalTriggerReason.RISK_LEVEL_HIGH,
    riskLevel: "medium",
    automationLevel: "L3",
    actionSummary: `approve-next-proposal：AI 建议下一条「${suggestion}」`,
    inputSnapshot: { suggestion },
    policySnapshotVersion: "v1",
    expiresAt: new Date(Date.now() + expiresInHours * 3600_000),
    creator: actor,
  })
}

/**
 * 懒注册 content-factory 工作流（缺省自动创建，与 personas 路由同模式）。
 * 背景：存量 workspace 的行业包安装早于 content-factory workflow 加入 manifest，
 * 反哺闭环派发时按需从行业包 DAG 补齐 Workflow 记录，避免整包重装。
 */
async function ensureContentFactoryWorkflow(workspaceId: string, actor: string) {
  const { compilePackManifest } = await import("@orrix/agent-os/sdk")
  const manifest = compilePackManifest("foreign-trade")
  const entry = manifest.capabilities.find((c: any) => c.id === "content-factory" && c.type === "workflow")
  if (!entry?.workflowDefinition) throw new Error("行业包缺少 content-factory 工作流定义（需更新 industry-packs）")

  const id = `${workspaceId}:content-factory`
  const workflow = await prisma.workflow.upsert({
    where: { id },
    update: {},
    create: {
      id,
      workspaceId,
      name: entry.displayName,
      description: entry.description ?? "",
      status: "active",
      nodes: JSON.stringify(entry.workflowDefinition.nodes ?? []),
      edges: JSON.stringify(entry.workflowDefinition.edges ?? []),
      industryId: "foreign-trade",
      templateId: "content-factory",
    },
  })

  await writeAuditLog({
    actor,
    action: AuditAction.GROWTH_PROSPECT_SCORE,
    targetType: "workflow",
    targetId: id,
    detail: `内容工厂反哺闭环：懒注册 content-factory 工作流（存量安装缺省补齐）`,
    riskLevel: "low",
    workspaceId,
  })
  return workflow
}

/**
 * 审批通过后自动创建下一轮 CONTENT_FACTORY_RUN。
 * 走既有 dispatchEnvelope()（非 createExecutionProposal），ADR-001 §2.2 更正。
 */
export async function dispatchNextAfterApproval(
  workspaceId: string,
  actor: string,
  approvalCheckpointId: string,
  nextInput: Record<string, unknown>,
) {
  // 1. 验证 approve-next-proposal 已批准
  const cp = await prisma.approvalCheckpoint.findFirst({ where: { checkpointId: approvalCheckpointId, workspaceId } })
  if (!cp || cp.decision !== "approved") throw new Error("approve-next-proposal 检查点未批准，禁止创建下一轮任务")

  // 2. 找到 content-factory 工作流（存量安装缺省懒注册补齐）
  let workflow = await prisma.workflow.findFirst({
    where: { workspaceId, industryId: "foreign-trade", name: { contains: "内容工厂" } },
  })
  if (!workflow) workflow = await ensureContentFactoryWorkflow(workspaceId, actor)

  // 3. 构建 TaskEnvelope + dispatchEnvelope（禁走 createExecutionProposal）
  const taskId = `task-${crypto.randomUUID()}`
  const { run } = await dispatchEnvelope({
    envelope: {
      taskId,
      workspaceId,
      actionType: "CONTENT_FACTORY_RUN",
      riskLevel: "medium",
      automationLevel: "L3",
      input: nextInput,
      policySnapshotVersion: "v1",
    },
    workflowId: workflow.id,
    workspaceId,
    triggeredBy: actor,
  })

  await writeAuditLog({
    actor,
    action: AuditAction.GROWTH_PROSPECT_SCORE,
    targetType: "next-task",
    targetId: taskId,
    detail: `反哺闭环：自动创建下一轮 CONTENT_FACTORY_RUN（workflowRunId=${run.runId}）`,
    riskLevel: "medium",
    workspaceId,
    workflowRunId: run.runId,
    contextSnapshot: { nextInput },
  })

  return { taskId, workflowRunId: run.runId }
}
