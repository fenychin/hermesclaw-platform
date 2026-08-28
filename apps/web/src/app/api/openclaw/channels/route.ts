/**
 * /api/openclaw/channels
 *
 * - GET   列出已配置的渠道（包装 ChannelConfigAdapter.listChannels）VIEWER
 * - POST  添加一个新渠道（包装 ChannelConfigAdapter.addChannel）ADMIN
 *
 * P2-1（2026-07-07）：补 RBAC 包装，符合 AGENTS.md §6.1 租户边界要求。
 *
 * 响应格式遵循 CLAUDE.md §14.2 业务语言翻译：错误信息不应暴露内部术语，
 * 用户只看到「添加渠道失败」+ 「下一步可以做什么」。
 */

import { NextResponse } from "next/server"
import { z } from "zod"
import { createGatewayClient } from "@/lib/server/adapters/openclaw/gateway-client"
import {
  createChannelConfigAdapter,
  registerChannelConfig,
  type ChannelType,
  type ChannelConfig,
  type ConnectorChannelType,
  type ChannelConfigInput,
} from "@/lib/server/adapters/openclaw/channel-config"
import { withRBAC } from "@/lib/server/api-handler"
import { actorFromSession } from "@/lib/server/audit"
import type { WorkspaceContext } from "@/lib/workspace"

export const dynamic = "force-dynamic"

// ------------------------------------------------------------
// Schemas
// ------------------------------------------------------------

const ChannelTypeSchema = z.enum([
  "telegram", "whatsapp", "discord", "slack", "signal",
  "imessage", "googlechat", "irc", "msteams", "matrix",
  "line", "zalo", "sms", "email", "webhook",
  "feishu", "wecom",
])

const AddChannelBodySchema = z.object({
  channel: ChannelTypeSchema,
  name: z.string().max(100).optional(),
  token: z.string().min(1).optional(),
  accountId: z.string().max(100).optional(),
})

/**
 * Connector Channel 注册 schema（v3.44.03-dev — Hermes 闭环）。
 *
 * 当 POST body 包含 `channelType` 字段时，走 register 闭环流程；
 * 否则回退到旧的 chat channel addChannel 流程（向后兼容）。
 *
 * v3.44.03-dev：taskId/workflowRunId/traceId/idempotencyKey/agentId 改为必填
 * （复审要求：所有执行操作必须绑定 workflowRunId/taskId）。
 * 若前端未提供，API 路由自动生成。
 */
const ConnectorChannelTypeSchema = z.enum(["http", "email", "openclaw-gateway"])

const RegisterChannelBodySchema = z.object({
  channelId: z.string().min(1),
  channelType: ConnectorChannelTypeSchema,
  config: z.record(z.string(), z.unknown()),
  agentId: z.string().min(1),
  industryId: z.string().optional(),
  taskId: z.string().optional(),
  workflowRunId: z.string().optional(),
  traceId: z.string().optional(),
  idempotencyKey: z.string().optional(),
})

// ------------------------------------------------------------
// GET /api/openclaw/channels
// ------------------------------------------------------------

export const GET = withRBAC(async (_req: Request, _ctx: WorkspaceContext): Promise<Response> => {
  try {
    const gateway = createGatewayClient()
    const adapter = createChannelConfigAdapter(gateway)
    const channels = await adapter.listChannels()

    return NextResponse.json({
      ok: true,
      data: {
        channels,
        count: channels.length,
      },
    })
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "获取渠道列表失败",
          reason: err instanceof Error ? err.message : String(err),
          nextStep: "请稍后重试，或检查 OpenClaw Gateway 是否在线",
        },
      },
      { status: 500 }
    )
  }
}, "ADMIN", { requireGlobalAdmin: true })

// ------------------------------------------------------------
// POST /api/openclaw/channels
// ------------------------------------------------------------

export const POST = withRBAC(async (req: Request, ctx: WorkspaceContext): Promise<Response> => {
  let raw: unknown
  try {
    raw = await req.json()
  } catch {
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "请求体格式错误",
          reason: "无法解析 JSON",
          nextStep: "请检查请求 Content-Type 是否为 application/json",
        },
      },
      { status: 400 }
    )
  }

  // ─── 格式分支：channelType 字段存在 → 新 register 流程；否则回退旧 chat channel 流程 ───
  const isRegisterFormat =
    typeof raw === "object" && raw !== null && "channelType" in raw

  if (isRegisterFormat) {
    // ─── 新 register 流程：connector channel 注册 + ConnectorLease 签发 ───
    const parsed = RegisterChannelBodySchema.safeParse(raw)
    if (!parsed.success) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            message: "注册渠道请求参数不合法",
            reason: parsed.error.issues[0]?.message ?? "字段校验失败",
            nextStep: "请确认 channelId、channelType、config 字段填写正确",
          },
        },
        { status: 400 }
      )
    }

    try {
      // P0 修复：workspaceId 必须存在，禁止 fallback "default"（死亡螺旋复发根因）
      if (!ctx.workspaceId || ctx.workspaceId === "default") {
        return NextResponse.json(
          {
            ok: false,
            error: {
              message: "工作空间未识别，请重新登录后重试",
              reason: "missing_workspace",
              nextStep: "退出登录后重新进入工作空间",
            },
          },
          { status: 400 }
        )
      }
      const actor = await actorFromSession()
      // v3.44.03-dev: 自动生成闭环必填字段（若前端未提供）
      const crypto = await import("crypto")
      const taskId = parsed.data.taskId || `task-${crypto.randomUUID()}`
      const workflowRunId = parsed.data.workflowRunId || `run-${crypto.randomUUID()}`
      const traceId = parsed.data.traceId || crypto.randomUUID()
      const idempotencyKey = parsed.data.idempotencyKey || `idem-${crypto.randomUUID()}`

      const input: ChannelConfigInput = {
        channelId: parsed.data.channelId,
        channelType: parsed.data.channelType as ConnectorChannelType,
        config: parsed.data.config,
        workspaceId: ctx.workspaceId,
        agentId: parsed.data.agentId,
        industryId: parsed.data.industryId,
        taskId,
        workflowRunId,
        traceId,
        idempotencyKey,
        actor,
      }
      const registration = await registerChannelConfig(input)

      if (registration.status === "error") {
        return NextResponse.json(
          {
            ok: false,
            error: {
              message: `注册「${parsed.data.channelType}」渠道失败`,
              reason: registration.error ?? "未知原因",
              nextStep: "请查看 AuditLog channel.config.rollback 排查原因",
            },
          },
          { status: 500 }
        )
      }

      const status = registration.status === "active" ? 200 : 202
      return NextResponse.json(
        {
          ok: true,
          data: registration,
        },
        { status }
      )
    } catch (err) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            message: "注册渠道失败",
            reason: err instanceof Error ? err.message : String(err),
            nextStep: "请稍后重试",
          },
        },
        { status: 500 }
      )
    }
  }

  // ─── 旧 chat channel 流程（向后兼容）───
  const parsed = AddChannelBodySchema.safeParse(raw)
  if (!parsed.success) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "添加渠道请求参数不合法",
          reason: parsed.error.issues[0]?.message ?? "字段校验失败",
          nextStep: "请确认渠道类型与凭据字段填写正确",
        },
      },
      { status: 400 }
    )
  }

  try {
    const gateway = createGatewayClient()
    const adapter = createChannelConfigAdapter(gateway)
    const config: ChannelConfig = parsed.data as ChannelConfig

    // ── SecretRef 闭环：将明文 token 加密持久化到 Prisma Secret 表 ──
    // 调用结束后明文 token 仅存于 CLI 子进程 env（已退出），DB 仅留存加密值
    const result = await adapter.addChannel(config, {
      persistSecretRef: true,
      userId: ctx.userId,
      workspaceId: ctx.workspaceId,
    })

    if (!result.ok) {
      return NextResponse.json(
        {
          ok: false,
          error: {
            message: `添加「${parsed.data.channel}」渠道失败`,
            reason: result.error ?? "未知原因",
            nextStep: "请检查凭据是否正确，或查看 Gateway 日志",
          },
        },
        { status: 400 }
      )
    }

    return NextResponse.json({
      ok: true,
      data: {
        channel: parsed.data.channel,
        addedAt: new Date().toISOString(),
        // SecretRef 引用（前端可在删除时回传以联动清理凭据）
        secretId: result.secretId,
      },
    })
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: {
          message: "添加渠道失败",
          reason: err instanceof Error ? err.message : String(err),
          nextStep: "请稍后重试",
        },
      },
      { status: 500 }
    )
  }
}, "ADMIN", { requireGlobalAdmin: true })

// 仅占位：导出 ChannelType 让消费方了解支持范围（不影响运行）
export type { ChannelType, ConnectorChannelType, ChannelConfigInput }
