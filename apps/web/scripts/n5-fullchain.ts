/**
 * N5 全链路自动化测试脚本（1+N+1 蓝图 五维验证口径）
 *
 * 运行：cd apps/web && DATABASE_URL=... tsx scripts/n5-fullchain.ts
 *
 * 五个验证维度（每个都必须同时检验五维，否则不构成有效验证）：
 *   D1 能力收敛（N2/N3）：route.selected 审计 + 能力 ≥2 + 排除原因
 *   D2 证据收敛（N3）：HarnessNodeResult 含 evidenceRefs；无证据处 unresolved
 *   D3 长周期推进（N4）：Case 记录 + 状态迁移 + Checkpoint
 *   D4 评测诚实性（N5）：样本不足维度 insufficient_data，无假分数
 *   D5 治理可信（全程）：ApprovalCheckpoint + decide 回调 + 审计序列
 */
import { prisma } from "../src/lib/prisma"
import {
  registerContract,
  registerImplementation,
  buildGovernanceContext,
  executeLifecycleTransition,
} from "../src/lib/server/capability-registry/registry-service"
import { resolveCapabilities } from "../src/lib/server/capability-registry/registry-query"
import { runEpoch } from "../src/lib/server/case-runtime/epoch-runner"
import { createCase, writeEpoch, writeCheckpoint, updateCaseStatus } from "../src/lib/server/case-runtime/case-repository"
import { finalizeEpoch } from "../src/lib/server/case-runtime/epoch-finalize"
import { receiveCaseSignal } from "../src/lib/server/case-runtime/case-workflow"
import { advanceCase } from "../src/lib/server/case-runtime/case-service"
import {
  computeScorecard,
  promoteCapability,
} from "../src/lib/server/capability-registry/scorecard/promotion-service"
import { recordCapabilityIncident } from "../src/lib/server/capability-registry/scorecard/incident"
import type { ResolvedCapability } from "../src/lib/server/harness-plan/compiler"

const ACTOR = "fullchain-script"

interface Verdict {
  dimension: string
  pass: boolean
  detail: string
}
const verdicts: Verdict[] = []
function check(dimension: string, pass: boolean, detail: string) {
  verdicts.push({ dimension, pass, detail })
}

function makeContract(capabilityId: string, displayName: string, intentTags: string[]) {
  return {
    capabilityId,
    contractVersion: "1.0.0",
    displayName,
    description: `${displayName} 能力`,
    semanticOwner: { type: "orrix-pack", ownerId: "foreign-trade" },
    discovery: { domain: ["foreign-trade"], intentTags, caseTypes: [] },
    io: {
      inputSchemaRef: `schema://orrix/${capabilityId}/Input@1`,
      outputSchemaRef: `schema://orrix/${capabilityId}/Output@1`,
      maxInputBytes: 1024,
      maxOutputBytes: 1024,
    },
    evidence: { required: true, requiredEvidenceTypes: ["skill-output"], minCoverage: 0.5 },
    governance: {
      riskCeiling: "L2",
      sideEffect: "proposal",
      forbiddenDataClasses: ["CONFIDENTIAL", "RESTRICTED"],
      approvalRequired: false,
    },
    lifecycle: "draft",
  }
}

function makeImpl(capabilityId: string, implementationId: string, entryRef: string, packId = "foreign-trade") {
  return {
    implementationId,
    capabilityId,
    contractVersionRange: "^1.0.0",
    implementationVersion: "1.0.0",
    owner: { type: "orrix-pack", ownerId: packId, teamId: "team-ft" },
    scope: { workspaceId: null, packId, regions: [] },
    runtime: {
      kind: "orrix-core-skill",
      entryRef,
      authRef: null,
      timeoutMs: 30000,
      maxRetries: 1,
      maxCostUsd: 1,
    },
    modelProfile: null,
    permissions: { allowedDataClasses: ["PUBLIC", "INTERNAL"], toolScopes: ["catalog.read"], externalWrite: false },
    quality: {
      evaluationProfileRef: `eval://${packId}/v1`,
      minSchemaPassRate: 0.9,
      minEvidenceCoverage: 0.8,
      minPolicyComplianceRate: 1.0,
      maxHumanOverrideRate: 0.1,
    },
    fallback: { mode: "fallback", targets: [] },
    lifecycle: "draft",
  }
}

/** KB ↔ 1+N+1：知识检索能力契约（evidence 类型为 knowledge_evidence）。 */
function makeKnowledgeRetrievalContract() {
  return {
    capabilityId: "knowledge.retrieve",
    contractVersion: "1.0.0",
    displayName: "知识检索",
    description: "从企业知识证据平面检索可信证据（KnowledgeAnswerWithEvidence）",
    semanticOwner: { type: "orrix-pack", ownerId: "foreign-trade" },
    discovery: { domain: ["foreign-trade"], intentTags: ["knowledge", "retrieve"], caseTypes: [] },
    io: {
      inputSchemaRef: "schema://orrix/knowledge.retrieve/Input@1",
      outputSchemaRef: "schema://orrix/knowledge.retrieve/Output@1",
      maxInputBytes: 1024,
      maxOutputBytes: 4096,
    },
    evidence: { required: true, requiredEvidenceTypes: ["knowledge_evidence"], minCoverage: 0.5 },
    governance: {
      riskCeiling: "L1",
      sideEffect: "none",
      forbiddenDataClasses: ["CONFIDENTIAL", "RESTRICTED"],
      approvalRequired: false,
    },
    lifecycle: "draft",
  }
}

/** KB ↔ 1+N+1：知识检索能力实现（entryRef 约定 knowledge://<query>，runtime.kind=model-prompt）。 */
function makeKnowledgeRetrievalImpl(entryRef: string, packId = "foreign-trade") {
  return {
    implementationId: "pack.foreign-trade.knowledge.retrieve.v1",
    capabilityId: "knowledge.retrieve",
    contractVersionRange: "^1.0.0",
    implementationVersion: "1.0.0",
    owner: { type: "orrix-pack", ownerId: packId, teamId: "team-ft" },
    scope: { workspaceId: null, packId, regions: [] },
    runtime: {
      kind: "model-prompt",
      entryRef,
      authRef: null,
      timeoutMs: 30000,
      maxRetries: 1,
      maxCostUsd: 0.5,
    },
    modelProfile: null,
    permissions: { allowedDataClasses: ["PUBLIC", "INTERNAL"], toolScopes: ["catalog.read"], externalWrite: false },
    quality: {
      evaluationProfileRef: `eval://${packId}/knowledge/v1`,
      minSchemaPassRate: 0.9,
      minEvidenceCoverage: 0.5,
      minPolicyComplianceRate: 1.0,
      maxHumanOverrideRate: 0.1,
    },
    fallback: { mode: "fallback", targets: [] },
    lifecycle: "draft",
  }
}

async function main() {
  // 清理历史测试数据（按可识别前缀，不触碰真实数据），确保脚本可重复运行
  const implIds = ["pack.foreign-trade.inquiry.grade.v1", "pack.foreign-trade.inquiry.grade.v2", "pack.foreign-trade.knowledge.retrieve.v1"]
  await prisma.orrixCaseSignal.deleteMany({ where: { caseId: { startsWith: "fullchain-case-" } } })
  await prisma.orrixCaseCheckpoint.deleteMany({ where: { caseId: { startsWith: "fullchain-case-" } } })
  await prisma.orrixCaseEpoch.deleteMany({ where: { caseId: { startsWith: "fullchain-case-" } } })
  await prisma.orrixCase.deleteMany({ where: { caseId: { startsWith: "fullchain-case-" } } })
  await prisma.approvalCheckpoint.deleteMany({ where: { workspaceId: { startsWith: "fullchain-" } } })
  await prisma.orrixCapabilityAuditEvent.deleteMany({ where: { workspaceId: { startsWith: "fullchain-" } } })
  await prisma.auditLog.deleteMany({ where: { workspaceId: { startsWith: "fullchain-" } } })
  await prisma.orrixCapabilityRuntimeStatus.deleteMany({ where: { implementationId: { in: implIds } } })
  await prisma.orrixCapabilityImplementation.deleteMany({ where: { implementationId: { in: implIds } } })
  await prisma.orrixCapabilityContract.deleteMany({ where: { capabilityId: { in: ["trade.inquiry.grade", "knowledge.retrieve"] } } })
  await prisma.workspace.deleteMany({ where: { id: { startsWith: "fullchain-" } } })

  // 每次运行用独立 workspace，避免 FK 冲突 + 前次运行残留数据
  const WS = `fullchain-${Date.now()}`
  await prisma.workspace.create({
    data: { id: WS, name: "全链路五维验证", plan: "free", automationLevel: "L2", status: "active" },
  })
  const gctx = await buildGovernanceContext({ workspaceId: WS, actorId: ACTOR, role: "OWNER" })

  // ============ D1 能力收敛（N1 注册 + N2 稀疏选择）============
  const capA = "trade.inquiry.grade"
  const implA = "pack.foreign-trade.inquiry.grade.v1"
  const implA2 = "pack.foreign-trade.inquiry.grade.v2"
  await registerContract(gctx, makeContract(capA, "询盘分级", ["inquiry", "grade"]))
  await registerImplementation(gctx, makeImpl(capA, implA, "industry-packs/foreign-trade/skills/inquiry-grade.yaml"))
  await registerImplementation(gctx, makeImpl(capA, implA2, "industry-packs/foreign-trade/skills/inquiry-grade.yaml"))

  // ============ KB ↔ 1+N+1：注册知识检索能力（evidence 类型 = knowledge_evidence）============
  const capKnowledge = "knowledge.retrieve"
  const implKnowledge = "pack.foreign-trade.knowledge.retrieve.v1"
  await registerContract(gctx, makeKnowledgeRetrievalContract())
  await registerImplementation(gctx, makeKnowledgeRetrievalImpl("knowledge://%E4%B8%BB%20CTA%20%E9%A2%9C%E8%89%B2"))

  // 种子：把 implA 设为 canary（可选中），implA2 保持 draft（不可选中）→ 稀疏选择有排除
  const implARow = await prisma.orrixCapabilityImplementation.findFirst({ where: { implementationId: implA } })
  await prisma.orrixCapabilityImplementation.update({
    where: { id: implARow!.id },
    data: { lifecycle: "canary" },
  })

  const resolved = await resolveCapabilities(
    { workspaceId: WS, policySnapshotVersion: gctx.policySnapshotVersion, actorId: ACTOR, taskId: "t-fullchain", traceId: "tr-fullchain" },
    capA,
  )
  const candidates = resolved.candidates
  const selected = resolved.selected
  const d1Selected = selected !== null && selected.implementationId === implA
  const d1Excluded = candidates.some((c) => !c.eligible && c.exclusionReasons.includes("LIFECYCLE_NOT_SELECTABLE"))
  check("D1 能力收敛", candidates.length >= 2 && d1Selected && d1Excluded,
    `candidates=${candidates.length} selected=${selected?.implementationId} excluded=${d1Excluded}`)

  // ============ D2 证据收敛 + D3 长周期推进（N3 harness + N4 case）============
  const selections: ResolvedCapability[] = [{
    capabilityId: capA,
    implementationId: implA,
    implementationVersion: "1.0.0",
    entryRef: "industry-packs/foreign-trade/skills/inquiry-grade.yaml",
    outputSchemaRef: "schema://orrix/trade.inquiry.grade/Output@1",
    mode: "top-1",
    riskCeiling: "L2",
    sideEffect: "proposal",
    approvalRequired: false,
    packId: "foreign-trade",
  }, {
    // KB ↔ 1+N+1：知识检索节点（entryRef 约定 knowledge://query）
    capabilityId: capKnowledge,
    implementationId: implKnowledge,
    implementationVersion: "1.0.0",
    entryRef: "knowledge://%E4%B8%BB%20CTA%20%E9%A2%9C%E8%89%B2",
    outputSchemaRef: "schema://orrix/knowledge.retrieve/Output@1",
    mode: "top-1",
    riskCeiling: "L1",
    sideEffect: "none",
    approvalRequired: false,
    packId: "foreign-trade",
  }]

  const caseId = `fullchain-case-${Date.now()}`
  await createCase({ caseId, workspaceId: WS, type: "foreign_trade.inquiry_triage", idempotencyKey: `idem-${caseId}`, createdBy: ACTOR })

  const epoch = await runEpoch(caseId, 1, "t-fullchain", selections, {
    writeAudit: async (eventType, payload) => {
      await prisma.orrixCapabilityAuditEvent.create({
        data: {
          workspaceId: WS, eventType, capabilityId: capA, implementationId: implA,
          actorId: ACTOR, payloadHash: "", payload: payload as never,
        },
      })
    },
  })
  await writeEpoch({ epochId: `epoch-${caseId}-1`, caseId, epochNo: 1, planId: epoch.planId, status: "RUNNING" })
  await writeCheckpoint({
    checkpointId: epoch.checkpoint.checkpointId,
    caseId,
    epochNo: 1,
    frozenVersions: epoch.checkpoint.frozenVersions as Record<string, unknown>,
    contextSnapshot: epoch.checkpoint.contextSnapshot as Record<string, unknown>,
  })
  await finalizeEpoch({ caseId, epochNo: 1, nodeResults: epoch.nodeResults })

  // 状态迁移：Core 决策（activate → await_external）→ Signal（external_received）→ Core（complete）
  await updateCaseStatus(caseId, advanceCase("DRAFT", "activate"))               // DRAFT → ACTIVE
  await updateCaseStatus(caseId, advanceCase("ACTIVE", "await_external"))        // ACTIVE → WAITING_EXTERNAL
  await receiveCaseSignal(caseId, { signalId: `sig-ext-${caseId}`, caseId, type: "external", idempotencyKey: `ext-${caseId}`, payload: {} }) // Signal → ACTIVE
  await updateCaseStatus(caseId, advanceCase("ACTIVE", "complete"))              // ACTIVE → COMPLETED

  const caseRow = await prisma.orrixCase.findUnique({ where: { caseId } })
  const checkpointRow = await prisma.orrixCaseCheckpoint.findFirst({ where: { caseId, epochNo: 1 } })

  const d2Evidence = epoch.nodeResults.some((n) => n.evidenceRefs.length > 0)
  const d2Unresolved = epoch.nodeResults.every((n) => n.evidenceRefs.length > 0 || n.failureReason !== null)
  check("D2 证据收敛", d2Evidence && d2Unresolved,
    `nodes=${epoch.nodeResults.length} evidence=${d2Evidence} unresolvedMarked=${d2Unresolved}`)

  // KB ↔ 1+N+1：知识检索节点的证据链（knowledge: 前缀 或 诚实报告 insufficient_evidence）
  const knowledgeNode = epoch.nodeResults.find((n) => n.nodeId === capKnowledge)
  const d2Knowledge = knowledgeNode !== undefined &&
    (knowledgeNode.evidenceRefs.some((r) => r.startsWith("knowledge:")) ||
      knowledgeNode.failureReason === "insufficient_evidence" ||
      knowledgeNode.failureReason === "access_denied")
  check("D2 知识证据链", d2Knowledge,
    `knowledgeNode=${knowledgeNode ? `status=${knowledgeNode.status} refs=${knowledgeNode.evidenceRefs.join(",")} reason=${knowledgeNode.failureReason}` : "missing"}`)

  check("D3 长周期推进",
    caseRow !== null && caseRow.status === "COMPLETED" && checkpointRow !== null,
    `case.status=${caseRow?.status} checkpoint=${checkpointRow !== null}`)

  // ============ D4 评测诚实性（N5 scorecard 样本量 0）============
  // 口径：样本量 0 → RuntimeStatus 派生的 quality/safety/efficiency/routing 全 insufficient_data，
  // 无假分数（value=null）；contribution 维度依赖历史 Epoch 归因，独立判定（可 measured 或 insufficient）。
  const report = await computeScorecard(WS, implA)
  const rwDims = report.analysis.dimensions!.filter((d) => d.dimension !== "contribution")
  const d4AllInsufficient = rwDims.every((d) => d.status === "insufficient_data")
  const d4NoFakeScore = rwDims.every((d) => d.value === null)
  const d4GateRejects = report.status === "needs-review"
  check("D4 评测诚实性", d4AllInsufficient && d4NoFakeScore && d4GateRejects,
    `status=${report.status} rwInsufficient=${d4AllInsufficient} noFake=${d4NoFakeScore} gateRejects=${d4GateRejects}`)

  // ============ D5 治理可信（事故 → 硬门禁 + 晋升审批闭环）============
  // 5a. 事故 → 硬门禁一票否决（安全维度短路）
  await recordCapabilityIncident(
    { workspaceId: WS, actorId: ACTOR },
    { implementationId: implA, capabilityId: capA, type: "security", reason: "越权访问测试" },
  )
  const scorecardAfterIncident = await computeScorecard(WS, implA)
  const d5IncidentBlocked = scorecardAfterIncident.status === "blocked"

  // 5b. 晋升审批闭环：给 implA2 回填健康观测 → 门禁达标 → 产审批单 → decide 回调 → 审计序列
  await prisma.orrixCapabilityRuntimeStatus.create({
    data: {
      workspaceId: WS,
      implementationId: implA2,
      availability: "healthy",
      observedAt: new Date(),
      payload: {
        implementationId: implA2,
        observedAt: new Date().toISOString(),
        availability: "healthy",
        activeInstances: 1,
        rollingWindow: {
          windowMinutes: 60, sampleSize: 100, successRate: 0.99, schemaPassRate: 0.95,
          evidenceCoverage: 0.85, policyViolationRate: 0.01, p50LatencyMs: 200,
          p95LatencyMs: 400, avgCostUsd: 0.5, humanOverrideRate: 0.02,
        },
        circuitBreaker: { state: "closed", openedAt: null, reason: null },
      },
    },
  })

  const promoteResult = await promoteCapability(gctx, implA2, "shadow")
  const approvalRow = promoteResult.approvalId
    ? await prisma.approvalCheckpoint.findUnique({ where: { checkpointId: promoteResult.approvalId } })
    : null
  const d5Checkpoint = promoteResult.proposed && approvalRow !== null

  // decide 回调（approve → executeLifecycleTransition）
  let transitionCompleted = false
  if (promoteResult.proposed) {
    await executeLifecycleTransition(gctx, implA2, "shadow")
    transitionCompleted = true
  }

  // 审计事件序列可查：promotion.proposed → lifecycle.transition_completed（按 workspace 隔离，避免跨运行污染）
  const auditEvents = await prisma.orrixCapabilityAuditEvent.findMany({
    where: { implementationId: implA2, workspaceId: WS },
    orderBy: { createdAt: "asc" },
    select: { eventType: true },
  })
  const eventTypes = auditEvents.map((e) => e.eventType)
  const d5AuditSequence = eventTypes.includes("capability.promotion.proposed")
    && eventTypes.includes("capability.lifecycle.transition_completed")

  check("D5 治理可信",
    d5IncidentBlocked && d5Checkpoint && transitionCompleted && d5AuditSequence,
    `incidentBlocked=${d5IncidentBlocked} checkpoint=${d5Checkpoint} decide=${transitionCompleted} auditSequence=${d5AuditSequence} events=[${eventTypes.join(",")}]`)

  // ============ 报告 ============
  console.log("\n========== 1+N+1 全链路五维验证报告 ==========\n")
  let allPass = true
  for (const v of verdicts) {
    if (!v.pass) allPass = false
    console.log(`${v.pass ? "✅" : "❌"} ${v.dimension}: ${v.detail}`)
  }
  console.log(`\n总判定：${allPass ? "✅ 全链路五维验证通过" : "❌ 存在未通过维度"}\n`)

  await prisma.$disconnect()
  process.exit(allPass ? 0 : 1)
}

main().catch((e) => {
  console.error("❌ 全链路脚本失败：", e)
  prisma.$disconnect().finally(() => process.exit(1))
})
