/**
 * FileRecord → KnowledgeAsset 桥接器（P1：上传自动入库）
 *
 * 打通「项目文件线」与「知识资产线」两条历史割裂的体系：
 * - 文件上传解析成功后，异步 ingest 为知识资产并构建候选索引快照；
 * - FileRecord.vectorIndexStatus 从未被使用的字段真正启用：
 *   unindexed → indexing → indexed / failed；
 * - 幂等：以 sourceRef = "file:<fileRecordId>" 关联，contentDigest 一致则跳过；
 * - 文件软删除 → 关联知识资产 revoke（fail-closed，新查询不再返回其证据）。
 *
 * 治理边界：
 * - 入库资产停留在 candidate 快照 + parsed/indexed 状态，进入检索仍须走既有
 *   evaluate → approve → promote 门禁（不新增旁路）；
 * - sensitivity 默认 internal（可后续调级），principals 默认 [上传者]
 *   （与 knowledge-hub 上传表单缺省一致）；
 * - 治理文档（AGENTS.md/CLAUDE.md 等）经 restricted-blocklist 既有链路隔离，
 *   本桥接只接收普通业务文件文本。
 *
 * 三域归属：Industry Pack Layer（Enterprise Knowledge Pack）+ 文件域桥接。
 */
import { randomUUID } from "node:crypto"
import { prisma } from "@/lib/prisma"
import { createAuditEntry } from "@/lib/server/audit"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { logger } from "@/lib/logger"
import { getKnowledgeStore, ensureKnowledgeRestored, contentDigest } from "./route-shared"

/** 低于该长度的文本不建知识资产（噪声防护）。 */
const MIN_CONTENT_CHARS = 50

/** 媒体类分类不入文本知识库（图片/视频的多模态解析属于后续阶段）。 */
const MEDIA_CATEGORIES = new Set(["image", "video", "audio"])

export interface FileIngestParams {
  workspaceId: string
  fileId: string
  fileName: string
  mimeType: string
  fileCategory: string
  parseContent: string
  operatedBy: string
}

/** FileRecord.vectorIndexStatus 状态回写（失败静默，不阻断主流程）。 */
async function markVectorIndexStatus(
  fileId: string,
  status: "indexing" | "indexed" | "failed",
): Promise<void> {
  try {
    await prisma.fileRecord.update({ where: { id: fileId }, data: { vectorIndexStatus: status } })
  } catch (err) {
    logger.warn("[knowledge-file-bridge] vectorIndexStatus 回写失败", {
      fileId,
      status,
      reason: err instanceof Error ? err.message : "未知错误",
    })
  }
}

/**
 * 文件自动入库知识中心（fire-and-forget 安全：内部全量捕获，永不 throw）。
 * 由 uploadFile 在文本解析成功后以 void 调用，不阻塞上传响应。
 */
export async function ingestFileRecordToKnowledge(params: FileIngestParams): Promise<void> {
  const { workspaceId, fileId, fileName, mimeType, fileCategory, parseContent, operatedBy } = params
  const sourceRef = `file:${fileId}`
  try {
    if (MEDIA_CATEGORIES.has(fileCategory)) return
    if (parseContent.trim().length < MIN_CONTENT_CHARS) {
      logger.info("[knowledge-file-bridge] 内容过短，跳过入库", { fileId, fileName })
      return
    }

    await markVectorIndexStatus(fileId, "indexing")
    const store = getKnowledgeStore(workspaceId)
    await ensureKnowledgeRestored(workspaceId)

    const digest = contentDigest(parseContent)
    const existing = await prisma.knowledgeAssetVersion.findFirst({
      where: { sourceRef },
      select: { assetVersionId: true, contentDigest: true },
    })
    if (existing) {
      if (existing.contentDigest === digest) {
        await markVectorIndexStatus(fileId, "indexed")
        return
      }
      // 内容变更：文件重传会生成新 FileRecord（新 fileId → 新资产），旧资产保持不动。
      logger.info("[knowledge-file-bridge] 同源文件内容已变更，保持旧资产（重传走新记录）", { fileId })
      await markVectorIndexStatus(fileId, "indexed")
      return
    }

    const actorId = operatedBy || "system"
    const taskId = `task-filebridge-${fileId}`
    const workflowRunId = `wfr-filebridge-${fileId}`
    const auditTraceId = `trace-filebridge-${fileId}`

    const { asset } = await store.ingest(
      {
        taskId,
        workflowRunId,
        tenantId: workspaceId,
        actor: { type: "user", id: actorId, roles: ["member"] },
        auditTraceId,
        content: parseContent,
        asset: {
          kind: "document",
          source: "upload",
          sourceRef,
          contentDigest: digest,
          mimeType: mimeType || "application/octet-stream",
          title: fileName.slice(0, 240),
          businessDomain: "general",
          sensitivity: "internal",
          retentionPolicyId: "default-retention",
          metadata: { fileRecordId: fileId, fileCategory, bridge: "file-upload" },
        },
        accessPolicy: {
          aclVersion: "1.0.0",
          principals: [actorId],
        },
        ingestPolicy: {
          requestedBy: actorId,
          scanProfile: "standard",
          publishMode: "approval_required",
        },
      },
      { actorId, workflowRunId },
    )

    // 构建候选索引快照（含真实向量写入；promote 门禁不变）。
    await store.index(asset.assetId, {
      taskId,
      workflowRunId,
      tenantId: workspaceId,
      actorId,
      auditTraceId,
    })

    await markVectorIndexStatus(fileId, "indexed")
    await createAuditEntry({
      actor: actorId,
      action: AuditAction.KNOWLEDGE_FILE_INGESTED,
      targetType: "knowledge_asset",
      targetId: asset.assetId,
      riskLevel: "low",
      automationLevel: "L2",
      triggeredBy: "user",
      workspaceId,
      detail: `文件已自动入库知识中心: ${fileName}`,
      contextSnapshot: { fileId, sourceRef, assetId: asset.assetId },
    })
  } catch (err) {
    logger.warn("[knowledge-file-bridge] 自动入库失败（已降级，不影响文件可用性）", {
      fileId,
      fileName,
      reason: err instanceof Error ? err.message : "未知错误",
    })
    await markVectorIndexStatus(fileId, "failed")
  }
}

/**
 * 文件软删除联动：撤销其关联知识资产（fail-closed）。
 * 由 files/[id] DELETE 路由在软删除成功后调用；内部全量捕获。
 */
export async function revokeKnowledgeAssetForFile(
  workspaceId: string,
  fileId: string,
  actorId: string,
): Promise<void> {
  try {
    const sourceRef = `file:${fileId}`
    const version = await prisma.knowledgeAssetVersion.findFirst({
      where: { sourceRef },
      select: { assetId: true },
    })
    if (!version) return
    const store = getKnowledgeStore(workspaceId)
    await ensureKnowledgeRestored(workspaceId)
    const asset = store.getAsset(version.assetId, workspaceId)
    if (!asset || asset.status === "revoked") return
    await store.revoke(version.assetId, {
      tenantId: workspaceId,
      actorId: actorId || "system",
      workflowRunId: `wfr-filebridge-${fileId}`,
      auditTraceId: `trace-filebridge-revoke-${randomUUID()}`,
      taskId: `task-filebridge-${fileId}`,
    })
    logger.info("[knowledge-file-bridge] 文件删除已联动撤销知识资产", { fileId, assetId: version.assetId })
  } catch (err) {
    logger.warn("[knowledge-file-bridge] 删除联动撤销失败", {
      fileId,
      reason: err instanceof Error ? err.message : "未知错误",
    })
  }
}
