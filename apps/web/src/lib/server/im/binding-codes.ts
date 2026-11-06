import { randomInt } from "crypto"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"

const BIND_CODE_TTL_MS = 10 * 60 * 1000

export class BindCodeError extends Error {
  constructor(
    readonly code: "NOT_FOUND" | "EXPIRED" | "ALREADY_BOUND",
    message: string
  ) {
    super(message)
    this.name = "BindCodeError"
  }
}

export function generateBindCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0")
}

export interface ImBindingSummary {
  id: string
  workspaceId: string
  userId: string
  channel: string | null
  platformUserId: string | null
  platformName: string | null
  status: string
  workspaceRole: string
  boundAt: Date | null
  bindCodeExpireAt: Date | null
  createdAt: Date
}

interface ImUserBindingRow {
  id: string
  workspaceId: string
  channel: string | null
  platformUserId: string | null
  platformName: string | null
  userId: string
  workspaceRole: string
  status: string
  bindCode: string | null
  bindCodeExpireAt: Date | null
  boundAt: Date | null
  createdAt: Date
  updatedAt: Date
}

function toSummary(row: ImUserBindingRow): ImBindingSummary {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    userId: row.userId,
    channel: row.channel,
    platformUserId: row.platformUserId,
    platformName: row.platformName,
    status: row.status,
    workspaceRole: row.workspaceRole,
    boundAt: row.boundAt,
    bindCodeExpireAt: row.bindCodeExpireAt,
    createdAt: row.createdAt,
  }
}

export async function createBindingCode(input: {
  workspaceId: string
  userId: string
  workspaceRole: string
}): Promise<{ binding: ImBindingSummary; bindCode: string; reused: boolean }> {
  const now = new Date()
  // 复用未过期 pending 码，避免同用户反复生成堆积
  const reusable = await prisma.imUserBinding.findFirst({
    where: {
      workspaceId: input.workspaceId,
      userId: input.userId,
      status: "pending",
      bindCode: { not: null },
      bindCodeExpireAt: { gt: now },
    },
    orderBy: { bindCodeExpireAt: "desc" },
  })
  if (reusable && reusable.bindCode) {
    return { binding: toSummary(reusable), bindCode: reusable.bindCode, reused: true }
  }

  const bindCode = generateBindCode()
  const created = await prisma.imUserBinding.create({
    data: {
      workspaceId: input.workspaceId,
      userId: input.userId,
      workspaceRole: input.workspaceRole,
      status: "pending",
      bindCode,
      bindCodeExpireAt: new Date(now.getTime() + BIND_CODE_TTL_MS),
    },
  })
  logger.info("[im/binding-codes] 生成绑定码", {
    workspaceId: input.workspaceId,
    userId: input.userId,
    bindingId: created.id,
  })
  return { binding: toSummary(created), bindCode, reused: false }
}

export async function listUserBindings(
  workspaceId: string,
  userId: string
): Promise<ImBindingSummary[]> {
  const rows = await prisma.imUserBinding.findMany({
    where: { workspaceId, userId },
    orderBy: { createdAt: "desc" },
    take: 50,
  })
  return rows.map(toSummary)
}

export async function revokeUserBinding(
  workspaceId: string,
  bindingId: string,
  userId?: string
): Promise<boolean> {
  const result = await prisma.imUserBinding.updateMany({
    where: {
      id: bindingId,
      workspaceId,
      status: { not: "revoked" },
      ...(userId ? { userId } : {}),
    },
    data: { status: "revoked" },
  })
  return result.count > 0
}

export async function consumeBindCode(input: {
  channel: string
  platformUserId: string
  platformName?: string | null
  code: string
}): Promise<ImBindingSummary> {
  const now = new Date()
  const code = input.code.trim()

  const pendingRow = await prisma.imUserBinding.findFirst({
    where: {
      bindCode: code,
      status: "pending",
      bindCodeExpireAt: { gt: now },
    },
    orderBy: { bindCodeExpireAt: "desc" },
  })
  if (!pendingRow) {
    const stale = await prisma.imUserBinding.findFirst({
      where: { bindCode: code, status: "pending" },
    })
    if (stale) {
      throw new BindCodeError("EXPIRED", "绑定码已过期，请在 Web 端重新生成")
    }
    throw new BindCodeError("NOT_FOUND", "绑定码不存在，请核对后重试")
  }

  // 同渠道同平台用户可能存在历史行（revoked/pending），唯一键 [channel, platformUserId]
  // 会阻碍激活新行 —— 复用旧行激活，避免唯一键冲突
  const existingPlatformRow = await prisma.imUserBinding.findUnique({
    where: {
      channel_platformUserId: {
        channel: input.channel,
        platformUserId: input.platformUserId,
      },
    },
  })
  if (existingPlatformRow && existingPlatformRow.status === "active") {
    if (existingPlatformRow.userId === pendingRow.userId) {
      // 同一用户重复绑定：直接返回现有绑定，pending 行保持过期自清理
      return toSummary(existingPlatformRow)
    }
    throw new BindCodeError("ALREADY_BOUND", "该 IM 账号已绑定其他用户，请先在 Web 端解绑")
  }

  const boundAt = new Date()
  const target = existingPlatformRow ?? pendingRow
  try {
    const activated = await prisma.imUserBinding.update({
      where: { id: target.id },
      data: {
        workspaceId: pendingRow.workspaceId,
        userId: pendingRow.userId,
        workspaceRole: pendingRow.workspaceRole,
        channel: input.channel,
        platformUserId: input.platformUserId,
        platformName: input.platformName ?? target.platformName,
        status: "active",
        boundAt,
      },
    })
    // 消费掉的 pending 行不再可用（一次性码）
    if (existingPlatformRow) {
      await prisma.imUserBinding
        .delete({ where: { id: pendingRow.id } })
        .catch((err) => {
          logger.warn("[im/binding-codes] 清理 pending 绑定行失败", {
            bindingId: pendingRow.id,
            error: err instanceof Error ? err.message : String(err),
          })
        })
    }
    logger.info("[im/binding-codes] 绑定完成", {
      workspaceId: activated.workspaceId,
      userId: activated.userId,
      channel: activated.channel,
      bindingId: activated.id,
    })
    return toSummary(activated)
  } catch (err) {
    if (
      typeof err === "object" &&
      err !== null &&
      "code" in err &&
      (err as { code?: string }).code === "P2002"
    ) {
      throw new BindCodeError("ALREADY_BOUND", "该 IM 账号已绑定其他用户，请先在 Web 端解绑")
    }
    throw err
  }
}

/**
 * OAuth 扫码自动绑定：用户在 Web 端发起连接并扫码授权成功后调用，
 * 直接激活「发起人 ↔ 授权账号」的 ImUserBinding，无需再手动输入绑定码。
 *
 * 冲突语义与 consumeBindCode 对齐：
 * - 平台账号已 active 且属于同一用户 → 幂等返回现有绑定
 * - 已 active 且属于其他用户 → ALREADY_BOUND（先在 Web 端解绑）
 */
export async function activateBindingFromOAuth(input: {
  workspaceId: string
  userId: string
  workspaceRole: string
  channel: string
  platformUserId: string
  platformName?: string | null
}): Promise<ImBindingSummary> {
  const existingPlatformRow = await prisma.imUserBinding.findUnique({
    where: {
      channel_platformUserId: {
        channel: input.channel,
        platformUserId: input.platformUserId,
      },
    },
  })
  if (existingPlatformRow && existingPlatformRow.status === "active") {
    if (existingPlatformRow.userId === input.userId) {
      // 同一用户在新工作区重新扫码：把绑定迁到当前工作区（唯一键 [channel, platformUserId]
      // 全平台唯一；不迁移会导致新工作区的消息被判定为「未绑定」或路由回旧工作区）
      if (existingPlatformRow.workspaceId !== input.workspaceId) {
        const moved = await prisma.imUserBinding.update({
          where: { id: existingPlatformRow.id },
          data: {
            workspaceId: input.workspaceId,
            workspaceRole: input.workspaceRole,
            platformName: input.platformName ?? existingPlatformRow.platformName,
            boundAt: new Date(),
          },
        })
        logger.info("[im/binding-codes] OAuth 绑定迁移到当前工作区", {
          bindingId: moved.id,
          fromWorkspaceId: existingPlatformRow.workspaceId,
          toWorkspaceId: input.workspaceId,
          userId: input.userId,
        })
        return toSummary(moved)
      }
      return toSummary(existingPlatformRow)
    }
    throw new BindCodeError("ALREADY_BOUND", "该 IM 账号已绑定其他用户，请先在 Web 端解绑")
  }

  // 复用旧行（历史 revoked/pending 行会占用唯一键 [channel, platformUserId]），
  // 无旧行时优先复用同用户同工作区的 pending 绑定码行（避免堆积），否则新建
  const target =
    existingPlatformRow ??
    (await prisma.imUserBinding.findFirst({
      where: { workspaceId: input.workspaceId, userId: input.userId, status: "pending" },
      orderBy: { bindCodeExpireAt: "desc" },
    }))

  const data = {
    workspaceId: input.workspaceId,
    userId: input.userId,
    workspaceRole: input.workspaceRole,
    channel: input.channel,
    platformUserId: input.platformUserId,
    platformName: input.platformName ?? target?.platformName ?? null,
    status: "active" as const,
    boundAt: new Date(),
    bindCode: null,
    bindCodeExpireAt: null,
  }
  try {
    const activated = target
      ? await prisma.imUserBinding.update({ where: { id: target.id }, data })
      : await prisma.imUserBinding.create({ data })
    logger.info("[im/binding-codes] OAuth 扫码自动绑定完成", {
      workspaceId: activated.workspaceId,
      userId: activated.userId,
      channel: activated.channel,
      bindingId: activated.id,
    })
    return toSummary(activated)
  } catch (err) {
    if (
      typeof err === "object" &&
      err !== null &&
      "code" in err &&
      (err as { code?: string }).code === "P2002"
    ) {
      throw new BindCodeError("ALREADY_BOUND", "该 IM 账号已绑定其他用户，请先在 Web 端解绑")
    }
    throw err
  }
}
