/**
 * 邮件服务 (Mail Service)
 * —— 开发环境 console.log 输出，生产环境通过 Resend/SendGrid 发送
 * —— Phase 2 新增
 */
import { randomUUID } from "crypto"
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { storeReceipt } from "@/lib/server/receipt-store"
import { writeAuditLog, actorFromSession } from "@/lib/server/audit"

export interface SendMailParams {
  to: string;
  subject: string;
  html: string;
  /** P0-10 修复：治理留痕字段（可选，向后兼容） */
  workspaceId?: string;
  traceId?: string;
  taskId?: string;
}

/**
 * 发送邮件结果。
 * - 生产环境真实发送：`{ success: true, mode: "live" }` 或 `{ success: false, mode: "live" }`
 * - 开发环境模拟发送：`{ success: true, mode: "dev-simulated" }`
 *
 * P1-2.4 修复：dev 分支显式标记 mode，避免下游误判邮件已真实发送。
 * mode 字段可选（向后兼容），下游仅读 success 仍可正常工作。
 */
export interface SendMailResult {
  success: boolean;
  /**
   * 发送模式：
   * - "live": 生产环境真实发送（Resend API）
   * - "dev-simulated": 开发环境模拟发送（仅 console.log，未真实投递）
   */
  mode?: "live" | "dev-simulated";
}

export async function sendMail(params: SendMailParams): Promise<SendMailResult> {
  const { to, subject, html, workspaceId, traceId, taskId } = params;

  // 生产环境：通过 Email Connector 发送
  if (process.env.NODE_ENV === "production") {
    // 使用项目中已有的 Email Connector 基础设施
    // 或接入 Resend / SendGrid
    if (process.env.RESEND_API_KEY) {
      try {
        const response = await fetch("https://api.resend.com/emails", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
          },
          body: JSON.stringify({
            from: process.env.RESEND_FROM_EMAIL || "noreply@hermesclaw.ai",
            to,
            subject,
            html,
          }),
        });

        if (!response.ok) {
          throw new Error(`Resend API error: ${response.statusText}`);
        }
        // P0-10 修复：补 Receipt + AuditLog + ExecutionEvent
        if (workspaceId) {
          const resolvedTraceId = traceId ?? `trace-mail-${randomUUID()}`
          const resolvedTaskId = taskId ?? `task-mail-${randomUUID()}`
          const receiptId = `rcpt-mail-${randomUUID()}`
          void storeReceipt({
            receiptId,
            taskId: resolvedTaskId,
            workflowRunId: resolvedTaskId,
            connectorId: "email.resend",
            idempotencyKey: `idem-mail-${resolvedTraceId}`,
            outcome: "success",
            executedAt: new Date().toISOString(),
            response: { to, subject: subject.slice(0, 100), provider: "resend" },
            workspaceId,
            traceId: resolvedTraceId,
            compensationStrategy: "email_already_sent_no_compensation",
          }).catch((err) => {
            logger.error("[mail-service] Receipt 写入失败", { error: err instanceof Error ? err.message : String(err) })
          })
          void writeAuditLog({
            actor: await actorFromSession(),
            action: "email.sent",
            targetType: "email",
            targetId: receiptId,
            detail: `邮件发送: to=${to}, subject=${subject.slice(0, 80)}`,
            riskLevel: "low",
            workspaceId,
            traceId: resolvedTraceId,
          }).catch(() => {})
          void prisma.executionEvent.create({
            data: {
              eventId: `evt-mail-${randomUUID()}`,
              taskId: resolvedTaskId,
              workflowRunId: resolvedTaskId,
              runtimeId: "mail-service",
              eventType: "email.sent",
              status: "completed",
              timestamp: new Date(),
              payload: { to, subject: subject.slice(0, 100), provider: "resend" },
              version: "1.0",
              workspaceId,
            },
          }).catch(() => {})
        }
        // P1-2.4 修复：生产真实发送成功，显式标记 mode
        return { success: true, mode: "live" as const };
      } catch (error) {
        logger.error("Failed to send email via Resend", { error: error instanceof Error ? error.message : String(error) });
        // P0-10 修复：失败路径也补写失败 Receipt
        if (workspaceId) {
          const resolvedTraceId = traceId ?? `trace-mail-${randomUUID()}`
          void storeReceipt({
            receiptId: `rcpt-mail-${randomUUID()}`,
            taskId: taskId ?? `task-mail-${randomUUID()}`,
            workflowRunId: taskId ?? `task-mail-${randomUUID()}`,
            connectorId: "email.resend",
            idempotencyKey: `idem-mail-fail-${randomUUID()}`,
            outcome: "failure",
            executedAt: new Date().toISOString(),
            errorCode: "RESEND_API_ERROR",
            failureReason: error instanceof Error ? error.message : String(error),
            workspaceId,
            traceId: resolvedTraceId,
            compensationStrategy: "retry",
          }).catch(() => {})
        }
        return { success: false, mode: "live" as const };
      }
    }

    // 暂无邮件服务
    logger.error("[MAIL] Production mode but no email provider configured");
    return { success: false, mode: "live" as const };
  }

  // 开发环境：打印到控制台（带颜色高亮）
  console.log("\n" + "=".repeat(60));
  console.log("\x1b[36m[MAIL DEV]\x1b[0m 发件成功（开发模式 - 未真实发送）");
  console.log(`  收件人: ${to}`);
  console.log(`  主题:   ${subject}`);
  console.log(`  内容:   ${html.substring(0, 200)}${html.length > 200 ? "..." : ""}`);
  console.log("=".repeat(60) + "\n");
  // P1-2.4 修复：dev 分支显式标记 mode，避免下游误判邮件已真实发送
  return { success: true, mode: "dev-simulated" as const };
}

/** 发送密码重置邮件 */
export async function sendPasswordResetEmail(
  email: string,
  resetUrl: string
): Promise<boolean> {
  const result = await sendMail({
    to: email,
    subject: "HermesClaw — 重置密码",
    html: `
      <div style="font-family: sans-serif; max-width: 480px; margin: 0 auto;">
        <h2>重置您的 HermesClaw 密码</h2>
        <p>我们收到您的密码重置请求。点击下方按钮重置密码：</p>
        <a href="${resetUrl}"
           style="display: inline-block; padding: 12px 24px; background: #6D5EF9; color: white;
                  text-decoration: none; border-radius: 8px; font-weight: bold;">
          重置密码
        </a>
        <p style="color: #888; font-size: 12px; margin-top: 24px;">
          此链接有效期为 1 小时。如果您没有请求重置密码，请忽略此邮件。
        </p>
        <hr style="border: none; border-top: 1px solid #262626; margin: 24px 0;" />
        <p style="color: #666; font-size: 11px;">
          HermesClaw — AI 外贸智能体平台<br/>
          <a href="https://hermesclaw.ai" style="color: #6D5EF9;">hermesclaw.ai</a>
        </p>
      </div>
    `,
  });
  return result.success;
}
