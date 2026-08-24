/**
 * POST /api/agents/wizard-create/callback
 *
 * B20 修复（2026-07-19，审查报告 §六 P2-B20）：
 *   agent-wizard-service.ts 中 TaskEnvelope.callbackTarget 指向本路由，
 *   用于接收 OpenClaw 执行 wizard 任务的异步回执。
 *
 * 三域归属：Hermes（控制面 / OpenClaw 回调入口）
 * 鉴权：INTERNAL_API_TOKEN 头（Authorization: Bearer <token>）
 *   仅服务到服务通信；不是浏览器公开 API，禁止前端调用。
 *
 * 职责：
 *   1. 校验 Authorization Bearer token（INTERNAL_API_TOKEN）
 *   2. Zod 校验请求体（taskId + workflowRunId + status + 可选 output/error）
 *   3. 校验 workflowRunId 对应的 WorkflowRun 存在（与 wizard-service 创建的 runId 一致）
 *   4. 写入 ExecutionEvent（run.completed / run.failed）— §3.5 四层日志链
 *   5. 更新 WorkflowRun.status / completedAt / durationMs / outputContext / errorMessage
 *   6. 写入 AuditLog（traceId 关联，B5 修复派生字段）
 *   7. 返回 { received: true, workflowRunId, status }
 *
 * 不在本路由处理：
 *   - ActionReceipt 持久化（由 /api/internal/openclaw/action-receipts 专用通道处理）
 *   - ExecutionSummary 生成（由终态事件触发的 projection 服务处理）
 *   - Agent 业务状态变更（由 Agent 状态机独立处理）
 */
import type { NextRequest } from "next/server"
import { NextResponse } from "next/server"
import { z } from "zod"
import { Prisma } from "@/generated/prisma-v3/client"
import { prisma } from "@/lib/prisma"
import { checkInternalToken } from "@/lib/server/internal-auth"
import { writeAuditLog } from "@/lib/server/audit"
import { writeAgentLog } from "@/lib/server/agent-log"
import { logger } from "@/lib/logger"
import { AuditAction } from "@orrix/agent-os/event-contracts"

export const dynamic = "force-dynamic"

const WizardCallbackSchema = z.object({
  /** TaskEnvelope.taskId（与 wizard-service 生成的 taskId 一致） */
  taskId: z.string().min(1),
  /** TaskEnvelope.workflowRunId（与 wizard-service 创建的 WorkflowRun.runId 一致） */
  workflowRunId: z.string().min(1),
  /** 工作空间 ID（用于多租户隔离校验） */
  workspaceId: z.string().min(1),
  /** 执行结果状态：completed | failed | cancelled */
  status: z.enum(["completed", "failed", "cancelled"]),
  /** 执行输出（success 时填充） */
  output: z.record(z.string(), z.unknown()).optional(),
  /** 错误信息（failed/cancelled 时填充） */
  error: z.string().optional(),
  /** 执行耗时（毫秒） */
  durationMs: z.number().int().nonnegative().optional(),
  /** 顶层 traceId（§3.5 四层日志链关联，B5 修复要求） */
  traceId: z.string().optional(),
  /** 关联 agentId（可选，便于审计定位） */
  agentId: z.string().optional(),
})

type WizardCallbackPayload = z.infer<typeof WizardCallbackSchema>

export async function POST(request: NextRequest) {
  // 1. 鉴权：内部服务 token
  if (!checkInternalToken(request)) {
    return NextResponse.json(
      {
        success: false,
        error: "UNAUTHORIZED",
        message: "INTERNAL_API_TOKEN 不匹配",
      },
      { status: 401 },
    )
  }

  // 2. 解析 JSON
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json(
      { success: false, error: "INVALID_JSON", message: "请求体不是合法 JSON" },
      { status: 400 },
    )
  }

  // 3. Zod 校验
  const parsed = WizardCallbackSchema.safeParse(body)
  if (!parsed.success) {
    return NextResponse.json(
      {
        success: false,
        error: "VALIDATION_FAILED",
        message: "请求体校验失败",
        issues: parsed.error.issues.map((i) => ({
          path: i.path.join("."),
          message: i.message,
        })),
      },
      { status: 400 },
    )
  }

  const payload: WizardCallbackPayload = parsed.data
  const traceId =
    payload.traceId ?? `trace-wizard-callback-${payload.taskId}-${Date.now()}`

  try {
    // 4. 校验 WorkflowRun 存在且与 workspaceId 一致
    const workflowRun = await prisma.workflowRun.findFirst({
      where: {
        runId: payload.workflowRunId,
        workspaceId: payload.workspaceId,
      },
      select: {
        id: true,
        runId: true,
        workspaceId: true,
        agentId: true,
        status: true,
      },
    })

    if (!workflowRun) {
      await writeAuditLog({
        actor: "openclaw-internal",
        action: "agent.wizard.callback.rejected",
        targetType: "workflow_run",
        targetId: payload.workflowRunId,
        detail: `WorkflowRun 不存在或 workspace 不匹配: taskId=${payload.taskId}, runId=${payload.workflowRunId}`,
        riskLevel: "high",
        workspaceId: payload.workspaceId,
        traceId,
      }).catch(() => {})

      return NextResponse.json(
        {
          success: false,
          error: "WORKFLOW_RUN_NOT_FOUND",
          message: "WorkflowRun 不存在或 workspace 不匹配",
        },
        { status: 404 },
      )
    }

    // 5. 写入 ExecutionEvent（run.completed / run.failed / run.cancelled）
    const eventId = `evt-wizard-cb-${payload.taskId}-${Date.now()}`
    const now = new Date()
    const eventType = `run.${payload.status}`
    const eventStatus =
      payload.status === "completed"
        ? "completed"
        : payload.status === "failed"
          ? "failed"
          : "cancelled"

    const eventPayload: Prisma.InputJsonValue = {
      source: "wizard-callback",
      output: (payload.output ?? null) as Prisma.InputJsonValue,
      error: payload.error ?? null,
      durationMs: payload.durationMs ?? null,
      agentId: payload.agentId ?? workflowRun.agentId ?? null,
    }

    await prisma.executionEvent.create({
      data: {
        eventId,
        taskId: payload.taskId,
        workflowRunId: payload.workflowRunId,
        runtimeId: "openclaw-wizard",
        eventType,
        status: eventStatus,
        timestamp: now,
        payload: eventPayload,
        version: "1.0.0",
        workspaceId: payload.workspaceId,
      },
    })

    // 6. 更新 WorkflowRun 状态
    const outputContextValue: Prisma.NullableJsonNullValueInput | Prisma.InputJsonValue =
      payload.output
        ? (payload.output as Prisma.InputJsonValue)
        : Prisma.JsonNull

    await prisma.workflowRun.update({
      where: { runId: payload.workflowRunId },
      data: {
        status: eventStatus,
        completedAt: now,
        durationMs: payload.durationMs ?? null,
        outputContext: outputContextValue,
        errorMessage: payload.error ?? undefined,
      },
    })

    // 7. 写入 AgentLog（关联 traceId，B5 修复要求）
    const agentIdForLog = payload.agentId ?? workflowRun.agentId
    if (agentIdForLog) {
      await writeAgentLog({
        workspaceId: payload.workspaceId,
        agentId: agentIdForLog,
        source: "agent",
        taskName: `wizard-callback (${eventType})`,
        status: eventStatus,
        detail:
          payload.status === "completed"
            ? `Wizard 任务执行完成（taskId=${payload.taskId}）`
            : `Wizard 任务执行${payload.status === "failed" ? "失败" : "已取消"}: ${payload.error ?? "无详细错误信息"}（taskId=${payload.taskId}）`,
        duration: payload.durationMs ? `${payload.durationMs}ms` : "—",
        riskLevel:
          payload.status === "completed"
            ? "low"
            : payload.status === "failed"
              ? "high"
              : "medium",
        traceId,
        workflowRunId: payload.workflowRunId,
      }).catch((err) => {
        // AgentLog 写入失败不阻塞主流程（fail-open，已写 ExecutionEvent 留痕）
        logger.warn(
          "POST /api/agents/wizard-create/callback: AgentLog 写入失败（fail-open）",
          {
            agentId: agentIdForLog,
            error: err instanceof Error ? err.message : "未知错误",
          },
        )
      })
    }

    // 8. 写入 AuditLog（关联 traceId）
    await writeAuditLog({
      actor: "openclaw-internal",
      action:
        payload.status === "completed"
          ? AuditAction.OPENCLAW_EVENT_INGESTED
          : "agent.wizard.callback.failed",
      targetType: "workflow_run",
      targetId: payload.workflowRunId,
      detail: `Wizard callback 接收: status=${payload.status}, taskId=${payload.taskId}, durationMs=${payload.durationMs ?? "N/A"}`,
      riskLevel:
        payload.status === "completed"
          ? "low"
          : payload.status === "failed"
            ? "high"
            : "medium",
      workspaceId: payload.workspaceId,
      workflowRunId: payload.workflowRunId,
      traceId,
    })

    return NextResponse.json(
      {
        success: true,
        received: true,
        workflowRunId: payload.workflowRunId,
        status: eventStatus,
        eventId,
      },
      { status: 200 },
    )
  } catch (error) {
    logger.error("POST /api/agents/wizard-create/callback: 处理失败", {
      error: error instanceof Error ? error.message : "未知错误",
      taskId: payload.taskId,
      workflowRunId: payload.workflowRunId,
    })

    // 失败也写一条审计日志（fail-open，避免丢日志）
    await writeAuditLog({
      actor: "openclaw-internal",
      action: "agent.wizard.callback.error",
      targetType: "workflow_run",
      targetId: payload.workflowRunId,
      detail: `Wizard callback 处理异常: ${error instanceof Error ? error.message : "未知错误"}`,
      riskLevel: "high",
      workspaceId: payload.workspaceId,
      traceId,
    }).catch(() => {})

    return NextResponse.json(
      {
        success: false,
        error: "INTERNAL_ERROR",
        message: "服务端内部错误",
      },
      { status: 500 },
    )
  }
}
