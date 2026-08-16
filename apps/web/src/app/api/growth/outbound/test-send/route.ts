import { withRBAC } from "@/lib/server/api-handler"
import { sendTestEmail, type EmailSender } from "@/lib/server/growth/outreach-service"

/**
 * 测试邮件发送（受控）。生产走 executeOpenClawGateway；
 * 开发环境（未配置 OPENCLAW_GATEWAY_BASE_URL）返回 SIMULATED 回执，
 * 通过 response.simulated=true 标记（ADR-001 D6：投影层标记，不进契约枚举）。
 */
function resolveEmailSender(): EmailSender {
  if (process.env.OPENCLAW_GATEWAY_BASE_URL) {
    // 生产：真实 OpenClaw Gateway email.send（CC-12/CC-14 验收）
    throw new Error("真实 Gateway 发送在 CC-12 接通；CC-4 开发环境用 SIMULATED 回执")
  }
  return async (input) => ({
    receiptId: `receipt-${crypto.randomUUID()}`,
    taskId: input.idempotencyKey,
    workflowRunId: input.workflowRunId,
    connectorId: "email.send",
    idempotencyKey: input.idempotencyKey,
    outcome: "success",
    executedAt: new Date().toISOString(),
    response: { simulated: true, to: input.to, subject: input.subject },
    version: "1.0.0",
  })
}

export const POST = withRBAC(async (req: Request, ctx: any) => {
  const body = await req.json()
  const receipt = await sendTestEmail(
    ctx.workspaceId,
    ctx.userId || "system",
    {
      draftId: body.draftId,
      approvalCheckpointId: body.approvalCheckpointId,
      to: body.to,
      workflowRunId: body.workflowRunId,
      idempotencyKey: body.idempotencyKey ?? `idem-test-${crypto.randomUUID()}`,
    },
    resolveEmailSender(),
  )
  return Response.json({ success: true, data: { receipt } })
}, "MEMBER")
