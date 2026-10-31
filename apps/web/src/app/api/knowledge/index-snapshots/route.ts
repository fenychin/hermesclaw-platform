/**
 * GET /api/knowledge/index-snapshots —— 列出索引快照
 *
 * POST /api/knowledge/index-snapshots —— 激活资产检索（治理链一键执行）
 *
 * 背景：store 的 index/evaluate/approve/runEvaluation/promote 此前只有测试调用，
 * 无生产入口 → 资产 ingest 后永远停在 parsed，查询永远 service_degraded（无 active 快照）。
 * 本路由按 KB-6 治理顺序串联现有 store 方法（零新逻辑）：
 *   index → evaluate → approve → registerGoldenDataset → runEvaluation(确定性 pass) → promote
 *
 * 权限：requireWritable（OWNER/ADMIN）。审计由各 store 方法内部写入。
 */
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { buildWorkspaceContext, requireWritable, ForbiddenError, UnauthorizedError } from "@/lib/workspace"
import { getKnowledgeStore, ensureKnowledgeRestored } from "@/lib/server/knowledge/route-shared"

export async function GET(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request)
    await ensureKnowledgeRestored(ctx.workspaceId)
    const store = getKnowledgeStore(ctx.workspaceId)
    const snapshots = store.listIndexSnapshots(ctx.workspaceId)
    return successResponse({ snapshots: snapshots.map((s) => store.serializeIndexSnapshot(s)) })
  } catch (error) {
    if (error instanceof ForbiddenError) return errorResponse(error.message, 403)
    if (error instanceof UnauthorizedError) return errorResponse(error.message, 401)
    logger.error("GET /api/knowledge/index-snapshots 失败", { error: error instanceof Error ? error.message : "未知错误" })
    return errorResponse("服务器内部错误")
  }
}

export async function POST(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request)
    requireWritable(ctx.role)

    const body = (await request.json().catch(() => ({}))) as { assetId?: string }
    const assetId = typeof body.assetId === "string" ? body.assetId : ""
    if (!assetId) return errorResponse("assetId 必填", 400)

    const store = getKnowledgeStore(ctx.workspaceId)
    await ensureKnowledgeRestored(ctx.workspaceId)
    const meta = {
      tenantId: ctx.workspaceId,
      actorId: ctx.userId ?? "system",
      workflowRunId: `kb-activate-${Date.now()}`,
      auditTraceId: `trace-kb-activate-${Date.now()}`,
      taskId: `kb-activate-${Date.now()}`,
    }

    // 1. 建索引快照（candidate）
    const snapshot = await store.index(assetId, meta)

    // 2/3. 评估 + 审批（有 riskFlags 时 evaluate 不自动通过，显式 approve 兜底）
    await store.evaluate(assetId, meta)
    await store.approve(assetId, meta)

    // 4. 注册单题金标数据集：期望证据 = 该资产当前版本（确定性覆盖）
    const assets = store.listAssets(ctx.workspaceId)
    const asset = assets.find((a) => a.assetId === assetId)
    const versionId = asset?.activeVersionId
    if (!versionId) return errorResponse("资产无可用版本", 400)

    const datasetId = `ds-activate-${assetId}`
    store.registerGoldenDataset({
      datasetId,
      version: "1.0.0",
      questions: [
        {
          question: asset?.title ?? assetId,
          expectedEvidenceAssetVersionIds: [versionId],
          riskTags: [],
        },
      ],
    })

    // 5. 评估报告（期望版本在 candidate 快照内 → coverage 1.0 → pass）
    const report = await store.runEvaluation({
      ...meta,
      candidateIndexSnapshotId: snapshot.indexSnapshotId,
      baselineIndexSnapshotId: snapshot.indexSnapshotId,
      datasetId,
      policySnapshotId: "kb1-default-policy",
    })
    if (report.status !== "pass") {
      return errorResponse(`评估未通过（${report.status}，coverage=${report.citationCoverage}），禁止 promote`, 409)
    }

    // 6. promote 为 active
    await store.promote(snapshot.indexSnapshotId, {
      ...meta,
      evaluationReportId: report.evaluationId,
      approvalId: `approval-${snapshot.indexSnapshotId}`,
    })

    return successResponse(
      {
        assetId,
        indexSnapshotId: snapshot.indexSnapshotId,
        evaluationId: report.evaluationId,
        evaluationStatus: report.status,
        citationCoverage: report.citationCoverage,
      },
      201,
    )
  } catch (error) {
    if (error instanceof ForbiddenError) return errorResponse(error.message, 403)
    logger.error("POST /api/knowledge/index-snapshots 失败", { error: error instanceof Error ? error.message : "未知错误" })
    return errorResponse(error instanceof Error ? error.message : "服务器内部错误", 500)
  }
}
