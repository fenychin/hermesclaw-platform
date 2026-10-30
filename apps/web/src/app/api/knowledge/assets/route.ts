/**
 * POST /api/knowledge/assets —— 登记知识资产（KB-1）
 *
 * 支持两种输入：
 * - multipart/form-data：file 字段上传文件（文本/PDF/Word/图像/视频），其余字段用 form 字段。
 *   本地落地：<repo>/apps/web/uploads/<tenantId>/<assetVersionId>-<filename>。
 *   - 文本/PDF/Word/JSON 等可解析文件：抽文本作为 content。
 *   - 图像/视频：content 为占位描述，metadata 携带 storageKey/filename/size/mimeType，
 *     后续 OCR/转写走 ingest 任务（KB-6 接入）。
 * - application/json：content 内嵌文本（KB-1 原始路径）
 * 解析后走同一 ingest 逻辑，审计入 AuditLog。
 */
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { buildWorkspaceContext, requireWritable, ForbiddenError, UnauthorizedError } from "@/lib/workspace"
import { actorFromSession } from "@/lib/server/audit"
import { extractFileTextPageAware } from "@/lib/server/extract-file-text"
import { contentDigest, getKnowledgeStore, ensureKnowledgeRestored } from "@/lib/server/knowledge/route-shared"
import { KnowledgeDocTypeSchema, KNOWLEDGE_DOC_META_SCHEMAS } from "@orrix/agent-os/event-contracts"

// ============================================================
// 本地上传目录（知识资产二进制落地；后续可平滑切换至对象存储）
// ============================================================
const UPLOAD_ROOT = path.resolve(process.cwd(), "apps/web/uploads/knowledge")

/** 限制单文件体积（默认 25MB，与生产 NEXTCLOUD/对象存储实践对齐）。 */
const MAX_FILE_BYTES = 25 * 1024 * 1024

function isPdf(mimeType: string): boolean {
  return mimeType === "application/pdf"
}

function sanitizeFilename(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, "_").slice(0, 180) || "unnamed"
}

export async function GET(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request)
    await ensureKnowledgeRestored(ctx.workspaceId)
    const store = getKnowledgeStore(ctx.workspaceId)

    // 过滤参数（query/status/kind/limit/offset）。非法值回退为无过滤，保持 API 容错。
    const url = new URL(request.url)
    const q = url.searchParams.get("query") ?? undefined
    const statusRaw = url.searchParams.get("status") ?? undefined
    const kindRaw = url.searchParams.get("kind") ?? undefined
    const limitRaw = Number(url.searchParams.get("limit") ?? "")
    const offsetRaw = Number(url.searchParams.get("offset") ?? "")

    const result = store.listAssetsFiltered(ctx.workspaceId, {
      query: q,
      status: statusRaw ? (statusRaw as "draft" | "approved" | "active" | "deprecated" | "failed" | "revoked" | "parsed" | "indexed" | "quarantined" | "evaluated" | "scanning") : undefined,
      kind: kindRaw ? (kindRaw as "video" | "image" | "document" | "audio" | "brand_design_system" | "design_tokens" | "brand_component_doc") : undefined,
      limit: Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : undefined,
      offset: Number.isFinite(offsetRaw) && offsetRaw >= 0 ? offsetRaw : undefined,
    })
    return successResponse({
      assets: result.items.map((a) => store.serializeAsset(a)),
      total: result.total,
      limit: Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : 50,
      offset: Number.isFinite(offsetRaw) && offsetRaw >= 0 ? offsetRaw : 0,
    })
  } catch (error) {
    if (error instanceof ForbiddenError) return errorResponse(error.message, 403)
    if (error instanceof UnauthorizedError) return errorResponse(error.message, 401)
    logger.error("GET /api/knowledge/assets 失败", { error: error instanceof Error ? error.message : "未知错误" })
    return errorResponse("服务器内部错误")
  }
}

/**
 * 解析 multipart 文件：本地落盘 + 页感知文本抽取（P2）。
 *
 * - PDF：pdf-parse 逐页抽取（pageTexts 驱动 page locator，底稿溯源定位到真实页码）；
 * - DOCX/XLSX/纯文本：真实解析（此前 DOCX 无抽取能力，内容为空直接被拒）；
 * - 图像/视频：占位 content，OCR/转写走后续流水线。
 * 返回的 metadata 包含 storageKey/filename/size/mimeType/extraction。
 */
async function handleMultipartFile(
  file: File,
  tenantId: string,
  assetVersionId: string,
): Promise<{
  content: string
  mimeType: string
  metadata: Record<string, unknown>
  pageTexts?: Array<{ page: number; text: string }>
}> {
  if (file.size > MAX_FILE_BYTES) {
    throw new Error(`FILE_TOO_LARGE: ${file.size} > ${MAX_FILE_BYTES}`)
  }
  const mimeType = file.type || "application/octet-stream"
  const safeName = sanitizeFilename(file.name || "unnamed")
  const relPath = path.join(tenantId, `${assetVersionId}-${safeName}`)
  const absPath = path.join(UPLOAD_ROOT, relPath)
  await mkdir(path.dirname(absPath), { recursive: true })

  const buf = Buffer.from(await file.arrayBuffer())
  await writeFile(absPath, buf)

  let content = ""
  let pageTexts: Array<{ page: number; text: string }> | undefined
  let extraction: "page_aware" | "media_placeholder" | "binary_only" = "binary_only"
  if (
    isPdf(mimeType) ||
    mimeType === "application/vnd.openxmlformats-officedocument.wordprocessingml.document" ||
    mimeType === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" ||
    mimeType.startsWith("text/") ||
    mimeType === "application/json" ||
    mimeType === "application/xml"
  ) {
    const r = await extractFileTextPageAware(buf, mimeType, safeName)
    if (r.ok && r.content?.trim()) {
      content = r.content
      pageTexts = r.pageTexts
      extraction = "page_aware"
    } else if (r.note) {
      logger.warn("[knowledge-assets] 文件解析未产出内容", { fileName: safeName, note: r.note })
    }
  }
  if (!content) {
    if (mimeType.startsWith("image/")) {
      content = `[IMAGE_PLACEHOLDER] ${safeName}（${mimeType}）；OCR/视觉描述待后续流水线。`
    } else if (mimeType.startsWith("video/") || mimeType.startsWith("audio/")) {
      content = `[MEDIA_PLACEHOLDER] ${safeName}（${mimeType}）；转写/关键帧提取待后续流水线。`
    }
  }

  return {
    content,
    mimeType,
    metadata: {
      storageKey: relPath.split(path.sep).join("/"),
      storageRoot: "local",
      fileName: safeName,
      size: file.size,
      mimeType,
      extraction,
    },
    pageTexts,
  }
}

/** 从请求解析 upload 字段（multipart 或 json），返回统一结构。 */
async function parseAssetInput(
  request: Request,
  tenantId: string,
  assetVersionId: string,
): Promise<Record<string, unknown>> {
  const contentType = request.headers.get("content-type") ?? ""
  if (contentType.includes("multipart/form-data")) {
    const form = await request.formData()
    const file = form.get("file")
    let content = ""
    let mimeType = "text/plain"
    let title = "未命名资产"
    let pageTexts: Array<{ page: number; text: string }> | undefined
    const fileMetadata: Record<string, unknown> = {}
    if (file && file instanceof File) {
      const r = await handleMultipartFile(file, tenantId, assetVersionId)
      content = r.content
      mimeType = r.mimeType
      title = file.name || title
      pageTexts = r.pageTexts
      Object.assign(fileMetadata, r.metadata)
    }
    // 业务元数据（图像用途/版权/视频时长/品牌 owner 等）合并进 metadata
    const rawMeta = form.get("metadata")
    let businessMetadata: Record<string, unknown> = {}
    if (typeof rawMeta === "string" && rawMeta.trim()) {
      try {
        const parsed = JSON.parse(rawMeta)
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          businessMetadata = parsed as Record<string, unknown>
        }
      } catch {
        // 忽略非法 JSON；仍允许落盘
      }
    }
    // P4 领域文档类型：docType + 类型化元数据 docMeta（合同/会议纪要/底稿）
    const docTypeRaw = form.get("docType")
    const docMetaRaw = form.get("docMeta")
    if (typeof docTypeRaw === "string" && docTypeRaw.trim()) {
      businessMetadata.docType = docTypeRaw.trim()
    }
    if (typeof docMetaRaw === "string" && docMetaRaw.trim()) {
      try {
        const parsed = JSON.parse(docMetaRaw)
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          businessMetadata.docMeta = parsed
        }
      } catch {
        // 忽略非法 JSON
      }
    }
    const out: Record<string, unknown> = {
      content,
      mimeType,
      title: form.get("title") ? String(form.get("title")) : title,
      kind: form.get("kind") ? String(form.get("kind")) : "document",
      businessDomain: form.get("businessDomain") ? String(form.get("businessDomain")) : "general",
      sensitivity: form.get("sensitivity") ? String(form.get("sensitivity")) : "internal",
      retentionPolicyId: form.get("retentionPolicyId") ? String(form.get("retentionPolicyId")) : "default-retention",
      aclVersion: form.get("aclVersion") ? String(form.get("aclVersion")) : "1.0.0",
      scanProfile: form.get("scanProfile") ? String(form.get("scanProfile")) : "standard",
      publishMode: form.get("publishMode") ? String(form.get("publishMode")) : "approval_required",
    }
    const principalsRaw = form.get("principals")
    if (principalsRaw) {
      out.principals = String(principalsRaw).split(",").map((s) => s.trim()).filter(Boolean)
    }
    if (Object.keys(fileMetadata).length > 0 || Object.keys(businessMetadata).length > 0) {
      out.metadata = { ...fileMetadata, ...businessMetadata }
      if (fileMetadata.storageKey) {
        out.sourceRef = fileMetadata.storageKey
      }
    }
    if (pageTexts && pageTexts.length > 0) {
      out.pageTexts = pageTexts
    }
    return out
  }
  return (await request.json()) as Record<string, unknown>
}

export async function POST(request: Request) {
  try {
    const ctx = await buildWorkspaceContext(request)
    requireWritable(ctx.role)
    const actor = await actorFromSession()

    const tenantId = ctx.workspaceId
    const taskId = `kb1-ingest-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    // 用稳定 ID 命名落盘文件，避免不同请求间冲突（同一请求失败时重试会变更 ID —— 接受）。
    const provisionalAssetVersionId = `av-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`

    let body: Record<string, unknown>
    try {
      body = await parseAssetInput(request, tenantId, provisionalAssetVersionId)
    } catch (e) {
      if (e instanceof Error && e.message.startsWith("FILE_TOO_LARGE")) {
        return errorResponse(`文件超过 ${MAX_FILE_BYTES / 1024 / 1024}MB 上限`, 413)
      }
      throw e
    }
    const content = typeof body.content === "string" ? body.content : ""
    if (!content.trim()) {
      return errorResponse("知识内容不能为空", 400)
    }

    // P4 领域文档类型校验：docType 合法 + docMeta 按类型 schema 校验（非法拒绝，fail-closed）
    const mergedMetadata = (body.metadata as Record<string, unknown> | undefined) ?? {}
    const docTypeRaw = typeof mergedMetadata.docType === "string" ? mergedMetadata.docType : undefined
    if (docTypeRaw !== undefined) {
      const parsedDocType = KnowledgeDocTypeSchema.safeParse(docTypeRaw)
      if (!parsedDocType.success) {
        return errorResponse(`docType 非法（允许：general/contract/meeting_minutes/working_paper）`, 400)
      }
      const metaSchema = KNOWLEDGE_DOC_META_SCHEMAS[parsedDocType.data]
      if (metaSchema && mergedMetadata.docMeta !== undefined) {
        const parsedMeta = metaSchema.safeParse(mergedMetadata.docMeta)
        if (!parsedMeta.success) {
          return errorResponse("docMeta 不符合该 docType 的结构化 schema", 400)
        }
      }
    }

    const store = getKnowledgeStore(ctx.workspaceId)
    await ensureKnowledgeRestored(ctx.workspaceId)
    const workflowRunId = typeof body.workflowRunId === "string" ? body.workflowRunId : "kb1-direct"
    const auditTraceId = typeof body.auditTraceId === "string" ? body.auditTraceId : `trace-${taskId}`

    const { asset, version } = await store.ingest(
      {
        taskId,
        workflowRunId,
        tenantId,
        actor: { type: "user", id: actor, roles: [String(ctx.role)] },
        auditTraceId,
        content,
        pageTexts: Array.isArray(body.pageTexts)
          ? (body.pageTexts as Array<{ page: number; text: string }>)
          : undefined,
        asset: {
          kind: (body.kind as "document") ?? "document",
          source: "upload",
          sourceRef: typeof body.sourceRef === "string" ? body.sourceRef : undefined,
          contentDigest: contentDigest(content),
          mimeType: typeof body.mimeType === "string" ? body.mimeType : "text/plain",
          title: typeof body.title === "string" ? body.title : "未命名资产",
          businessDomain: typeof body.businessDomain === "string" ? body.businessDomain : "general",
          sensitivity: (body.sensitivity as "internal") ?? "internal",
          retentionPolicyId: typeof body.retentionPolicyId === "string" ? body.retentionPolicyId : "default-retention",
          metadata: (body.metadata as Record<string, unknown> | undefined) ?? {},
        },
        accessPolicy: {
          aclVersion: typeof body.aclVersion === "string" ? body.aclVersion : "1.0.0",
          principals:
            Array.isArray(body.principals) && body.principals.length > 0
              ? (body.principals as string[])
              : [actor],
        },
        ingestPolicy: {
          requestedBy: actor,
          scanProfile: (body.scanProfile as "standard") ?? "standard",
          publishMode: (body.publishMode as "approval_required") ?? "approval_required",
        },
      },
      { actorId: actor, workflowRunId },
    )

    return successResponse(
      {
        assetId: asset.assetId,
        assetVersionId: version.assetVersionId,
        status: asset.status,
        sensitivity: asset.sensitivity,
        contentDigest: version.contentDigest,
        riskFlags: version.riskFlags,
        tenantId: asset.tenantId,
        auditTraceId,
        sourceRef: version.sourceRef ?? null,
      },
      201,
    )
  } catch (error) {
    if (error instanceof ForbiddenError) return errorResponse(error.message, 403)
    logger.error("POST /api/knowledge/assets 失败", { error: error instanceof Error ? error.message : "未知错误" })
    return errorResponse("服务器内部错误")
  }
}
