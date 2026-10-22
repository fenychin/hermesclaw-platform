/**
 * Growth Pack 平台分发服务（CC-12）——social.publish + 每平台隔离回执
 *
 * 硬约束（ORRIX CC-12）：
 *   - 默认 DRAFT_ONLY（TikTok inbox upload / YouTube unlisted）；SEMI_AUTO 需 approve-publish
 *   - 每平台独立 Receipt（平台视频 ID/URL 或结构化失败原因）；单平台失败隔离 + 单独重试
 *   - OAuth 凭证走既有密钥管理（禁止明文落库）；发布参数版本化入审计
 *
 * 域：apps/web 集成层。真实 TikTok Content Posting API / YouTube Data API v3 由 OpenClaw 执行（DI），
 *     开发环境 SIMULATED 回执。
 */
import { prisma } from "@/lib/prisma"
import { writeAuditLog } from "@/lib/server/audit"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { loadGrowthContent } from "./pack-modules"
import type { DistributionPlatform, DistributionMode } from "./pack-contract-types"

export interface PublishReceiptResult {
  platform: DistributionPlatform
  outcome: "success" | "failure"
  platformVideoId?: string
  url?: string
  failureReason?: string
}

/** 单平台发布（DI 注入；开发环境 SIMULATED） */
export type PlatformPublisher = (
  workspaceId: string,
  masterVideoId: string,
  platform: DistributionPlatform,
  mode: DistributionMode,
) => Promise<PublishReceiptResult>

export async function publishToPlatforms(
  workspaceId: string,
  actor: string,
  input: {
    masterVideoId: string
    platforms: DistributionPlatform[]
    distributionMode: DistributionMode
    approvalCheckpointId?: string
    workflowRunId?: string
  },
  publisher?: PlatformPublisher,
) {
  const master = await prisma.masterVideo.findFirst({ where: { id: input.masterVideoId, workspaceId } })
  if (!master) throw new Error(`成片 ${input.masterVideoId} 不存在或跨租户`)

  // 分发模式门禁
  const content = await loadGrowthContent()
  const modeCheck = content.checkDistributionMode(input.distributionMode, false)
  if (!modeCheck.ok) throw new Error(modeCheck.reason)

  // SEMI_AUTO：验证 approve-publish 审批已批准
  if (input.distributionMode === "SEMI_AUTO") {
    if (!input.approvalCheckpointId) throw new Error("SEMI_AUTO 需 approve-publish 审批，未提供 approvalCheckpointId")
    const cp = await prisma.approvalCheckpoint.findFirst({
      where: { checkpointId: input.approvalCheckpointId, workspaceId },
    })
    if (!cp || cp.decision !== "approved") throw new Error("SEMI_AUTO 需 approve-publish 审批，检查点未批准")
  }

  // 每平台独立发布（单平台失败隔离，不影响其他平台）
  const publisherFn: PlatformPublisher = publisher ?? (async (_ws, _mv, platform) => ({
    platform,
    outcome: "success",
    platformVideoId: `sim-${platform.toLowerCase()}-${crypto.randomUUID().slice(0, 8)}`,
    url: `https://example.com/draft/${platform.toLowerCase()}/${crypto.randomUUID().slice(0, 8)}`,
  }))

  const receipts: PublishReceiptResult[] = []
  for (const platform of input.platforms) {
    try {
      const r = await publisherFn(workspaceId, input.masterVideoId, platform, input.distributionMode)
      receipts.push(r)
    } catch (err) {
      // 单平台失败隔离：结构化 failureReason，不阻断其他平台
      receipts.push({
        platform,
        outcome: "failure",
        failureReason: err instanceof Error ? err.message : "发布失败",
      })
    }
  }

  // 每平台独立回执落库
  for (const r of receipts) {
    await prisma.actionReceipt.create({
      data: {
        receiptId: `receipt-${crypto.randomUUID()}`,
        taskId: input.masterVideoId,
        workflowRunId: input.workflowRunId ?? "",
        connectorId: `social.publish.${r.platform}`,
        idempotencyKey: `idem-${input.masterVideoId}-${r.platform}`,
        outcome: r.outcome,
        executedAt: new Date().toISOString(),
        response: { simulated: true, platform: r.platform, platformVideoId: r.platformVideoId, url: r.url, mode: input.distributionMode },
        errorCode: r.outcome === "failure" ? "PUBLISH_FAILED" : undefined,
        failureReason: r.failureReason,
        version: "1.0.0",
        workspaceId,
      },
    })
  }

  await writeAuditLog({
    actor,
    action: AuditAction.GROWTH_PROSPECT_SCORE,
    targetType: "publish",
    targetId: input.masterVideoId,
    detail: `平台分发（mode=${input.distributionMode}，成功 ${receipts.filter((r) => r.outcome === "success").length}/${receipts.length}）`,
    riskLevel: "high",
    workspaceId,
    workflowRunId: input.workflowRunId,
    contextSnapshot: { distributionMode: input.distributionMode, platforms: input.platforms, results: receipts },
  })

  return { receipts }
}
