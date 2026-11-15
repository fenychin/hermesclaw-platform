/**
 * POST /api/plugins/official/[pluginId]/install — 官方办公应用插件安装（2026-11-08）
 *
 * 第一批：feishu-mcp（@orrix/feishu-mcp）
 *   - 校验工作区已配置飞书自建应用凭据（ImChannelAccount feishu / env 兜底）
 *   - 用凭据换取 tenant_access_token 验证凭据真实可用（失败即拒绝，不落半成品）
 *   - 通过 MCP Registry 桥接注册到 CapabilityRegistry（capabilityId = mcp:orrix-feishu）
 *   - 二阶段审计：pending → success/failed（§3.5）
 *
 * GET 返回当前工作区的安装状态（是否已注册能力）。
 *
 * 治理：官方插件安装属配置与边界变更，按 §6.2 审计 + 仅 ADMIN/OWNER 可执行（requireWritable 之上再判角色）。
 */
import { z } from "zod"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { successResponse, errorResponse } from "@/lib/api-utils"
import { buildWorkspaceContext, requireWritable, ForbiddenError } from "@/lib/workspace"
import { writeAuditLog, createAuditEntry, updateAuditEntry, actorFromSession } from "@/lib/server/audit"
import { bridgeMcpToCapability } from "@/lib/server/mcp-bridge"
import {
  getChannelAccountWithCredentials,
  decryptChannelCredentials,
  upsertChannelAccount,
  ChannelCredentialsError,
} from "@/lib/server/im/channel-accounts"
import { prepareSlackCredentials, SlackProvisionError } from "@/lib/server/im/slack-provision"
import { getFeishuOAuthConfig } from "@/lib/server/notification-channels/feishu-oauth"

export const dynamic = "force-dynamic"

interface OfficialPluginSpec {
  id: string
  serverName: string
  displayName: string
  description: string
  /** 凭据来源：feishu/wecom/slack 走「设置 → IM 渠道」加密落库；env 兜底读进程环境变量 */
  channel: "feishu" | "wecom" | "slack" | "env"
  /** 容器内 MCP server 入口（stdio 命令 node <entryPath>） */
  entryPath: string
  /** 凭据 → 子进程 env 映射（仅注入 spawn env，绝不入日志/审计） */
  toEnv: (creds: Record<string, unknown>) => Record<string, string>
  /** 校验凭据：返回 { ok, detail } */
  verify: (creds: Record<string, unknown>) => Promise<{ ok: boolean; detail: string }>
}

const OFFICIAL_PLUGINS: Record<string, OfficialPluginSpec> = {
  "feishu-mcp": {
    id: "feishu-mcp",
    serverName: "orrix-feishu",
    displayName: "飞书官方办公应用（MCP）",
    description:
      "会话/消息/云文档/任务读写；Web 端与飞书端 Agent 共用同一工具集（mcp:orrix-feishu）",
    channel: "feishu",
    entryPath: "/app/packages/feishu-mcp/src/index.mjs",
    toEnv: (creds) => ({
      FEISHU_APP_ID: String(creds.appId ?? ""),
      FEISHU_APP_SECRET: String(creds.appSecret ?? ""),
    }),
    verify: async (creds) => {
      const appId = typeof creds.appId === "string" ? creds.appId : ""
      const appSecret = typeof creds.appSecret === "string" ? creds.appSecret : ""
      if (!appId || !appSecret) return { ok: false, detail: "缺少 appId/appSecret" }
      try {
        const res = await fetch("https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal", {
          method: "POST",
          headers: { "Content-Type": "application/json; charset=utf-8" },
          body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
        })
        const json = (await res.json().catch(() => ({}))) as { code?: number; msg?: string }
        if (!res.ok || json.code !== 0) {
          return { ok: false, detail: `飞书凭据校验失败 ${json.code ?? res.status}: ${json.msg ?? ""}` }
        }
        return { ok: true, detail: "tenant_access_token 获取成功" }
      } catch (err) {
        return { ok: false, detail: err instanceof Error ? err.message : String(err) }
      }
    },
  },
  "wecom-mcp": {
    id: "wecom-mcp",
    serverName: "orrix-wecom",
    displayName: "企业微信官方办公应用（MCP）",
    description: "应用消息/部门/成员读写；与飞书插件同 schema 的公共子集（mcp:orrix-wecom）",
    channel: "wecom",
    entryPath: "/app/packages/wecom-mcp/src/index.mjs",
    toEnv: (creds) => ({
      WECOM_CORP_ID: String(creds.corpId ?? ""),
      WECOM_CORP_SECRET: String(creds.corpSecret ?? ""),
      WECOM_AGENT_ID: String(creds.agentId ?? ""),
    }),
    verify: async (creds) => {
      const corpId = typeof creds.corpId === "string" ? creds.corpId : ""
      const corpSecret = typeof creds.corpSecret === "string" ? creds.corpSecret : ""
      if (!corpId || !corpSecret) return { ok: false, detail: "缺少 corpId/corpSecret" }
      try {
        const res = await fetch(
          `https://qyapi.weixin.qq.com/cgi-bin/gettoken?corpid=${encodeURIComponent(corpId)}&corpsecret=${encodeURIComponent(corpSecret)}`,
        )
        const json = (await res.json().catch(() => ({}))) as { errcode?: number; errmsg?: string; access_token?: string }
        if (!res.ok || json.errcode !== 0 || !json.access_token) {
          return { ok: false, detail: `企业微信凭据校验失败 ${json.errcode ?? res.status}: ${json.errmsg ?? ""}` }
        }
        return { ok: true, detail: "access_token 获取成功" }
      } catch (err) {
        return { ok: false, detail: err instanceof Error ? err.message : String(err) }
      }
    },
  },
  "slack-mcp": {
    id: "slack-mcp",
    serverName: "orrix-slack",
    displayName: "Slack 官方办公应用（MCP）",
    description: "频道/消息/成员读写；与飞书插件同 schema 的公共子集（mcp:orrix-slack，Bot Token 见 IM 渠道）",
    // 2026-11-10：凭据改为「设置 → IM 渠道 → Slack」加密落库（Bot Token），env 作无库配置时的兜底
    channel: "slack",
    entryPath: "/app/packages/slack-mcp/src/index.mjs",
    toEnv: (creds) => ({
      SLACK_BOT_TOKEN:
        (typeof creds.botToken === "string" && creds.botToken.trim()) ||
        process.env.SLACK_BOT_TOKEN?.trim() ||
        "",
    }),
    verify: async (creds) => {
      const token =
        (typeof creds.botToken === "string" && creds.botToken.trim()) ||
        process.env.SLACK_BOT_TOKEN?.trim() ||
        ""
      if (!token) {
        return { ok: false, detail: "未配置 Slack Bot Token：请先到「设置 → IM 渠道 → Slack」保存" }
      }
      try {
        const res = await fetch("https://slack.com/api/auth.test", {
          method: "POST",
          headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=utf-8" },
          body: "{}",
        })
        const json = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string }
        if (!res.ok || json.ok !== true) return { ok: false, detail: `Slack 凭据校验失败: ${json.error ?? res.status}` }
        return { ok: true, detail: "auth.test 通过" }
      } catch (err) {
        return { ok: false, detail: err instanceof Error ? err.message : String(err) }
      }
    },
  },
}

const InstallSchema = z.object({
  /** 仅支持 install/uninstall 幂等操作；凭证默认从工作区已有配置读取 */
  action: z.enum(["install", "uninstall"]).default("install"),
  /**
   * 2026-11-15：Slack 支持安装时直接提交 Bot Token（免先去设置页）。
   * 仅 slack 渠道生效：校验通过后加密落库为工作区 Slack 凭据，再注册 MCP。
   */
  credentials: z.record(z.string(), z.string()).optional(),
})

interface Params {
  pluginId: string
}

export async function GET(request: Request, ctx: { params: Promise<Params> }) {
  try {
    let wsCtx
    try {
      wsCtx = await buildWorkspaceContext(request)
    } catch {
      return errorResponse("未登录或会话已过期", 401)
    }
    const { pluginId } = await ctx.params
    const spec = OFFICIAL_PLUGINS[pluginId]
    if (!spec) return errorResponse(`未知官方插件: ${pluginId}`, 404)
    const capabilityId = `mcp:${spec.serverName}`
    // 2026-11-15：只有 active 才算已安装 —— 卸载（deprecated）后刷新必须回到「安装」，
    // 否则会出现「卸载后刷新仍显示已安装」的反向假象（与对话框插件菜单口径一致）。
    const installed = await prisma.capabilityVersion
      .findFirst({
        where: { capabilityId, workspaceId: wsCtx.workspaceId, status: "active" },
        orderBy: { createdAt: "desc" },
        select: { version: true, createdAt: true },
      })
      .catch(() => null)
    return successResponse({ pluginId, capabilityId, installed: Boolean(installed), version: installed?.version ?? null })
  } catch (e) {
    logger.error("[plugins/official] GET 失败", { error: e instanceof Error ? e.message : String(e) })
    return errorResponse("服务器内部错误")
  }
}

export async function POST(request: Request, ctx: { params: Promise<Params> }) {
  const { pluginId } = await ctx.params
  const spec = OFFICIAL_PLUGINS[pluginId]
  if (!spec) return errorResponse(`未知官方插件: ${pluginId}`, 404)
  const capabilityId = `mcp:${spec.serverName}`
  try {
    let wsCtx
    try {
      wsCtx = await buildWorkspaceContext(request)
    } catch {
      return errorResponse("未登录或会话已过期", 401)
    }
    requireWritable(wsCtx.role)
    if (wsCtx.role !== "ADMIN" && wsCtx.role !== "OWNER") {
      return errorResponse("仅 ADMIN/OWNER 可安装官方插件", 403)
    }
    const parsed = InstallSchema.safeParse(await request.json().catch(() => ({})))
    if (!parsed.success) return errorResponse("action 仅支持 install/uninstall", 400)

    if (parsed.data.action === "uninstall") {
      const latest = await prisma.capabilityVersion
        .findFirst({
          where: { capabilityId, workspaceId: wsCtx.workspaceId },
          orderBy: { createdAt: "desc" },
          select: { version: true },
        })
        .catch(() => null)
      try {
        const { createGatewayClient } = await import("@/lib/server/adapters/openclaw/gateway-client")
        const { createMCPRegistryAdapter } = await import("@/lib/server/adapters/openclaw/mcp-registry")
        await createMCPRegistryAdapter(createGatewayClient()).removeServer(spec.serverName)
      } catch (err) {
        logger.warn("[plugins/official] MCP server 移除失败（继续软下架能力）", {
          serverName: spec.serverName,
          error: err instanceof Error ? err.message : String(err),
        })
      }
      if (latest?.version) {
        const { deprecateCapability } = await import("@/lib/server/capability-registry")
        const actor = await actorFromSession()
        await deprecateCapability(
          capabilityId,
          latest.version,
          "官方插件卸载（Web 控制台）",
          actor,
          undefined,
          wsCtx.workspaceId,
        ).catch(() => undefined)
      }
      await writeAuditLog({
        actor: await actorFromSession(),
        action: "mcp.official.uninstalled",
        targetType: "CapabilityRegistry",
        targetId: capabilityId,
        detail: `官方插件卸载: ${spec.displayName}`,
        riskLevel: "medium",
        workspaceId: wsCtx.workspaceId,
      }).catch(() => undefined)
      return successResponse({ pluginId, capabilityId, installed: false })
    }

    // 2026-11-15：Slack 支持安装时直接提交 Bot Token（免先去设置页）。
    // 校验通过（auth.test）后加密落库为工作区 Slack 凭据，后续重装/入站复用。
    let inlineCreds: Record<string, unknown> | null = null
    if (spec.channel === "slack" && parsed.data.credentials?.botToken?.trim()) {
      try {
        inlineCreds = await prepareSlackCredentials(parsed.data.credentials)
        await upsertChannelAccount({
          workspaceId: wsCtx.workspaceId,
          channel: "slack",
          purpose: "personal",
          credentials: inlineCreds,
          enabled: true,
        })
      } catch (err) {
        if (err instanceof SlackProvisionError) {
          return errorResponse(`Slack 凭据校验失败：${err.message}（${err.nextStep}）`, 400)
        }
        if (err instanceof ChannelCredentialsError) {
          return errorResponse(`Slack 凭据不合法：${err.message}`, 400)
        }
        throw err
      }
    }

    // 读取工作区已配置的渠道凭据（安装时提交 > ImChannelAccount > env 兜底）
    let creds: Record<string, unknown> | null = inlineCreds
    if (spec.channel === "env") {
      creds = { source: "env" }
    } else if (!creds) {
      const row = await getChannelAccountWithCredentials(wsCtx.workspaceId, spec.channel, "personal").catch(() => null)
      if (row) creds = await decryptChannelCredentials(row)
      if (!creds && spec.channel === "feishu") {
        const cfg = getFeishuOAuthConfig()
        if (cfg) creds = { appId: cfg.appId, appSecret: cfg.appSecret }
      }
      // Slack（2026-11-15）：MCP 出站只需 Bot Token，支持部署级 env 兜底，
      // 与 spec.toEnv/verify 的既有兜底语义保持一致。
      if (!creds && spec.channel === "slack") {
        const token = process.env.SLACK_BOT_TOKEN?.trim()
        if (token) creds = { botToken: token }
      }
      if (!creds) {
        const hint =
          spec.channel === "slack"
            ? "请在安装弹窗填写 Slack Bot Token（xoxb-…），或到「设置 → IM 渠道 → Slack」保存"
            : "请先到「设置 → IM 渠道」保存应用凭据"
        return errorResponse(`工作区尚未配置该渠道凭据：${hint}`, 409)
      }
    }
    const started = Date.now()
    const audit = await createAuditEntry({
      workspaceId: wsCtx.workspaceId,
      actor: await actorFromSession(),
      action: "mcp.official.install.pending",
      targetType: "CapabilityRegistry",
      targetId: capabilityId,
      detail: `安装官方插件: ${spec.displayName}`,
      riskLevel: "medium",
      contextSnapshot: { pluginId, channel: spec.channel },
    })

    const verified = await spec.verify(creds)
    if (!verified.ok) {
      await updateAuditEntry({ auditId: audit.auditId, status: "failed" }).catch(() => undefined)
      return errorResponse(`插件凭据校验失败：${verified.detail}`, 400)
    }

    // 执行面：登记到 OpenClaw MCP 注册表（A 套）——mcp-executor 只认这里的配置。
    // 凭据经 env 注入子进程；任何失败立即回滚并失败审计，不留"只能看不能调"的半成品。
    const { createGatewayClient } = await import("@/lib/server/adapters/openclaw/gateway-client")
    const { createMCPRegistryAdapter } = await import("@/lib/server/adapters/openclaw/mcp-registry")
    const registry = createMCPRegistryAdapter(createGatewayClient())
    const registered = await registry.addServer(
      {
        name: spec.serverName,
        transport: "stdio",
        command: "node",
        args: [spec.entryPath],
        autoStart: true,
      } as never,
      spec.toEnv(creds),
    )
    if (!registered.ok) {
      await updateAuditEntry({ auditId: audit.auditId, status: "failed" }).catch(() => undefined)
      return errorResponse(`MCP server 注册失败：${registered.error ?? "未知原因"}`, 500)
    }

    const bridged = await bridgeMcpToCapability({
      serverName: spec.serverName,
      transport: "stdio",
      workspaceId: wsCtx.workspaceId,
      displayName: spec.displayName,
      description: spec.description,
      publishedBy: "orrix.official",
    })
    if (!bridged.bridged) {
      // 幂等：能力已注册（如卸载后重装，版本记录仍存在）不算失败——
      // MCP Server 配置已在上一步写入成功，这里只需保证能力治理面存在。
      // 仅精确匹配桥接层的幂等标记，避免把真实注册异常误判为成功。
      if (bridged.reason !== "已注册（幂等跳过）") {
        await updateAuditEntry({ auditId: audit.auditId, status: "failed" }).catch(() => undefined)
        return errorResponse(`能力注册失败：${bridged.reason ?? "未知原因"}`, 500)
      }
    }
    await updateAuditEntry({ auditId: audit.auditId, status: "success" }).catch(() => undefined)
    await writeAuditLog({
      actor: await actorFromSession(),
      action: "mcp.official.installed",
      targetType: "CapabilityRegistry",
      targetId: bridged.capabilityId,
      detail: `官方插件安装完成: ${spec.displayName}（${verified.detail}）`,
      riskLevel: "low",
      workspaceId: wsCtx.workspaceId,
      contextSnapshot: { pluginId, elapsedMs: Date.now() - started },
    }).catch(() => undefined)

    return successResponse({ pluginId, capabilityId: bridged.capabilityId, installed: true })
  } catch (e) {
    if (e instanceof ForbiddenError) return errorResponse(e.message, 403)
    logger.error("[plugins/official] POST 失败", { pluginId, error: e instanceof Error ? e.message : String(e) })
    return errorResponse("服务器内部错误")
  }
}
