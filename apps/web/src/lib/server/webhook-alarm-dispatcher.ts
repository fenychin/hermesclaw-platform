/**
 * Alarm Dispatcher —— M9 报警通道 + v3.00.18.04-beta 多通道扩展
 *
 * 实现 AlarmDispatcherPort 接口,支持以下通道:
 *   - webhook: 向 WorkspaceSettings.webhookUrl 发送 HTTP POST
 *   - email: 通过 mail-service.sendMail 发送邮件到 workspace owner
 *   - feishu: 飞书机器人 webhook(复用 WorkspaceSettings.feishuWebhookUrl)
 *   - wecom: 企业微信机器人 webhook(复用 WorkspaceSettings.wecomWebhookUrl)
 *   - schedule_notification: 定时任务执行结果通知(由 user-cron-runner 调用,
 *                            路由到 email/webhook/feishu/wecom 多通道分发)
 *
 * 设计决策:
 * - 复用 prisma/schema.prisma 中 WorkspaceSettings webhookUrl 字段(已存在)
 * - 失败不抛出(与 incident 持久化解耦,报警失败不应阻塞 incident 流程)
 * - 5 秒超时 + 重试逻辑(生产环境应避免连接挂起)
 * - 若 workspace 未配置对应渠道,delivered=false,不报警
 *
 * @module apps/web
 */

import { prisma } from "../prisma"
import type { AlarmDispatcherPort, AlarmChannel } from "@orrix/agent-os/runtime-pool"
import { logger } from "../logger"
import type { ChannelType } from "./adapters/openclaw/channel-config"
import type { MobileDigest } from "./notification-channels/mobile-digest"

/** OpenClaw 支持的渠道字面量白名单(与 channel-config.ts ChannelType 对齐)。 */
const OPENCLAW_CHANNEL_TYPES = [
  "telegram", "whatsapp", "discord", "slack", "signal",
  "imessage", "googlechat", "irc", "msteams", "matrix",
  "line", "zalo", "sms", "email", "webhook", "feishu", "wecom",
] as const

/**
 * 运行时校验 + 类型谓词收窄:string 通过白名单检查后收窄为 ChannelType,
 * 使 binding.externalId(string)可直接传给 adapter.sendMessage。
 */
export function isChannelType(value: string): value is ChannelType {
  return (OPENCLAW_CHANNEL_TYPES as readonly string[]).includes(value)
}

interface WebhookAlarmOptions {
  /** HTTP fetch 的超时时间（毫秒）。默认 5000。 */
  timeoutMs?: number
  /** 是否启用签名（基于 HMAC-SHA256）。默认 false。 */
  signPayload?: boolean
}

/**
 * 定时任务通知渠道类型(UserSchedule.notifyChannels 数组元素)。
 *
 * 注意:与 AlarmChannel 枚举对齐,但只包含实际可分发的子集。
 * "none" 与 "schedule_notification" 是元类型,不作为分发目标。
 */
export type ScheduleNotifyChannel = "email" | "webhook" | "feishu" | "wecom" | "openclaw"

/**
 * 解析 UserSchedule.notifyChannels JSON 字段为通道数组。
 *
 * 兼容性:
 *   - null/undefined → 默认 ["email"](向后兼容第一步行为)
 *   - 空数组 [] → 返回空数组(用户显式禁用通知)
 *   - 非数组 → 降级为 ["email"]
 *   - 数组含未知通道 → 过滤掉,只保留已知通道
 */
export function parseNotifyChannels(raw: unknown): ScheduleNotifyChannel[] {
  if (raw == null) return ["email"]
  if (!Array.isArray(raw)) return ["email"]
  if (raw.length === 0) return []
  const known: ScheduleNotifyChannel[] = ["email", "webhook", "feishu", "wecom", "openclaw"]
  return raw.filter((c): c is ScheduleNotifyChannel =>
    typeof c === "string" && (known as string[]).includes(c)
  )
}

/**
 * 多通道报警调度器。
 *
 * v3.00.18.04-beta:从原 createWebhookAlarmDispatcher 扩展,
 * 保持原有 webhook 通道行为不变,新增 email/feishu/wecom 三路分发。
 */
export function createWebhookAlarmDispatcher(
  options: WebhookAlarmOptions = {},
): AlarmDispatcherPort & {
  dispatchToWebhook: AlarmDispatcherPort["dispatch"]
  /**
   * v3.00.18.04-beta 新增:多通道分发(用于定时任务通知)。
   *
   * @param channels - 目标通道列表(来自 UserSchedule.notifyChannels)
   * @returns 每个通道的投递结果
   */
  dispatchToChannels: (
    input: {
      workspaceId: string
      severity: "low" | "medium" | "high" | "critical"
      title: string
      body: string
      incidentId: string
      html?: string
      digest?: MobileDigest | null
    },
    channels: ScheduleNotifyChannel[],
  ) => Promise<{ channel: ScheduleNotifyChannel; delivered: boolean; error?: string }[]>
} {
  const timeoutMs = options.timeoutMs ?? 5_000

  /**
   * 内部:webhook 通道分发(向后兼容原实现)。
   */
  async function dispatchWebhook(input: {
    workspaceId: string
    title: string
    body: string
    incidentId: string
    severity: string
  }): Promise<{ delivered: boolean; error?: string }> {
    try {
      const settings = await prisma.workspaceSettings.findUnique({
        where: { workspaceId: input.workspaceId },
      })
      let webhookUrl = settings?.webhookUrl
      if (!webhookUrl) {
        // v3.00.25 闭环兜底：用户在自动化页面连接的 webhook 可能只写入了通知渠道 store
        //（双写机制上线前的存量连接），此处回读 store，避免「UI 已连接、分发报未配置」断环。
        try {
          const { getBinding, ensureLoaded } = await import("./notification-channels/store")
          await ensureLoaded(input.workspaceId)
          webhookUrl = getBinding(input.workspaceId, "webhook").webhookUrl
        } catch {
          // store 读取失败时保持原错误路径
        }
      }
      if (!webhookUrl) {
        return { delivered: false, error: "workspace 未配置 webhookUrl" }
      }

      const payload = {
        type: "runtime_incident",
        severity: input.severity,
        channel: "webhook",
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
            "X-ORRIX-Incident-Id": input.incidentId,
          },
          body: JSON.stringify(payload),
          signal: controller.signal,
        })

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
  }

  /**
   * 内部:email 通道分发(复用 mail-service.sendMail)。
   *
   * 动态 import 避免循环依赖,并保持与 user-cron-runner.ts 同款调用方式。
   */
  async function dispatchEmail(input: {
    workspaceId: string
    title: string
    body: string
    incidentId: string
    html?: string
  }): Promise<{ delivered: boolean; error?: string }> {
    try {
      const { sendMail } = await import("./mail-service")
      const { getWorkspaceOwnerEmails } = await import("./scheduler/user-cron-runner")

      // 收件人优先级：用户在自动化页面显式连接的邮箱（通知渠道 store）> workspace OWNER 注册邮箱。
      // 若不读 store，用户在 UI 连接的邮箱（状态条变绿）永远不会被发送链路使用——收件人错位 bug。
      let emails = await getWorkspaceOwnerEmails(input.workspaceId)
      try {
        const { getBinding, ensureLoaded } = await import("./notification-channels/store")
        // 冷启动后先从 DB 恢复持久化的连接态
        await ensureLoaded(input.workspaceId)
        const binding = getBinding(input.workspaceId, "email")
        if (binding.status === "connected" && binding.email) {
          emails = [binding.email]
        }
      } catch {
        // store 读取失败时回退 owner 邮箱（不阻塞通知）
      }
      if (emails.length === 0) {
        return { delivered: false, error: "无收件人：未连接通知邮箱且 workspace 无 OWNER 邮箱" }
      }

      let successCount = 0
      for (const to of emails) {
        try {
          const result = await sendMail({
            to,
            subject: input.title,
            html: input.html ?? `<pre>${input.body.replace(/</g, "&lt;").replace(/>/g, "&gt;")}</pre>`,
            workspaceId: input.workspaceId,
            traceId: `trace-alarm-${input.incidentId}`,
            taskId: input.incidentId,
          })
          if (result.success) successCount++
        } catch (err) {
          logger.warn("[alarm-dispatcher] email 单条发送失败", {
            to,
            incidentId: input.incidentId,
            error: err instanceof Error ? err.message : String(err),
          })
        }
      }

      if (successCount === 0) {
        return { delivered: false, error: `全部 ${emails.length} 个收件人发送失败` }
      }
      return { delivered: true }
    } catch (err) {
      return {
        delivered: false,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  /**
   * 内部:飞书通道分发。
   *
   * 优先使用用户在自动化页面扫码授权的 user_access_token,通过飞书 IM v1 给授权用户
   * open_id 发送私聊消息(推送准确触达用户本人);
   * 若未连接 OAuth(无 accessToken/openId)则降级为飞书机器人 webhook 推送。
   *
   * 飞书消息格式参考:https://open.feishu.cn/document/client-docs/bot-v3/add-custom-bot
   */
  async function dispatchFeishu(input: {
    workspaceId: string
    title: string
    body: string
    incidentId: string
    digest?: MobileDigest | null
  }): Promise<{ delivered: boolean; error?: string }> {
    try {
      const text = input.digest
        ? input.digest.plainText
        : `[ORRIX 报警] ${input.title}\n\n${input.body}\n\nincidentId: ${input.incidentId}`

      // 全文 markdown 报告卡片（2026-09-10）：定时任务/告警正文（executionOutput 等）
      // 为 markdown 语法（#/##/**/列表），此前飞书三路只发 digest 摘要（110 字摘要+5 要点），
      // 全文仅进 email/webhook。现统一升级：全文报告卡片优先 → 摘要卡片 → 纯文本。
      // header 复用 digest 的语义色（success=green/failed=red）与 headline，视觉一致。
      let fullReportCard: Record<string, unknown> | null = null
      try {
        const { markdownToFeishuCard } = await import("./im/markdown-to-feishu-card")
        const header = input.digest
          ? {
              template: (input.digest.feishuCard.header as { template?: string } | undefined)?.template,
              title: (input.digest.feishuCard.header as { title?: { content?: string } } | undefined)?.title,
            }
          : undefined
        fullReportCard = markdownToFeishuCard(input.body, header && header.title ? {
          header: {
            title: { tag: "plain_text", content: header.title.content ?? input.title },
            ...(header.template ? { template: header.template } : {}),
          },
        } : undefined) as unknown as Record<string, unknown> | null
      } catch (cardErr) {
        logger.warn("[alarm-dispatcher] 全文报告卡片转换失败，降级摘要卡片", {
          workspaceId: input.workspaceId,
          incidentId: input.incidentId,
          error: cardErr instanceof Error ? cardErr.message : String(cardErr),
        })
      }

      // 优先走应用机器人私聊(tenant_access_token 以应用身份触达授权用户本人)。
      // 说明：旧实现用 user_access_token"代用户发消息"，receive_id 为用户本人时
      // 飞书 App 不展示(自己发给自己)；机器人身份发送才是真正的私聊触达。
      try {
        const { getBinding, ensureLoaded } = await import("./notification-channels/store")
        const { sendFeishuBotMessage, sendFeishuBotCard } = await import("./notification-channels/feishu-oauth")
        await ensureLoaded(input.workspaceId)
        const binding = getBinding(input.workspaceId, "feishu")
        if (binding.status === "connected" && binding.openId) {
          // 全文报告卡片最优先：完整 markdown 渲染，失败降级摘要卡片，再降级纯文本
          if (fullReportCard) {
            try {
              await sendFeishuBotCard({ openId: binding.openId, card: fullReportCard })
              return { delivered: true }
            } catch (fullCardErr) {
              logger.warn("[alarm-dispatcher] 全文报告卡片发送失败，降级摘要卡片", {
                workspaceId: input.workspaceId,
                incidentId: input.incidentId,
                error: fullCardErr instanceof Error ? fullCardErr.message : String(fullCardErr),
              })
            }
          }
          if (input.digest) {
            try {
              await sendFeishuBotCard({ openId: binding.openId, card: input.digest.feishuCard })
              return { delivered: true }
            } catch (cardErr) {
              logger.warn("[alarm-dispatcher] 飞书卡片消息失败，降级纯文本", {
                workspaceId: input.workspaceId,
                incidentId: input.incidentId,
                error: cardErr instanceof Error ? cardErr.message : String(cardErr),
              })
            }
          }
          await sendFeishuBotMessage({ openId: binding.openId, text })
          return { delivered: true }
        }
      } catch (botErr) {
        logger.warn("[alarm-dispatcher] 飞书机器人私聊失败，降级 webhook", {
          workspaceId: input.workspaceId,
          incidentId: input.incidentId,
          error: botErr instanceof Error ? botErr.message : String(botErr),
        })
      }

      // 次选:IM 应用会话绑定私聊 —— 用户在飞书侧完成 bindCode 绑定
      // (ImUserBinding.status=active)后,任务结果经 ImChannelAccount 应用凭据
      // 推回与机器人的私聊会话,与 IM 对话通道共用同一出站链路(sendChannelReply)。
      // 未绑定/凭据缺失/发送失败时静默降级到下方群机器人 webhook。
      try {
        const imBinding = await prisma.imUserBinding.findFirst({
          where: { workspaceId: input.workspaceId, channel: "feishu", status: "active" },
          orderBy: { boundAt: "desc" },
          select: { id: true },
        })
        if (imBinding) {
          const [mapping, account] = await Promise.all([
            // 2026-11-07 入口隔离：定时任务结果只允许投递到**个人入口**的私聊会话
            // —— 过滤掉项目上下文映射（projectId 非空），否则任务结果会落进项目客服会话，
            //    造成"个人日程数据出现在项目空间"的跨域泄漏。
            prisma.imChatMapping.findFirst({
              where: { bindingId: imBinding.id, channel: "feishu", projectId: null },
              orderBy: { lastActiveAt: "desc" },
              select: { chatId: true },
            }),
            prisma.imChannelAccount.findUnique({
              where: {
                workspaceId_channel_purpose: {
                  workspaceId: input.workspaceId,
                  channel: "feishu",
                  purpose: "personal",
                },
              },
            }),
          ])
          if (mapping && account && account.enabled) {
            const { decryptChannelCredentials } = await import("./im/channel-accounts")
            const credentials = await decryptChannelCredentials(account)
            if (credentials) {
              const { sendChannelReply } = await import("./im/outbound")
              // 全文 markdown 报告优先（outbound 侧自动转卡片，失败其内部降级纯文本）；
              // 超长时降传摘要 plainText，再不行由 sendChannelReply 失败降级 webhook。
              const imText =
                input.body.length > 4000
                  ? text.length > 4000
                    ? `${text.slice(0, 3990)}\n…(内容过长已截断)`
                    : text
                  : input.body
              const sent = await sendChannelReply({
                channel: "feishu",
                credentials,
                receiveIdType: "chat_id",
                target: mapping.chatId,
                text: imText,
              })
              if (sent.ok) {
                return { delivered: true }
              }
              logger.warn("[alarm-dispatcher] IM 绑定私聊推送失败，降级 webhook", {
                workspaceId: input.workspaceId,
                incidentId: input.incidentId,
                error: sent.error,
              })
            }
          }
        }
      } catch (imErr) {
        logger.warn("[alarm-dispatcher] IM 绑定私聊推送异常，降级 webhook", {
          workspaceId: input.workspaceId,
          incidentId: input.incidentId,
          error: imErr instanceof Error ? imErr.message : String(imErr),
        })
      }

      // 降级:飞书机器人 webhook 推送(复用 webhookUrl 字段)
      const settings = await prisma.workspaceSettings.findUnique({
        where: { workspaceId: input.workspaceId },
      })
      const feishuUrl =
        (settings as { feishuWebhookUrl?: string } | null)?.feishuWebhookUrl ??
        settings?.webhookUrl
      if (!feishuUrl) {
        return { delivered: false, error: "workspace 未配置 feishuWebhookUrl/webhookUrl" }
      }

      const payloads: Record<string, unknown>[] = []
      if (fullReportCard) {
        payloads.push({ msg_type: "interactive", card: fullReportCard })
      }
      if (input.digest) {
        payloads.push({ msg_type: "interactive", card: input.digest.feishuCard })
      }
      payloads.push({ msg_type: "text", content: { text } })

      let lastError = ""
      for (const payload of payloads) {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), timeoutMs)
        try {
          const resp = await fetch(feishuUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
            signal: controller.signal,
          })
          if (resp.ok) {
            return { delivered: true }
          }
          lastError = `feishu 返回 ${resp.status}: ${await resp.text().catch(() => "<无响应体>")}`
        } finally {
          clearTimeout(timer)
        }
      }
      return { delivered: false, error: lastError }
    } catch (err) {
      return {
        delivered: false,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  /**
   * 内部:企业微信通道分发。
   *
   * 优先使用用户在自动化页面扫码授权拿到的成员 userid,通过企微自建应用
   * message/send 给授权用户本人发送应用消息(推送准确触达用户本人);
   * 若未连接 OAuth(无 openId/userid)则降级为企业微信机器人 webhook 推送。
   *
   * 企微消息格式参考:https://developer.work.weixin.qq.com/document/path/91770
   */
  async function dispatchWecom(input: {
    workspaceId: string
    title: string
    body: string
    incidentId: string
    digest?: MobileDigest | null
  }): Promise<{ delivered: boolean; error?: string }> {
    try {
      const text = input.digest
        ? input.digest.plainText
        : `[ORRIX 报警] ${input.title}\n\n${input.body}\n\nincidentId: ${input.incidentId}`

      // 优先走企微自建应用消息（全局 access_token + touser=userid 触达授权用户本人）。
      // digest 存在时优先发 markdown 应用消息（企微原生渲染，移动端阅读体验最好），
      // 失败再降级为纯文本应用消息。
      try {
        const { getBinding, ensureLoaded } = await import("./notification-channels/store")
        const { sendWecomAppMessage, sendWecomAppMarkdown } = await import(
          "./notification-channels/wecom-oauth"
        )
        await ensureLoaded(input.workspaceId)
        const binding = getBinding(input.workspaceId, "wecom")
        // 企微 OAuth 的 openId 字段存的就是成员 userid
        if (binding.status === "connected" && binding.openId) {
          if (input.digest) {
            try {
              await sendWecomAppMarkdown({ userId: binding.openId, markdown: input.digest.wecomMarkdown })
              return { delivered: true }
            } catch (mdErr) {
              logger.warn("[alarm-dispatcher] 企微 markdown 应用消息失败，降级纯文本", {
                workspaceId: input.workspaceId,
                incidentId: input.incidentId,
                error: mdErr instanceof Error ? mdErr.message : String(mdErr),
              })
            }
          }
          await sendWecomAppMessage({ userId: binding.openId, text })
          return { delivered: true }
        }
      } catch (botErr) {
        logger.warn("[alarm-dispatcher] 企微应用消息失败，降级 webhook", {
          workspaceId: input.workspaceId,
          incidentId: input.incidentId,
          error: botErr instanceof Error ? botErr.message : String(botErr),
        })
      }

      // 降级:企业微信机器人 webhook 推送(复用 wecomWebhookUrl 字段)
      const settings = await prisma.workspaceSettings.findUnique({
        where: { workspaceId: input.workspaceId },
      })
      const wecomUrl =
        (settings as { wecomWebhookUrl?: string } | null)?.wecomWebhookUrl ??
        settings?.webhookUrl
      if (!wecomUrl) {
        return { delivered: false, error: "workspace 未配置 wecomWebhookUrl/webhookUrl" }
      }

      // 企微机器人消息格式:digest 存在时优先 markdown（社交排版），失败再降级纯文本
      const payloads: Record<string, unknown>[] = input.digest
        ? [
            { msgtype: "markdown", markdown: { content: input.digest.wecomMarkdown } },
            { msgtype: "text", text: { content: text } },
          ]
        : [
            {
              msgtype: "markdown",
              markdown: {
                content: `### ORRIX 报警\n**${input.title}**\n\n${input.body}\n\n> incidentId: \`${input.incidentId}\``,
              },
            },
          ]

      let lastError = ""
      for (const payload of payloads) {
        const controller = new AbortController()
        const timer = setTimeout(() => controller.abort(), timeoutMs)
        try {
          const resp = await fetch(wecomUrl, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload),
            signal: controller.signal,
          })
          if (resp.ok) {
            return { delivered: true }
          }
          lastError = `wecom 返回 ${resp.status}: ${await resp.text().catch(() => "<无响应体>")}`
        } finally {
          clearTimeout(timer)
        }
      }
      return { delivered: false, error: lastError }
    } catch (err) {
      return {
        delivered: false,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  /**
   * 内部:OpenClaw 渠道分发（海外 IM：telegram/whatsapp/discord/slack 等）。
   *
   * 读取通知渠道 store 中用户保存的 openclaw 投递配置（externalId=渠道类型、
   * channelTarget=该渠道接收方），透传给 ChannelConfigAdapter.sendMessage 走
   * Gateway（CLI 桥接 vs 私有 IM API）落地。未保存配置时报 delivered=false。
   *
   * 失败不抛出：定时任务通知与报警分发均不应因 IM 投递失败阻塞主流程。
   */
  async function dispatchOpenClaw(input: {
    workspaceId: string
    title: string
    body: string
    incidentId: string
    digest?: MobileDigest | null
  }): Promise<{ delivered: boolean; error?: string }> {
    try {
      const { getBinding, ensureLoaded, normalizeWhatsappTarget } = await import("./notification-channels/store")
      await ensureLoaded(input.workspaceId)
      const binding = getBinding(input.workspaceId, "openclaw")
      if (binding.status !== "connected" || !binding.externalId || !binding.channelTarget) {
        return { delivered: false, error: "workspace 未连接 OpenClaw 渠道（未配置渠道类型/投递目标）" }
      }

      let channelTarget = binding.channelTarget
      // v3.00.27：存量绑定可能是缺国家区号的本机号（归一化上线前保存，如 18578793222），
      // 发送前归一化兜底；无法归一化时明确报错提示重新保存，不做静默丢失的发送。
      // 账号号码从已接入 WhatsApp 账号的加密凭据读取（credentials.phone）。
      if (binding.externalId === "whatsapp") {
        const { resolveChannelCredentials } = await import("./im/channel-accounts")
        const credentials = await resolveChannelCredentials(input.workspaceId, "whatsapp")
        const normalized = normalizeWhatsappTarget(
          channelTarget,
          typeof credentials?.phone === "string" ? credentials.phone : null,
        )
        if (!normalized) {
          return {
            delivered: false,
            error:
              "WhatsApp 投递目标缺少国家区号（如 +8618578793222），请在自动化页「海外 IM」重新保存投递目标",
          }
        }
        channelTarget = normalized
      }

      const text = input.digest
        ? input.digest.plainText
        : `[ORRIX 报警] ${input.title}\n\n${input.body}\n\nincidentId: ${input.incidentId}`

      if (!isChannelType(binding.externalId)) {
        return { delivered: false, error: `不支持的 OpenClaw 渠道类型: ${binding.externalId}` }
      }
      const { createGatewayClient } = await import("./adapters/openclaw/gateway-client")
      const { createChannelConfigAdapter } = await import("./adapters/openclaw/channel-config")
      const gateway = createGatewayClient()
      const adapter = createChannelConfigAdapter(gateway)
      const result = await adapter.sendMessage({
        channel: binding.externalId,
        target: channelTarget,
        body: text,
      })
      if (!result.ok) {
        return { delivered: false, error: result.error ?? `openclaw(${binding.externalId}) 发送失败` }
      }
      return { delivered: true }
    } catch (err) {
      return {
        delivered: false,
        error: err instanceof Error ? err.message : String(err),
      }
    }
  }

  return {
    async dispatch(input) {
      // 兼容原接口:runtime incident 走 webhook 通道
      if (input.channel === "webhook" as AlarmChannel) {
        return dispatchWebhook({
          workspaceId: input.workspaceId,
          title: input.title,
          body: input.body,
          incidentId: input.incidentId,
          severity: input.severity,
        })
      }
      if (input.channel === "email" as AlarmChannel) {
        return dispatchEmail({
          workspaceId: input.workspaceId,
          title: input.title,
          body: input.body,
          incidentId: input.incidentId,
        })
      }
      if (input.channel === "feishu" as AlarmChannel) {
        return dispatchFeishu({
          workspaceId: input.workspaceId,
          title: input.title,
          body: input.body,
          incidentId: input.incidentId,
        })
      }
      if (input.channel === "wecom" as AlarmChannel) {
        return dispatchWecom({
          workspaceId: input.workspaceId,
          title: input.title,
          body: input.body,
          incidentId: input.incidentId,
        })
      }
      if (input.channel === "openclaw" as AlarmChannel) {
        return dispatchOpenClaw({
          workspaceId: input.workspaceId,
          title: input.title,
          body: input.body,
          incidentId: input.incidentId,
        })
      }
      // schedule_notification 是元类型,通过 dispatchToChannels 分发
      if (input.channel === "schedule_notification" as AlarmChannel) {
        // 默认降级为 email
        return dispatchEmail({
          workspaceId: input.workspaceId,
          title: input.title,
          body: input.body,
          incidentId: input.incidentId,
        })
      }
      return { delivered: false, error: `unsupported channel: ${input.channel}` }
    },

    dispatchToWebhook: async function (input) {
      return dispatchWebhook({
        workspaceId: input.workspaceId,
        title: input.title,
        body: input.body,
        incidentId: input.incidentId,
        severity: input.severity,
      })
    },

    /**
     * v3.00.18.04-beta:多通道分发(用于定时任务通知)。
     *
     * 并行投递所有目标通道,单个失败不影响其他通道。
     */
    async dispatchToChannels(input, channels) {
      if (channels.length === 0) return []

      const tasks = channels.map(async (channel) => {
        try {
          switch (channel) {
            case "email":
              return {
                channel,
                ...(await dispatchEmail({
                  workspaceId: input.workspaceId,
                  title: input.title,
                  body: input.body,
                  incidentId: input.incidentId,
                  html: input.html,
                })),
              }
            case "webhook":
              return {
                channel,
                ...(await dispatchWebhook({
                  workspaceId: input.workspaceId,
                  title: input.title,
                  body: input.body,
                  incidentId: input.incidentId,
                  severity: input.severity,
                })),
              }
            case "feishu":
              return {
                channel,
                ...(await dispatchFeishu({
                  workspaceId: input.workspaceId,
                  title: input.title,
                  body: input.body,
                  incidentId: input.incidentId,
                  digest: input.digest,
                })),
              }
            case "wecom":
              return {
                channel,
                ...(await dispatchWecom({
                  workspaceId: input.workspaceId,
                  title: input.title,
                  body: input.body,
                  incidentId: input.incidentId,
                  digest: input.digest,
                })),
              }
            case "openclaw":
              return {
                channel,
                ...(await dispatchOpenClaw({
                  workspaceId: input.workspaceId,
                  title: input.title,
                  body: input.body,
                  incidentId: input.incidentId,
                  digest: input.digest,
                })),
              }
            default:
              return { channel, delivered: false, error: `unsupported channel: ${channel}` }
          }
        } catch (err) {
          return {
            channel,
            delivered: false,
            error: err instanceof Error ? err.message : String(err),
          }
        }
      })

      return Promise.all(tasks)
    },
  }
}
