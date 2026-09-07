/**
 * /api/hermes/sessions —— Hermes 会话门面路由（M11.2 #8.1）
 *
 * 当前实现：转发到 /api/sessions POST，避免双写分裂（CLAUDE.md §9 开发顺序约束）。
 * 真实路径在 /api/sessions/route.ts：
 *   - OrchestrationSession 是 MVP 唯一权威 Session 实现
 *   - HermesCognitiveSession / OpenClawDeliverySession / WorkflowSession 是 M4 预留
 *
 * ## 设计约束
 *
 * - 不重复 Session 创建逻辑，仅做参数映射 + source=hermes 标注
 * - 调用方应继续使用 /api/sessions 直连（已稳定），本路由面向"业务命名空间"门面
 * - GET 列表：聚合当前 workspace 的 OrchestrationSession，附 M11.2 字段透传
 *
 * ## M12 议题
 *
 * - 新增 /api/hermes/sessions/:id 详情接口
 * - 接入 HermesCognitiveSession 视图（多表融合）
 */
import { NextResponse } from "next/server"
import { buildWorkspaceContext } from "@/lib/workspace"
import { prisma } from "@/lib/prisma"
import { z } from "zod"
import crypto from "crypto"

export const dynamic = "force-dynamic"
export const runtime = "nodejs"

const CreateSchema = z.object({
  agentId: z.string().min(1),
  goal: z.string().optional(),
  subAgentIds: z.array(z.string()).optional(),
  mode: z.enum(["sequential", "parallel", "conditional", "human-in-loop"]).optional(),
  source: z.string().default("hermes"),
})

const ListSchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
})

/**
 * POST /api/hermes/sessions
 *
 * 直接代理到 prisma.orchestrationSession.create（与 /api/sessions 同源），
 * 区别仅在于 source 字段标记为 "hermes"，便于后续按调用方溯源。
 */
export async function POST(request: Request): Promise<NextResponse> {
  try {
    const ctx = await buildWorkspaceContext(request)
    let body: unknown
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ success: false, error: "request body 必须是合法 JSON" }, { status: 400 })
    }
    const parsed = CreateSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json(
        { success: false, error: "字段校验失败", issues: parsed.error.issues },
        { status: 400 },
      )
    }
    const input = parsed.data
    const agent = await prisma.agent.findUnique({
      where: { id: input.agentId },
      select: { industryId: true },
    })
    const industryId = agent?.industryId ?? ctx.industryId ?? undefined
    const sessionId = crypto.randomUUID()
    const goal = input.goal && input.goal.trim().length > 0
      ? input.goal.trim()
      : `Hermes session for industry ${industryId ?? "default"}`

    const record = await prisma.orchestrationSession.create({
      data: {
        sessionId,
        workspaceId: ctx.workspaceId,
        workflowRunId: `wfrun-hermes-${sessionId}`,
        orchestratorAgentId: input.agentId,
        subAgentIds: JSON.stringify(input.subAgentIds ?? []),
        mode: input.mode ?? "sequential",
        status: "initializing",
        goal,
        inputContext: {
          ...(industryId ? { industryId } : {}),
          createdBy: ctx.userId ?? "anonymous",
          source: "/api/hermes/sessions POST",
          requestedSource: input.source,
        },
        createdBy: ctx.userId ?? "anonymous",
      },
      select: {
        sessionId: true,
        workspaceId: true,
        orchestratorAgentId: true,
        subAgentIds: true,
        mode: true,
        goal: true,
        status: true,
        createdAt: true,
      },
    })

    return NextResponse.json({
      success: true,
      data: {
        ...record,
        subAgentIds: JSON.parse(record.subAgentIds) as string[],
        industryId,
        createdAt: record.createdAt.toISOString(),
        facade: "hermes-sessions",
      },
    })
  } catch (err) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : "Internal Server Error" },
      { status: 500 },
    )
  }
}

/**
 * GET /api/hermes/sessions
 *
 * 列出当前 workspace 最近的 OrchestrationSession（Hermes 门面视图）。
 * 注：当前实现与 /api/sessions GET 等价；M12 将扩展为多表融合。
 * 关键修复：workspaceId 必须来自 ctx（会话上下文），禁止使用请求参数的 workspaceId
 */
export async function GET(request: Request): Promise<NextResponse> {
  const ctx = await buildWorkspaceContext(request)
  const url = new URL(request.url)
  const parsed = ListSchema.safeParse({
    limit: url.searchParams.get("limit") ?? "20",
  })
  if (!parsed.success) {
    return NextResponse.json(
      { success: false, error: "limit 参数非法", issues: parsed.error.issues },
      { status: 400 },
    )
  }
  const { limit } = parsed.data
  try {
    const sessions = await prisma.orchestrationSession.findMany({
      where: { workspaceId: ctx.workspaceId },
      orderBy: { createdAt: "desc" },
      take: limit,
      select: {
        sessionId: true,
        workspaceId: true,
        orchestratorAgentId: true,
        subAgentIds: true,
        mode: true,
        goal: true,
        status: true,
        createdAt: true,
      },
    })
    return NextResponse.json({
      success: true,
      data: {
        workspaceId: ctx.workspaceId,
        sessions: sessions.map((s) => ({
          ...s,
          subAgentIds: JSON.parse(s.subAgentIds) as string[],
          createdAt: s.createdAt.toISOString(),
        })),
        facade: "hermes-sessions",
      },
    })
  } catch (err) {
    return NextResponse.json(
      { success: false, error: err instanceof Error ? err.message : "Internal Server Error" },
      { status: 500 },
    )
  }
}