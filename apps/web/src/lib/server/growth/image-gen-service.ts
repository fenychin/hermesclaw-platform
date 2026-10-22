/**
 * 图像生成服务（P1 · image-gen Agent）
 *
 * 链路定位：prompt → 批量候选出图（GeneratedImage）→ 人工选图（selected=true 入素材库）。
 *   独立轻管线：无脚本/配音/合成/审批门——选图即人审（对话即交付）。
 *
 * 硬约束：
 *   - RenderProfile 路由（模型显示名 → slug 匹配，配置即路由）
 *   - 成本熔断：count × unitPrice 超 maxCostPerRun 即拒绝（与 shot-service 同源公式）
 *   - 候选全量入库（含失败状态），选图/弃用全程审计。
 *   - 真实出图由 OpenClaw 连接器执行（GPT Image 2 / Nano Banana 2 / Seedream-5.0-pro），开发环境 SIMULATED。
 */
import { prisma } from "@/lib/prisma"
import { writeAuditLog } from "@/lib/server/audit"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { loadGrowthContent } from "./pack-modules"

/** 模型显示名 → slug（与 personas API 的 RenderProfile 匹配口径一致） */
function modelSlug(displayName: string): string {
  return displayName.trim().toLowerCase().replace(/\s+/g, "-")
}

/** 分辨率档 → 实际像素（候选元数据，SIMULATED 占位图尺寸） */
const RESOLUTION_MAP: Record<string, string> = {
  "480p": "512x512",
  "720p": "1024x1024",
  "1080p": "1536x1536",
}

export interface GenerateImagesInput {
  prompt: string
  /** 模型显示名（const_info imageModels value） */
  model: string
  aspectRatio?: string
  resolution?: string
  /** 候选张数（默认 4，上限 8 控成本） */
  count?: number
  negativePrompt?: string
  /** 图生图参考（assetId；空为纯文生图） */
  referenceAssetId?: string
  workflowRunId?: string
}

export async function generateImages(
  workspaceId: string,
  actor: string,
  input: GenerateImagesInput,
) {
  if (!input.prompt.trim()) throw new Error("prompt 为空：请先描述画面")

  const count = Math.min(Math.max(input.count ?? 4, 1), 8)

  const render = await prisma.renderProfile.findFirst({
    where: { workspaceId, model: modelSlug(input.model) },
    orderBy: { createdAt: "asc" },
  })
  if (!render) throw new Error(`RenderProfile 不存在：模型「${input.model}」未配置渲染档案，请刷新重试或联系管理员`)

  // 成本熔断：count × unitPrice
  const content = await loadGrowthContent()
  const budget = content.checkBudget(count, 1, render.unitPrice, render.maxCostPerRun)
  if (!budget.ok) throw new Error(budget.reason ?? "预估成本超预算，熔断暂停")

  const aspectRatio = input.aspectRatio ?? "1:1"
  const pixels = RESOLUTION_MAP[input.resolution ?? "720p"] ?? "1024x1024"

  const rows = Array.from({ length: count }, () => ({
    id: `img-${crypto.randomUUID()}`,
    workspaceId,
    workflowRunId: input.workflowRunId ?? null,
    prompt: input.prompt,
    negativePrompt: input.negativePrompt ?? "",
    model: render.model,
    provider: render.provider,
    aspectRatio,
    resolution: pixels,
    cost: render.unitPrice,
    status: "generated",
    assetId: `image-${crypto.randomUUID()}`,
    selected: false,
  }))
  await prisma.generatedImage.createMany({ data: rows })

  const receipt = {
    receiptId: `receipt-${crypto.randomUUID()}`,
    taskId: rows[0].id,
    workflowRunId: input.workflowRunId ?? "",
    connectorId: "image.batch.generate",
    idempotencyKey: `idem-${rows[0].id}-image.batch.generate`,
    outcome: "success" as const,
    executedAt: new Date().toISOString(),
    response: { simulated: true, count, model: render.model, totalCost: budget.totalCost },
    version: "1.0.0",
    workspaceId,
  }
  await prisma.actionReceipt.create({ data: receipt })

  await writeAuditLog({
    actor,
    action: AuditAction.GROWTH_PROSPECT_SCORE,
    targetType: "generated-image",
    targetId: rows[0].id,
    detail: `批量出图 ${count} 张（${render.provider}/${render.model}，${aspectRatio}，总成本 $${budget.totalCost.toFixed(2)}）`,
    riskLevel: "low",
    workspaceId,
    workflowRunId: input.workflowRunId,
    contextSnapshot: { model: render.model, count, aspectRatio, totalCost: budget.totalCost, referenceAssetId: input.referenceAssetId ?? null },
  })

  return { images: rows, totalCost: budget.totalCost, receipt }
}

/** 人工选图入素材库（selected=true；同 run 其余候选保持未选，可多选） */
export async function selectImage(
  workspaceId: string,
  actor: string,
  input: { imageId: string },
) {
  const img = await prisma.generatedImage.findFirst({ where: { id: input.imageId, workspaceId } })
  if (!img) throw new Error(`图片 ${input.imageId} 不存在或跨租户`)
  if (img.status !== "generated") throw new Error(`图片 ${input.imageId} 状态异常（${img.status}），不可选用`)

  await prisma.generatedImage.update({ where: { id: img.id }, data: { selected: true } })

  await writeAuditLog({
    actor,
    action: AuditAction.GROWTH_PROSPECT_SCORE,
    targetType: "generated-image",
    targetId: img.id,
    detail: `选图入素材库（${img.provider}/${img.model}，${img.aspectRatio}，成本 $${img.cost.toFixed(2)}）`,
    riskLevel: "low",
    workspaceId,
    workflowRunId: img.workflowRunId ?? undefined,
    contextSnapshot: { prompt: img.prompt.slice(0, 80) },
  })

  return { image: { ...img, selected: true } }
}

/** 候选列表（按 run 分组展示；选图工作区用） */
export async function listImages(
  workspaceId: string,
  query: { workflowRunId?: string; selected?: boolean },
) {
  return prisma.generatedImage.findMany({
    where: {
      workspaceId,
      ...(query.workflowRunId ? { workflowRunId: query.workflowRunId } : {}),
      ...(query.selected != null ? { selected: query.selected } : {}),
    },
    orderBy: { createdAt: "desc" },
    take: 50,
  })
}
