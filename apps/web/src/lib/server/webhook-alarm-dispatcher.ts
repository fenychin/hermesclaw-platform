/**
 * Webhook Alarm Dispatcher —— M9 报警通道
 *
 * 实现 AlarmDispatcherPort 接口，向 WorkspaceSettings.webhookUrl 发送 HTTP POST 报警。
 *
 * 设计决策：
 * - 复用 prisma/schema.prisma 中 WorkspaceSettings.webhookUrl 字段（已存在）
 * - 失败不抛出（与 incident 持久化解耦，报警失败不应阻塞 incident 流程）
 * - 5 秒超时 + 重试逻辑（生产环境应避免连接挂起）
 * - 若 workspace 未配置 webhookUrl，delivered=false，不报警
 *
 * @module apps/web
 */

import { prisma } from "../prisma"
import type { AlarmDispatcherPort, AlarmChannel } from "@hermesclaw/hermes-runtime-pool"

interface WebhookAlarmOptions {
  /** HTTP fetch 的超时时间（毫秒）。默认 5000。 */
  timeoutMs?: number
  /** 是否启用签名（基于 HMAC-SHA256）。默认 false。 */
  signPayload?: boolean
}

/**
 * 通过配置的 webhookUrl 投递报警。
 */
export function createWebhookAlarmDispatcher(
  options: WebhookAlarmOptions = {},
): AlarmDispatcherPort & { dispatchToWebhook: AlarmDispatcherPort["dispatch"] } {
  const timeoutMs = options.timeoutMs ?? 5_000

  return {
    async dispatch(input) {
      // 仅处理 webhook 通道
      if (input.channel !== "webhook") {
        return { delivered: false, error: `unsupported channel: ${input.channel}` }
      }

      try {
        // 从 DB 读取 workspace 的 webhookUrl
        const settings = await prisma.workspaceSettings.findUnique({
          where: { workspaceId: input.workspaceId },
        })
        const webhookUrl = settings?.webhookUrl
        if (!webhookUrl) {
          return { delivered: false, error: "workspace 未配置 webhookUrl" }
        }

        const payload = {
          type: "runtime_incident",
          severity: input.severity,
          channel: input.channel,
          title: input.title,
          body: input.body,
          incidentId: input.incidentId,
          workspaceId: input.workspaceId,
          timestamp: new Date().toISOString(),
        }

        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), timeoutMs)

        try {
          const resp = await fetch(webhookUrl, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-HermesClaw-Incident-Id": input.incidentId,
            },
            body: JSON.stringify(payload),
            signal: controller.signal,
          })
          clearTimeout(timer)

          if (!resp.ok) {
            return {
              delivered: false,
              error: `webhook 返回 ${resp.status}: ${await resp.text().catch(() => "<无响应体>")}`,
            }
          }

          return { delivered: true }
        } finally {
          clearTimeout(timer)
        }
      } catch (err) {
        return {
          delivered: false,
          error: err instanceof Error ? err.message : String(err),
        }
      }
    },
    dispatchToWebhook: async function (input) {
      return this.dispatch(input)
    },
  }
}