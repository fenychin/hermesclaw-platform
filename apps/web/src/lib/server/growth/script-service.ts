/**
 * Growth Pack 脚本服务（CC-6）——IP 脚本/分镜生成 + 审批门
 *
 * 硬约束（ORRIX CC-6）：
 *   - 无 Persona 拒绝 / 无证据拒绝 / 命中禁用主张即阻断
 *   - 事实主张挂 evidenceRef；版本 + 人工编辑 + diff 可审计
 *   - 停在 approve-script 审批门
 *
 * 域：apps/web 集成层。真实 LLM 脚本在 CC-9 接 skill；此处为确定性结构。
 */
import { prisma } from "@/lib/prisma"
import type { Prisma } from "@/generated/prisma-v3/client"
import { writeAuditLog } from "@/lib/server/audit"
import { createApprovalCheckpoint } from "@/lib/server/approval"
import { AuditAction, ApprovalTriggerReason } from "@orrix/agent-os/event-contracts"
import { loadGrowthLogic, loadGrowthContent } from "./pack-modules"

export interface GenerateScriptInput {
  personaProfileId: string
  referenceAnalysisId?: string
  productAssets: string[]
  evidenceRefs: string[]
  /** 脚本中要断言的事实主张（每条会被禁用主张检查） */
  claims?: string[]
  targetDurationSec?: number
  shotsCount?: number
  /** 关联生产轮次（P2-2 项目管理/详情钻入锚点；前端 use-content-factory 已传，此前服务端漏收） */
  workflowRunId?: string
}

export async function generateAndStoreScript(
  workspaceId: string,
  actor: string,
  input: GenerateScriptInput,
) {
  // 1. 无 Persona 拒绝
  const persona = await prisma.personaProfile.findFirst({
    where: { id: input.personaProfileId, workspaceId },
  })
  if (!persona) throw new Error(`Persona ${input.personaProfileId} 不存在或跨租户`)

  // 2. 无证据拒绝
  if (input.evidenceRefs.length === 0) throw new Error("evidenceRefs 为空：事实依据缺失即拒绝")

  // 3. 命中禁用主张即阻断
  const content = await loadGrowthContent()
  const claims = input.claims ?? []
  for (const claim of claims) {
    const check = content.checkProhibitedClaims(claim)
    if (check.blocked) {
      throw new Error(`命中禁用主张「${check.matched.join("、")}」即阻断，禁止生成脚本`)
    }
  }

  // 4. 反拆钩子类型（可选）
  let hookTypes: string[] = ["开场钩子", "数据冲击", "场景切入"]
  if (input.referenceAnalysisId) {
    const ref = await prisma.referenceAnalysis.findFirst({
      where: { id: input.referenceAnalysisId, workspaceId },
    })
    if (ref) hookTypes = (ref.hookTypes as string[] | undefined) ?? hookTypes
  }

  // 5. 生成脚本 + 分镜
  const result = content.generateIpScript({
    personaName: persona.name,
    personaType: persona.type,
    styleTags: (persona.styleTags as string[] | undefined) ?? [],
    hookTypes,
    productAssets: input.productAssets,
    evidenceRefs: input.evidenceRefs,
    targetDurationSec: input.targetDurationSec,
    shotsCount: input.shotsCount,
  })

  // 6. 落库（storyboard JSON + 证据引用 + 版本 + 关联轮次 runId）
  const stored = await prisma.videoScript.create({
    data: {
      id: `script-${crypto.randomUUID()}`,
      workspaceId,
      workflowRunId: input.workflowRunId ?? null,
      personaProfileId: persona.id,
      storyboard: result.storyboard as unknown as Prisma.InputJsonValue,
      cta: result.script.cta,
      platformVariants: result.script.platformVariants as unknown as Prisma.InputJsonValue,
      evidenceRefs: input.evidenceRefs as unknown as Prisma.InputJsonValue,
      version: "1",
    },
  })

  await writeAuditLog({
    actor,
    action: AuditAction.GROWTH_PROSPECT_SCORE,
    targetType: "video-script",
    targetId: stored.id,
    detail: `生成 IP 脚本（${result.storyboard.length} 分镜，证据 ${input.evidenceRefs.length} 条）`,
    riskLevel: "medium",
    workspaceId,
    contextSnapshot: { personaId: persona.id, shots: result.storyboard.length },
  })

  return { script: stored, storyboard: result.storyboard }
}

/** 人工编辑脚本 + diff（可审计版本） */
export async function editScript(
  workspaceId: string,
  actor: string,
  scriptId: string,
  humanEdited: string,
) {
  const existing = await prisma.videoScript.findFirst({ where: { id: scriptId, workspaceId } })
  if (!existing) throw new Error(`脚本 ${scriptId} 不存在或跨租户`)
  const logic = await loadGrowthLogic()
  const diff = logic.computeDraftDiff(existing.cta, humanEdited)
  const updated = await prisma.videoScript.update({
    where: { id: scriptId },
    data: { cta: humanEdited, version: String(Number(existing.version) + 1) },
  })
  await writeAuditLog({
    actor,
    action: AuditAction.GROWTH_PROSPECT_SCORE,
    targetType: "video-script",
    targetId: scriptId,
    detail: `人工编辑脚本（diff ${diff ? "已记录" : "无差异"}，版本 v${updated.version}）`,
    riskLevel: "medium",
    workspaceId,
  })
  return { script: updated, diff }
}

/** 分镜条目 CRUD（管线工作台 script 环节）：整表替换 storyboard + 版本递增 + 审计 */
export async function editStoryboard(
  workspaceId: string,
  actor: string,
  scriptId: string,
  rows: Array<{ shotId: string; order: number; prompt: string; durationSec: number; emotion?: string }>,
) {
  const existing = await prisma.videoScript.findFirst({ where: { id: scriptId, workspaceId } })
  if (!existing) throw new Error(`脚本 ${scriptId} 不存在或跨租户`)
  if (rows.length === 0) throw new Error("storyboard 不能为空：至少保留 1 个分镜")
  for (const r of rows) {
    if (!r.prompt?.trim()) throw new Error("分镜描述不能为空")
    if (!Number.isFinite(r.durationSec) || r.durationSec <= 0 || r.durationSec > 60) {
      throw new Error(`分镜 ${r.order + 1} 时长非法（1-60s）`)
    }
  }
  const updated = await prisma.videoScript.update({
    where: { id: scriptId },
    data: {
      storyboard: rows.map((r, i) => ({
        shotId: r.shotId.startsWith("shot-new-") ? `shot-${crypto.randomUUID().slice(0, 8)}` : r.shotId,
        order: i,
        prompt: r.prompt.trim(),
        durationSec: r.durationSec,
        ...(r.emotion ? { emotion: r.emotion } : {}),
      })) as unknown as Prisma.InputJsonValue,
      version: String(Number(existing.version) + 1),
    },
  })
  await writeAuditLog({
    actor,
    action: AuditAction.GROWTH_PROSPECT_SCORE,
    targetType: "video-script",
    targetId: scriptId,
    detail: `分镜 CRUD 保存（${rows.length} 分镜，版本 v${updated.version}）`,
    riskLevel: "medium",
    workspaceId,
    contextSnapshot: { shots: rows.length, priorVersion: existing.version },
  })
  return { script: updated, storyboard: updated.storyboard as unknown as typeof rows }
}

/** 创建 approve-script 审批检查点（二元） */
export async function requestScriptApproval(
  workspaceId: string,
  actor: string,
  workflowRunId: string | null,
  taskId: string | null,
  scriptId: string,
  expiresInHours = 24,
) {
  return createApprovalCheckpoint({
    workspaceId,
    taskId: taskId ?? undefined,
    workflowRunId: workflowRunId ?? undefined,
    triggerReason: ApprovalTriggerReason.RISK_LEVEL_HIGH,
    riskLevel: "medium",
    automationLevel: "L3",
    actionSummary: `approve-script：审批 IP 脚本/分镜（脚本 ${scriptId}）`,
    inputSnapshot: { scriptId },
    policySnapshotVersion: "v1",
    expiresAt: new Date(Date.now() + expiresInHours * 3600_000),
    creator: actor,
  })
}
