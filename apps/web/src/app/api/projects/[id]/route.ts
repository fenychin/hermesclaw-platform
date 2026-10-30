import { prisma } from "@/lib/prisma"
import { serializeProject, successResponse, errorResponse } from "@/lib/api-utils"
import { z } from "zod"
import { validateBody } from "@/lib/server/validators"
import { buildWorkspaceContext, requireWritable, ForbiddenError } from "@/lib/workspace"
import { patchProject, deleteProject, ProjectMutationError } from "@/lib/server/project-mutations"
import { assertProjectAccess } from "@/lib/server/project-access"
import { logger } from "@/lib/logger"

// P0-2（2026-10-29 审查修复）：status 收紧为枚举校验（此前自由 string，脏值可直接入库）；
// P1-5/P2-11：补 description / industryId 字段，与 ProjectCreateSchema 对齐
const ProjectPatchSchema = z.object({ name: z.string().optional(), type: z.string().optional(), status: z.enum(["active", "completed", "on-hold", "failed"]).optional(), owner: z.string().optional(), relatedClient: z.string().nullable().optional(), country: z.string().nullable().optional(), industryId: z.string().max(64).nullable().optional(), description: z.string().max(2000).nullable().optional(), productLine: z.string().nullable().optional(), activeAgents: z.array(z.string()).optional(), riskPoints: z.array(z.string()).optional(), nextActions: z.array(z.string()).optional(), tags: z.array(z.string()).optional() })

function handleErr(e: unknown) { if (e instanceof ProjectMutationError) return errorResponse(e.message, e.httpStatus); if (e instanceof ForbiddenError) return errorResponse(e.message, 403); return errorResponse("服务器内部错误") }

/** 从 envelopeSnapshot 提取自动化等级和风险等级。
 *  snapshot 缺失时返回 null——不捏造默认值，前端自行处理"未知"展示。 */
interface WorkflowRunBrief {
  id: string
  runId: string
  status: string
  mode: string
  triggerType: string
  triggeredBy: string
  envelopeSnapshot: unknown
  createdAt: Date
  startedAt: Date | null
  completedAt: Date | null
  durationMs: number | null
  errorMessage: string | null
  _count: { steps: number } | null
}

/** 记忆摘要所需字段最小面 */
interface MemoryBrief {
  id: string
  content: string
  summary: string
  type: string
  tags: string
  version: number
  updatedAt: Date
}

function extractRiskMeta(run: WorkflowRunBrief): { automationLevel: string | null; riskLevel: string | null } {
  try {
    const snapshot = typeof run.envelopeSnapshot === "string"
      ? JSON.parse(run.envelopeSnapshot)
      : run.envelopeSnapshot
    if (snapshot?.automationLevel) {
      return {
        automationLevel: snapshot.automationLevel,
        riskLevel: snapshot.riskLevel ?? null,
      }
    }
  } catch {}
  return { automationLevel: null, riskLevel: null }
}

export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const ctx = await buildWorkspaceContext(request); const { id } = await params
    // 2026-10-15 项目多用户协作：项目成员门禁（非成员 404 防枚举，管理员豁免）
    const project = await assertProjectAccess(ctx, id, "VIEWER")
    if (project instanceof Response) return project

    // 并行获取：中期记忆 + 关联工作流运行
    const [memories, workflowRuns] = await Promise.all([
      prisma.memory.findMany({
        where: { workspaceId: ctx.workspaceId, projectId: id, status: "active" },
        orderBy: { updatedAt: "desc" },
        take: 5,
        select: { id: true, content: true, summary: true, type: true, tags: true, version: true, updatedAt: true },
      }),
      prisma.workflowRun.findMany({
        // P2 兜底查询收窄（第三波 2026-07-20）：移除 OR 三条件兜底
        //   - 原 OR 含 JSON 路径扫描 + input LIKE 模糊匹配，性能差且有误匹配风险
        //   - 前置条件：用户需运行 backfill-workflow-run-project-id.ts --apply 回填历史数据
        where: { workspaceId: ctx.workspaceId, projectId: id },
        orderBy: { createdAt: "desc" },
        take: 10,
        select: {
          id: true, runId: true, status: true, mode: true,
          triggeredBy: true, triggerType: true,
          envelopeSnapshot: true,
          createdAt: true, startedAt: true, completedAt: true,
          durationMs: true, errorMessage: true,
          _count: { select: { steps: true } },
        },
      }),
    ]).catch((err) => {
      logger.error("GET /api/projects/[id]: 聚合查询失败", { error: err instanceof Error ? err.message : "未知" })
      return [[], []] as [MemoryBrief[], WorkflowRunBrief[]]
    })

    // 格式化 workflowRuns 摘要
    const runsBrief = workflowRuns.map((r: WorkflowRunBrief) => {
      const { automationLevel, riskLevel } = extractRiskMeta(r)
      return {
        id: r.id,
        runId: r.runId,
        status: r.status,
        mode: r.mode,
        triggerType: r.triggerType,
        triggeredBy: r.triggeredBy,
        automationLevel,
        riskLevel,
        stepCount: r._count?.steps ?? 0,
        createdAt: r.createdAt.toISOString(),
        startedAt: r.startedAt?.toISOString() ?? null,
        completedAt: r.completedAt?.toISOString() ?? null,
        durationMs: r.durationMs,
        errorMessage: r.errorMessage,
      }
    })

    // 格式化 memories
    const memoriesBrief = memories.map((m: MemoryBrief) => ({
      id: m.id,
      content: m.content,
      summary: m.summary,
      type: m.type,
      tags: (() => { try { return typeof m.tags === "string" ? JSON.parse(m.tags) : (m.tags || []) } catch { return [] } })(),
      version: m.version,
      updatedAt: m.updatedAt.toISOString(),
    }))

    return successResponse({ project: serializeProject(project), memories: memoriesBrief, workflowRuns: runsBrief })
  } catch (err) {
    logger.error("GET /api/projects/[id]: 失败", { error: err instanceof Error ? err.message : "未知" })
    return errorResponse("服务器内部错误")
  }
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const ctx = await buildWorkspaceContext(request); requireWritable(ctx.role); const { id } = await params
    const parsed = validateBody(await request.json(), ProjectPatchSchema); if (parsed instanceof Response) return parsed
    // 2026-10-15：项目元数据变更 = 群主权限（workspace 管理员豁免由门禁内部处理）
    const access = await assertProjectAccess(ctx, id, "OWNER")
    if (access instanceof Response) return access
    return successResponse({ project: serializeProject(await patchProject(id, ctx.workspaceId, parsed)) })
  } catch (e) { return handleErr(e) }
}

export async function DELETE(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const ctx = await buildWorkspaceContext(request); requireWritable(ctx.role); const { id } = await params
    // 2026-10-15：删除项目 = 群主权限（workspace 管理员豁免由门禁内部处理）
    const access = await assertProjectAccess(ctx, id, "OWNER")
    if (access instanceof Response) return access
    return successResponse(await deleteProject(id, ctx.workspaceId))
  } catch (e) { return handleErr(e) }
}
