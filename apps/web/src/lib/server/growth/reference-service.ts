/**
 * Growth Pack 参考视频服务（CC-8）——ingest + deconstruct（反拆）
 *
 * 硬约束（ORRIX CC-8）：
 *   - licenseNote 必填（无授权禁止反拆）
 *   - 版权红线：只抽结构节奏，输出 originalityCheck，禁止复刻原台词原画面
 *   - 全程 Event + Receipt + AuditLog；失败给结构化 failureReason
 *
 * 域：apps/web 集成层。真实 FFmpeg/STT/多模态 LLM 由 OpenClaw 执行（CC-12 接真实），
 *     开发环境返回 SIMULATED 回执（response.simulated=true，ADR-001 D6）。
 */
import { prisma } from "@/lib/prisma"
import type { Prisma } from "@/generated/prisma-v3/client"
import { writeAuditLog } from "@/lib/server/audit"
import { AuditAction, type ActionReceipt } from "@orrix/agent-os/event-contracts"
import { loadGrowthContent } from "./pack-modules"
import type { ReferenceIngestInput, DeconstructResult } from "./pack-contract-types"

async function storeSimulatedReceipt(
  workspaceId: string,
  workflowRunId: string | null,
  connectorId: string,
  taskId: string,
  detail: Record<string, unknown>,
): Promise<ActionReceipt> {
  const receipt = {
    receiptId: `receipt-${crypto.randomUUID()}`,
    taskId,
    workflowRunId: workflowRunId ?? "",
    connectorId,
    idempotencyKey: `idem-${taskId}-${connectorId}`,
    outcome: "success" as const,
    executedAt: new Date().toISOString(),
    response: { simulated: true, ...detail },
    version: "1.0.0",
    workspaceId,
  }
  await prisma.actionReceipt.create({ data: receipt })
  return receipt
}

/** ingest：VIDEO_URL 合规下载 / VIDEO_UPLOAD 走既有资产通道（开发环境 SIMULATED） */
export async function ingestReference(
  workspaceId: string,
  actor: string,
  input: ReferenceIngestInput,
) {
  const content = await loadGrowthContent()
  const license = content.validateReferenceLicense(input.licenseNote)
  if (!license.ok) throw new Error(license.error)

  const assetId = `asset-${crypto.randomUUID()}`
  const receipt = await storeSimulatedReceipt(workspaceId, null, "media.reference.ingest", assetId, {
    type: input.type,
    sourceUrl: input.sourceUrl,
    uploadedAssetId: input.uploadedAssetId,
  })

  await writeAuditLog({
    actor,
    action: AuditAction.GROWTH_PROSPECT_SCORE,
    targetType: "reference-ingest",
    targetId: assetId,
    detail: `接入参考视频（${input.type}，licenseNote 已声明）`,
    riskLevel: "medium",
    workspaceId,
    contextSnapshot: { type: input.type, licenseNote: input.licenseNote.slice(0, 50) },
  })

  return { assetId, metadata: { type: input.type, sourceUrl: input.sourceUrl }, receipt }
}

/**
 * deconstruct：反拆 → ReferenceAnalysis（钩子/节奏/字幕/BGM/CTA/封面 + originalityCheck）
 * deconstruct 结果由 OpenClaw 的 FFmpeg/STT/LLM 产出，经 DI 传入（开发环境 mock）。
 */
export async function deconstructReference(
  workspaceId: string,
  actor: string,
  input: {
    sourceUrl?: string
    licenseNote: string
    deconstruct: DeconstructResult
    workflowRunId?: string
  },
) {
  if (!input.deconstruct.transcript.length) {
    throw new Error("反拆失败：transcript 为空，无法抽取结构节奏（结构化 failureReason）")
  }

  const content = await loadGrowthContent()
  const analysis = content.buildReferenceAnalysis({
    ...input.deconstruct,
    sourceUrl: input.sourceUrl,
    licenseNote: input.licenseNote,
  })

  const stored = await prisma.referenceAnalysis.create({
    data: {
      id: `ref-${crypto.randomUUID()}`,
      workspaceId,
      workflowRunId: input.workflowRunId ?? null,
      sourceUrl: input.sourceUrl ?? null,
      licenseNote: input.licenseNote,
      hookTypes: analysis.hookTypes as unknown as Prisma.InputJsonValue,
      shotRhythm: analysis.shotRhythm as unknown as Prisma.InputJsonValue,
      transcript: analysis.transcript as unknown as Prisma.InputJsonValue,
      subtitleStyle: analysis.subtitleStyle,
      bgmEmotion: analysis.bgmEmotion,
      ctaPattern: analysis.ctaPattern,
      coverElements: analysis.coverElements as unknown as Prisma.InputJsonValue,
      originalityCheck: analysis.originalityCheck,
    },
  })

  const receipt = await storeSimulatedReceipt(workspaceId, input.workflowRunId ?? null, "media.reference.deconstruct", stored.id, {
    originalityCheck: analysis.originalityCheck,
    hookTypes: analysis.hookTypes,
  })

  await writeAuditLog({
    actor,
    action: AuditAction.GROWTH_PROSPECT_SCORE,
    targetType: "reference-analysis",
    targetId: stored.id,
    detail: `反拆参考视频（originalityCheck=${analysis.originalityCheck}，钩子 ${analysis.hookTypes.length} 类）`,
    riskLevel: "medium",
    workspaceId,
    workflowRunId: input.workflowRunId,
  })

  return { analysis: stored, receipt }
}
