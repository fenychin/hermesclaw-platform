/**
 * OpenClaw Session Service — M11.2 / Capability #2 路由层业务逻辑
 *
 * ## 职责
 *
 * 为 /api/openclaw/sessions/* 提供数据层封装，**不**直接执行 Channel 真实投递：
 * - 投递会话（OpenClawDeliverySession）的列表/详情/创建/更新/删除
 * - 关联的认知会话（HermesCognitiveSession）与工作流会话（WorkflowSession）
 * - 业务语言翻译：返回字段名采用中文用户视角（如「投递会话」而非 DeliverySession）
 *
 * ## 边界约束
 *
 * - 本模块属于 apps/web 集成层，可调用 prisma v2 client
 * - 禁止 import hermes-kernel / openclaw-adapter 的内部实现
 * - 写入路径委托给 session-migration-adapter.ts（享受双写 + 重试 + 不一致日志）
 *
 * @module apps/web
 */

import { z } from "zod"
import { prisma } from "@/lib/prisma"
import {
  ChannelMetadataSchema,
  CHANNEL_METADATA_SCHEMA_VERSION,
  type ChannelMetadata,
} from "@orrix/agent-os/event-contracts"
import {
  writeDeliverySessionDual,
  writeCognitiveSessionDual,
  emitSessionEvent,
  type DeliverySessionInput,
  type CognitiveSessionInput,
} from "@/lib/server/session-migration-adapter"
import { logger } from "@/lib/logger"

// ============================================================
// 业务语言翻译：技术字段 → 用户视角字段
// ============================================================

/** OpenClawDeliverySession.status → 业务语言 */
export const DELIVERY_SESSION_STATUS = [
  "opening", "active", "closing", "closed", "expired", "error",
] as const
export type DeliverySessionStatus = (typeof DELIVERY_SESSION_STATUS)[number]

/** OpenClawDeliverySession.presenceStatus → 业务语言 */
export const PRESENCE_STATUS = [
  "online", "offline", "degraded", "unknown",
] as const
export type PresenceStatus = (typeof PRESENCE_STATUS)[number]

// ============================================================
// 请求体 schema（Zod 校验）
// ============================================================

/**
 * channelType 必须属于 ChannelMetadataSchema 的 discriminated union。
 * 这里直接复用 event-contracts 的合法 channelType 字面量集合。
 */
const CHANNEL_TYPE_LITERAL = z.enum([
  "browser",
  "telegram",
  "whatsapp",
  "slack",
  "feishu",
  "wecom",
  "device",
  "email",
  "generic",
])

/**
 * 创建投递会话的请求体 schema。
 *
 * 必填：
 * - deliverySessionId（业务主键，由调用方生成）
 * - workspaceId（租户隔离）
 * - channelType（必须是 ChannelMetadataSchema 支持的字面量）
 * - channelId（渠道目标标识，Telegram chatId / Slack channelId 等）
 *
 * 可选：
 * - deviceId / connectorIds / runtimeId / leaseId / userId
 * - channelMetadata（写入前通过 ChannelMetadataSchema 校验）
 * - channelMetadataSchemaVersion（默认 CHANNEL_METADATA_SCHEMA_VERSION）
 * - workflowSessionId（关联到工作流会话）
 */
export const CreateDeliverySessionBodySchema = z.object({
  deliverySessionId: z.string().trim().min(1, "deliverySessionId 不能为空"),
  workspaceId: z.string().trim().min(1, "workspaceId 不能为空"),
  channelType: CHANNEL_TYPE_LITERAL,
  channelId: z.string().trim().min(1, "channelId 不能为空"),
  deviceId: z.string().trim().min(1).optional(),
  connectorIds: z.array(z.string().trim().min(1)).optional(),
  runtimeId: z.string().trim().min(1).optional(),
  leaseId: z.string().trim().min(1).optional(),
  userId: z.string().trim().min(1).optional(),
  channelMetadata: z.record(z.string(), z.unknown()).optional(),
  channelMetadataSchemaVersion: z
    .string()
    .regex(/^\d+\.\d+\.\d+$/, "channelMetadataSchemaVersion 必须为 semver")
    .optional(),
  workflowSessionId: z.string().trim().min(1).optional(),
  /** 会话初始状态，默认 "opening"。 */
  status: z.enum(DELIVERY_SESSION_STATUS).optional(),
})
export type CreateDeliverySessionBody = z.infer<typeof CreateDeliverySessionBodySchema>

/**
 * 更新投递会话状态 schema。
 * PATCH /api/openclaw/sessions/[sessionId]
 *
 * 允许的更新：
 * - status（生命周期状态）
 * - leaseId（关联 runtimeLease）
 * - runtimeId（关联 runtimeId）
 * - presenceStatus（设备/渠道在线状态）
 */
export const UpdateDeliverySessionBodySchema = z.object({
  status: z.enum(DELIVERY_SESSION_STATUS).optional(),
  leaseId: z.string().trim().min(1).optional(),
  runtimeId: z.string().trim().min(1).optional(),
  presenceStatus: z.enum(PRESENCE_STATUS).optional(),
})
export type UpdateDeliverySessionBody = z.infer<typeof UpdateDeliverySessionBodySchema>

// ============================================================
// 业务语言翻译层
// ============================================================

/**
 * 将技术字段翻译为业务语言视图。
 * ⚠️ 默认视图（summary 层）只暴露用户视角字段；详情层通过 expand=true 暴露技术字段。
 */
export function toBusinessDeliverySession(
  row: {
    deliverySessionId: string
    workspaceId: string
    channelType: string
    channelId: string | null
    deviceId: string | null
    status: string
    presenceStatus: string
    openedAt: Date | null
    closedAt: Date | null
    lastHeartbeatAt: Date | null
    userId: string | null
  },
  expand: boolean,
): Record<string, unknown> {
  const summary: Record<string, unknown> = {
    /** 投递会话 ID（业务主键，与后端 deliverySessionId 对齐）。 */
    sessionId: row.deliverySessionId,
    /** 所属工作空间。 */
    workspaceId: row.workspaceId,
    /** 渠道类型（如 telegram / feishu / wecom）。 */
    channelType: row.channelType,
    /** 渠道目标 ID（Telegram chatId / Slack channelId / 飞书 openId 等）。 */
    channelId: row.channelId,
    /** 设备 ID（如适用）。 */
    deviceId: row.deviceId,
    /** 会话当前状态（opening / active / closing / closed / expired / error）。 */
    status: row.status,
    /** 渠道在线状态（online / offline / degraded / unknown）。 */
    presence: row.presenceStatus,
    /** 会话开启时间。 */
    openedAt: row.openedAt?.toISOString() ?? null,
    /** 会话关闭时间。 */
    closedAt: row.closedAt?.toISOString() ?? null,
    /** 最近心跳时间。 */
    lastHeartbeatAt: row.lastHeartbeatAt?.toISOString() ?? null,
    /** 用户 ID。 */
    userId: row.userId,
  }

  if (!expand) return summary

  return {
    ...summary,
    /** 技术字段：DB 主键 ID。 */
    _id: row.deliverySessionId,
    /** 详情层补充：仅当 expand=true 时暴露。 */
    _note: "此视图含技术细节，仅供排查；正式 API 消费应使用 summary 层字段",
  }
}

// ============================================================
// Service 入口
// ============================================================

export interface ListDeliverySessionsOptions {
  workspaceId: string
  status?: DeliverySessionStatus
  channelType?: string
  expand?: boolean
  limit?: number
}

/**
 * 列出当前 workspace 的投递会话。
 * 支持 status / channelType 过滤，默认 limit=50，最大 200。
 */
export async function listDeliverySessions(
  opts: ListDeliverySessionsOptions,
): Promise<{
  sessions: Array<Record<string, unknown>>
  total: number
  expand: boolean
}> {
  const where: Record<string, unknown> = { workspaceId: opts.workspaceId }
  if (opts.status) where.status = opts.status
  if (opts.channelType) where.channelType = opts.channelType

  const limit = Math.min(opts.limit ?? 50, 200)

  const [rows, total] = await Promise.all([
    prisma.openClawDeliverySession.findMany({
      where,
      orderBy: { updatedAt: "desc" },
      take: limit,
    }),
    prisma.openClawDeliverySession.count({ where }),
  ])

  return {
    sessions: rows.map((r) =>
      toBusinessDeliverySession(r, opts.expand ?? false),
    ),
    total,
    expand: opts.expand ?? false,
  }
}

export interface GetDeliverySessionOptions {
  workspaceId: string
  deliverySessionId: string
  expand?: boolean
}

/**
 * 获取单条投递会话详情，并关联查询对应的认知会话 / 工作流会话。
 *
 * expand=true 时同时返回关联的 HermesCognitiveSession + WorkflowSession 列表。
 */
export async function getDeliverySession(
  opts: GetDeliverySessionOptions,
): Promise<Record<string, unknown> | null> {
  const row = await prisma.openClawDeliverySession.findFirst({
    where: {
      deliverySessionId: opts.deliverySessionId,
      workspaceId: opts.workspaceId,
    },
  })

  if (!row) return null

  const view = toBusinessDeliverySession(row, opts.expand ?? false)

  if (opts.expand) {
    // 关联查询：找出同一 workflowSessionId 下其它会话
    // 注意：OpenClawDeliverySession.workflowSessionId 是字符串字段（非关系字段），
    // 需要单独查询 WorkflowSession 关联（避免 N+1：一次性 Promise.all）
    const [workflowSession, cognitiveSessions] = await Promise.all([
      row.workflowSessionId
        ? prisma.workflowSession.findFirst({
            where: {
              workflowSessionId: row.workflowSessionId,
              workspaceId: opts.workspaceId,
            },
            select: {
              workflowSessionId: true,
              workflowRunId: true,
              status: true,
              taskId: true,
              cognitiveSessionId: true,
            },
          })
        : Promise.resolve(null),
      row.workflowSessionId
        ? prisma.hermesCognitiveSession.findMany({
            where: {
              workspaceId: opts.workspaceId,
              workflowSession: {
                some: {
                  workflowSessionId: row.workflowSessionId,
                },
              },
            },
            select: {
              cognitiveSessionId: true,
              status: true,
              mode: true,
              agentId: true,
            },
          })
        : Promise.resolve([]),
    ])

    return {
      ...view,
      relatedSessions: {
        cognitiveSessions: cognitiveSessions.map((c) => ({
          sessionId: c.cognitiveSessionId,
          status: c.status,
          mode: c.mode,
          agentId: c.agentId,
        })),
        workflowSession,
      },
    }
  }

  return view
}

/**
 * 创建投递会话。
 *
 * 流程：
 * 1. 校验 channelMetadata（若提供）—— 走 ChannelMetadataSchema discriminated union
 * 2. 委托给 session-migration-adapter.writeDeliverySessionDual
 *    → 享受双写 + 重试 + 不一致日志
 * 3. 返回业务语言翻译后的视图
 */
export async function createDeliverySession(
  body: CreateDeliverySessionBody,
  expand = false,
): Promise<Record<string, unknown>> {
  // 1. channelMetadata 校验
  let validatedMetadata: ChannelMetadata | undefined
  if (body.channelMetadata) {
    const parsed = ChannelMetadataSchema.safeParse(body.channelMetadata)
    if (!parsed.success) {
      throw new ChannelMetadataValidationError(
        parsed.error.issues[0]?.message ?? "channelMetadata 校验失败",
      )
    }
    validatedMetadata = parsed.data
  }

  // 2. 委托双写
  const input: DeliverySessionInput = {
    deliverySessionId: body.deliverySessionId,
    workspaceId: body.workspaceId,
    channelType: body.channelType,
    channelId: body.channelId,
    deviceId: body.deviceId,
    connectorIds: body.connectorIds,
    runtimeId: body.runtimeId,
    leaseId: body.leaseId,
    status: body.status ?? "opening",
    userId: body.userId,
    channelMetadata: validatedMetadata as Record<string, unknown> | undefined,
    channelMetadataSchemaVersion:
      body.channelMetadataSchemaVersion ?? CHANNEL_METADATA_SCHEMA_VERSION,
    workflowSessionId: body.workflowSessionId,
  }

  const { deliverySession } = await writeDeliverySessionDual(input)

  logger.info("[SessionsService] 投递会话已创建", {
    service: "sessions-service",
    deliverySessionId: deliverySession.deliverySessionId,
    workspaceId: deliverySession.workspaceId,
    channelType: deliverySession.channelType,
  })

  return toBusinessDeliverySession(deliverySession, expand)
}

/**
 * 更新投递会话（状态 / runtimeId / leaseId / presenceStatus）。
 *
 * 当 status 从非终态 → closed / expired 时，emit session.ended / session.expired 事件。
 */
export async function updateDeliverySession(
  workspaceId: string,
  deliverySessionId: string,
  body: UpdateDeliverySessionBody,
): Promise<Record<string, unknown> | null> {
  const existing = await prisma.openClawDeliverySession.findFirst({
    where: { deliverySessionId, workspaceId },
  })
  if (!existing) return null

  const previousStatus = existing.status

  const updated = await prisma.openClawDeliverySession.update({
    where: { deliverySessionId },
    data: {
      ...(body.status !== undefined ? { status: body.status } : {}),
      ...(body.leaseId !== undefined ? { leaseId: body.leaseId } : {}),
      ...(body.runtimeId !== undefined ? { runtimeId: body.runtimeId } : {}),
      ...(body.presenceStatus !== undefined
        ? { presenceStatus: body.presenceStatus }
        : {}),
      ...(body.status === "closed" || body.status === "expired"
        ? { closedAt: new Date() }
        : {}),
      lastHeartbeatAt: new Date(),
    },
  })

  logger.info("[SessionsService] 投递会话已更新", {
    service: "sessions-service",
    deliverySessionId,
    workspaceId,
    newStatus: updated.status,
    previousStatus,
  })

  // M11.2 / Capability #2：检测状态终结转换并 emit SessionPayload 事件
  // 仅当 status 真正发生终结转换时发射（防止重复刷新触发）
  const terminalTransitions: Array<{
    from: Set<string>;
    to: "closed" | "expired";
    eventType: "session.ended" | "session.expired";
  }> = [
    { from: new Set(["opening", "active", "closing"]), to: "closed", eventType: "session.ended" },
    { from: new Set(["opening", "active", "closing"]), to: "expired", eventType: "session.expired" },
  ]

  if (body.status && body.status !== previousStatus) {
    for (const rule of terminalTransitions) {
      if (rule.to === body.status && rule.from.has(previousStatus)) {
        emitSessionEvent({
          eventType: rule.eventType,
          sessionId: deliverySessionId,
          workspaceId,
          source: "delivery",
          userId: updated.userId ?? undefined,
        })
        break
      }
    }
  }

  return toBusinessDeliverySession(updated, false)
}

/**
 * 删除投递会话（强删除，谨慎使用）。
 */
export async function deleteDeliverySession(
  workspaceId: string,
  deliverySessionId: string,
): Promise<boolean> {
  const existing = await prisma.openClawDeliverySession.findFirst({
    where: { deliverySessionId, workspaceId },
  })
  if (!existing) return false

  await prisma.openClawDeliverySession.delete({
    where: { deliverySessionId },
  })

  logger.info("[SessionsService] 投递会话已删除", {
    service: "sessions-service",
    deliverySessionId,
    workspaceId,
  })

  return true
}

// ============================================================
// 事件流：投递会话关联事件
// ============================================================

/**
 * 获取投递会话关联的事件流（来自 AuditLog，action 以 session. / openclaw.delivery 开头）。
 *
 * 返回事件数量：limit=100 上限。
 */
export async function listDeliverySessionEvents(
  workspaceId: string,
  deliverySessionId: string,
  limit = 50,
): Promise<Array<Record<string, unknown>>> {
  const rows = await prisma.auditLog.findMany({
    where: {
      workspaceId,
      OR: [
        { targetId: deliverySessionId, targetType: "openclaw_delivery_session" },
        { targetId: deliverySessionId, targetType: "orchestration_session" },
      ],
    },
    orderBy: { createdAt: "desc" },
    take: Math.min(limit, 200),
  })

  return rows.map((r) => ({
    eventId: r.id,
    action: r.action,
    actor: r.actor,
    detail: r.detail,
    riskLevel: r.riskLevel,
    occurredAt: r.createdAt.toISOString(),
    /** 业务语言翻译：归类为用户视角事件类型 */
    eventType: classifyAuditAction(r.action),
  }))
}

/** 把技术 AuditAction 翻译为用户视角的事件类别。 */
function classifyAuditAction(action: string): string {
  if (action.startsWith("session.migration.")) return "session_lifecycle"
  if (action.startsWith("openclaw.delivery.")) return "delivery"
  if (action.startsWith("task.dispatch")) return "task"
  if (action.startsWith("connector.execute")) return "connector"
  if (action.startsWith("proposal.")) return "evolution"
  return "system"
}

// ============================================================
// 错误类型
// ============================================================

export class ChannelMetadataValidationError extends Error {
  constructor(message: string) {
    super(`channelMetadata 校验失败: ${message}`)
    this.name = "ChannelMetadataValidationError"
  }
}

export class SessionNotFoundError extends Error {
  constructor(deliverySessionId: string) {
    super(`投递会话不存在: ${deliverySessionId}`)
    this.name = "SessionNotFoundError"
  }
}

// ============================================================
// 认知会话便捷入口（POST /api/openclaw/sessions 接受 kind=cognitive）
// ============================================================

/**
 * 创建认知会话的请求体 schema。
 */
export const CreateCognitiveSessionBodySchema = z.object({
  kind: z.literal("cognitive"),
  cognitiveSessionId: z.string().trim().min(1),
  workspaceId: z.string().trim().min(1),
  orchestratorAgentId: z.string().trim().min(1).optional(),
  subAgentIds: z.array(z.string()).optional(),
  mode: z.string().trim().min(1).optional(),
  goal: z.string().max(2000).optional(),
  inputContext: z.record(z.string(), z.unknown()).optional(),
  status: z.string().trim().min(1).optional(),
  agentId: z.string().trim().min(1).optional(),
  userId: z.string().trim().min(1).optional(),
})
export type CreateCognitiveSessionBody = z.infer<typeof CreateCognitiveSessionBodySchema>

export async function createCognitiveSession(
  body: CreateCognitiveSessionBody,
): Promise<Record<string, unknown>> {
  const input: CognitiveSessionInput = {
    cognitiveSessionId: body.cognitiveSessionId,
    workspaceId: body.workspaceId,
    orchestratorAgentId: body.orchestratorAgentId,
    subAgentIds: body.subAgentIds,
    mode: body.mode,
    goal: body.goal,
    inputContext: body.inputContext,
    status: body.status ?? "initializing",
    agentId: body.agentId,
    userId: body.userId,
  }

  const { cognitiveSession } = await writeCognitiveSessionDual(input)

  return {
    sessionId: cognitiveSession.cognitiveSessionId,
    workspaceId: cognitiveSession.workspaceId,
    mode: cognitiveSession.mode,
    goal: cognitiveSession.goal,
    status: cognitiveSession.status,
    agentId: cognitiveSession.agentId,
    userId: cognitiveSession.userId,
  }
}