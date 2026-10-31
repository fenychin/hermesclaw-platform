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

  // 生产环境：优先 SMTP（163/QQ 等），回退 Resend
  if (process.env.NODE_ENV === "production") {
    const smtp = {
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT || 465),
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASSWORD,
      tls: process.env.SMTP_TLS === "true", // STARTTLS 显式开关（非 465 端口时）
      ssl: process.env.SMTP_SSL === "true", // SSL/TLS 直连
      fromName: process.env.EMAILS_FROM_NAME || "ORRIX",
    };

    // ── SMTP 路径（163/QQ 等国内邮箱，走授权码）──
    if (smtp.host && smtp.user && smtp.pass) {
      try {
        // SMTP_PORT 解析为 NaN 时 nodemailer 会 throw，这里提前兜底为明确错误，
        // 避免在「已配置 SMTP」的假象下静默失败，让运维无从排查。
        if (Number.isNaN(smtp.port)) {
          throw new Error(
            `SMTP_PORT 配置无效（当前 ${process.env.SMTP_PORT ?? "未设置"}），无法建立 SMTP 连接`,
          )
        }
        const { createTransport } = await import("nodemailer");
        // 修复：SMTP_TLS（STARTTLS）此前被读取却从未传给 transporter，配置完全失效。
        // 465 端口走 secure 直连；其余端口按 SMTP_TLS 显式开启 STARTTLS（tls 交给
        // nodemailer 协商），避免 SMTP_TLS=true 配了却仍是明文导致部分服务器拒收。
        const transporter = createTransport({
          host: smtp.host,
          port: smtp.port,
          secure: smtp.ssl || smtp.port === 465,
          auth: { user: smtp.user, pass: smtp.pass },
          // FIND-01 修复（2026-09-07）：STARTTLS 路径默认校验服务器证书（rejectUnauthorized: true），
          // 防止网络路径上的中间人截获/篡改认证类邮件（含重置密码链接）。
          // 仅当运维显式设置 SMTP_ALLOW_INSECURE_TLS=true 才允许关闭证书校验（自签名内网服务器逃生门），
          // 禁止隐式魔法关闭——显式 env 意味着显式接受风险。
          ...(smtp.tls && smtp.port !== 465
            ? {
                requireTLS: true,
                tls: { rejectUnauthorized: process.env.SMTP_ALLOW_INSECURE_TLS !== "true" },
              }
            : {}),
        });
        if (smtp.tls && smtp.port !== 465 && process.env.SMTP_ALLOW_INSECURE_TLS === "true") {
          logger.warn(
            "[mail-service] SMTP_ALLOW_INSECURE_TLS=true：STARTTLS 证书校验已关闭（自签名服务器场景，存在 MITM 风险）",
            { host: smtp.host, port: smtp.port },
          );
        }
        const { fromName } = smtp;
        const info = await transporter.sendMail({
          from: `"${fromName}" <${smtp.user}>`,
          to,
          subject,
          html,
        });
        logger.info("[mail-service] SMTP 邮件投递成功", {
          to,
          subject: subject.slice(0, 80),
          host: smtp.host,
          port: smtp.port,
          messageId: info?.messageId ?? "N/A",
        });
        return { success: true, mode: "live" as const };
      } catch (error) {
        // 修复：不再把所有失败都模糊记成 "SMTP 发送失败"。
        // 明确区分「配置不完整 / 连接与认证失败」，并落到结构化日志，
        // 供运维在前端「已配置但仍收不到」时快速定位（authCode/端口/域名校验）。
        const errMsg = error instanceof Error ? error.message : String(error)
        logger.error(
          "[mail-service] SMTP 投递失败（登录/重置邮件未送达的排查点）",
          {
            to,
            subject: subject.slice(0, 80),
            host: smtp.host,
            port: smtp.port,
            tls: smtp.tls,
            ssl: smtp.ssl,
            error: errMsg,
            // 提示常见原因：默认端口、授权码与登录密码混用、发件域名需与 SMTP_USER 一致
            hint: "check AXUTH CODE / port / sender domain",
          },
        );
        return { success: false, mode: "live" as const };
      }
    }

    // ── Resend 路径 ──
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
          // 稳定性修复（2026-09-03）：外发请求必须有超时，防止上游挂起拖垮分发链路
          signal: AbortSignal.timeout(30_000),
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

    // 暂无邮件服务 —— 生产环境必须显式配置 SMTP 或 Resend，否则所有邮件（含
    // 忘记密码重置）都会静默失败且用户只会看到「已发送」。此处升级为高亮告警，
    // 便于部署即发现，而非等用户反馈「收不到邮件」。
    logger.error(
      "[MAIL] 生产环境既未配置 SMTP（SMTP_HOST/USER/PASSWORD），也未配置 RESEND_API_KEY，" +
        "重置密码等邮件将无法发送。请配置任一投递通道后重启。",
      { to },
    );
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
    subject: "ORRIX — 重置密码",
    html: `
      <div style="font-family: sans-serif; max-width: 480px; margin: 0 auto;">
        <h2>重置您的 ORRIX 密码</h2>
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
          ORRIX — AI 通用业务智能体平台<br/>
          <a href="https://orrix.ai" style="color: #6D5EF9;">orrix.ai</a>
        </p>
      </div>
    `,
  });
  return result.success;
}
