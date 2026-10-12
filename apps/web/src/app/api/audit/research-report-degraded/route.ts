/**
 * POST /api/audit/research-report-degraded —— 接收 V2 研究报告 marker 命中但 schema
 * 失败事件，写 AuditLog（research.report.presentation.degraded）。
 *
 * 设计动机（PR-1 任务清单）：
 *   - V2 解析失败**绝不**静默降级 —— 而"不静默"必须可治理追溯
 *   - 该 endpoint 与 PR-1 conversation-area.tsx 的 V2 marker 拦截块配对调用
 *   - 复用现有 audit.ts 写工具；不绕过 workspaceId / RBAC
 *   - 所有字段都要上限校验；detail 不允许 raw HTML
 */

import { NextResponse } from "next/server"
import { z } from "zod"
import { auth } from "@/lib/auth"
import { buildWorkspaceContext } from "@/lib/workspace"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { writeAuditLog } from "@/lib/server/audit"

const IssueSchema = z.object({
  path: z.string().min(1).max(256),
  message: z.string().min(1).max(500),
})

const RequestBodySchema = z.object({
  messageId: z.string().min(1).max(128),
  workspaceId: z.string().min(1).max(128),
  traceId: z.string().min(1).max(128).optional(),
  workflowRunId: z.string().min(1).max(128).optional(),
  reason: z.string().min(1).max(1000),
  rawMarkerPreview: z.string().max(4096).optional(),
  issues: z.array(IssueSchema).max(64).default([]),
  previewLength: z.number().int().min(0).max(1_000_000).optional(),
  schemaVersion: z.string().min(1).max(16).default("2.0"),
})

const SAFE_REASON = z
  .string()
  .max(1000)
  .refine((s) => !/<script\b/i.test(s) && !/\bon\w+\s*=/i.test(s), {
    message: "reason 禁止包含 raw HTML / 内联事件",
  })

export async function POST(request: Request) {
  try {
    const session = await auth()
    if (!session?.user) {
      return NextResponse.json(
        { success: false, error: "Unauthorized" },
        { status: 401 },
      )
    }
    const ctx = await buildWorkspaceContext(request)

    const raw = await request.json().catch(() => null)
    if (!raw || typeof raw !== "object") {
      return NextResponse.json(
        { success: false, error: "请求体无效" },
        { status: 400 },
      )
    }
    const parsed = RequestBodySchema.safeParse(raw)
    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: `参数校验失败: ${parsed.error.issues
            .map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`)
            .join("; ")}`,
        },
        { status: 400 },
      )
    }
    const input = parsed.data

    // 二次校验：调用方声明的 workspaceId 必须与 ctx 一致
    if (input.workspaceId !== ctx.workspaceId) {
      return NextResponse.json(
        { success: false, error: "workspace 隔离校验失败" },
        { status: 403 },
      )
    }

    const safeReason = SAFE_REASON.safeParse(input.reason)
    if (!safeReason.success) {
      return NextResponse.json(
        { success: false, error: safeReason.error.issues[0]?.message ?? "reason 不合法" },
        { status: 400 },
      )
    }

    await writeAuditLog({
      actor: ctx.userId || "anonymous",
      action: AuditAction.RESEARCH_REPORT_PRESENTATION_DEGRADED,
      targetType: "conversation_message",
      targetId: input.messageId,
      workspaceId: ctx.workspaceId,
      riskLevel: "low",
      traceId: input.traceId,
      workflowRunId: input.workflowRunId,
      detail: `V${input.schemaVersion.replace(".", "")} 研究报告展示降级：${safeReason.data}`,
      contextSnapshot: {
        schemaVersion: input.schemaVersion,
        messageId: input.messageId,
        issues: input.issues.slice(0, 10),
        rawMarkerPreview: input.rawMarkerPreview?.slice(0, 512),
        previewLength: input.previewLength ?? null,
      },
    })

    return NextResponse.json({ success: true })
  } catch (err) {
    return NextResponse.json(
      {
        success: false,
        error: err instanceof Error ? err.message : "审计写入失败",
      },
      { status: 500 },
    )
  }
}
