/**
 * B5：Pack 变更幂等执行（Idempotency-Key）
 *
 * 语义：
 *   - 未提供 key：直接执行（行为不变）
 *   - 相同 key + 相同 request hash 且已完成：返回缓存结果（replay）
 *   - 相同 key + 不同 request hash：409 冲突（防 key 复用错配）
 *   - 相同 key 正在执行：409 冲突（客户端应重试/查询）
 *   - 执行失败：标记 failed 并上抛，允许同 key 重试
 *
 * 数据：底座 `IdempotencyKey` 表（B4 基线，TTL 24h）。
 */
import { createHash } from "node:crypto"
import { prisma } from "@/lib/prisma"

export const PACK_IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000
const MAX_STORED_RESPONSE_BYTES = 200_000

export class PackIdempotencyConflictError extends Error {
  readonly code: "idempotency.request_mismatch" | "idempotency.in_progress"

  constructor(code: PackIdempotencyConflictError["code"], message: string) {
    super(message)
    this.name = "PackIdempotencyConflictError"
    this.code = code
  }
}

function hashRequest(request: unknown): string {
  return createHash("sha256").update(JSON.stringify(request ?? null)).digest("hex")
}

export async function runIdempotentPackMutation<T>(input: {
  workspaceId: string
  scope: string
  key: string | null | undefined
  request: unknown
  fn: () => Promise<T>
}): Promise<T> {
  const { workspaceId, scope, fn } = input
  const key = input.key?.trim()
  if (!key) return fn()

  const requestHash = hashRequest(input.request)
  const where = { workspaceId_scope_key: { workspaceId, scope, key } }

  const existing = await prisma.idempotencyKey.findUnique({ where })
  if (existing) {
    if (existing.requestHash !== requestHash) {
      throw new PackIdempotencyConflictError(
        "idempotency.request_mismatch",
        "Idempotency-Key 已用于不同的请求内容",
      )
    }
    if (existing.status === "completed" && existing.responseRef) {
      return JSON.parse(existing.responseRef) as T
    }
    if (existing.status === "in_progress") {
      throw new PackIdempotencyConflictError(
        "idempotency.in_progress",
        "相同 Idempotency-Key 的请求正在执行，请稍后重试",
      )
    }
    // failed / expired：重置后重试
    await prisma.idempotencyKey.update({
      where: { id: existing.id },
      data: {
        status: "in_progress",
        requestHash,
        responseRef: null,
        expiresAt: new Date(Date.now() + PACK_IDEMPOTENCY_TTL_MS),
      },
    })
  } else {
    try {
      await prisma.idempotencyKey.create({
        data: {
          workspaceId,
          scope,
          key,
          requestHash,
          status: "in_progress",
          expiresAt: new Date(Date.now() + PACK_IDEMPOTENCY_TTL_MS),
        },
      })
    } catch (error) {
      // 并发 create 冲突：交由下一次重试读取现有记录
      const message = error instanceof Error ? error.message : String(error)
      if (!message.includes("Unique constraint") && !message.includes("P2002")) throw error
      throw new PackIdempotencyConflictError(
        "idempotency.in_progress",
        "相同 Idempotency-Key 的请求正在执行，请稍后重试",
      )
    }
  }

  try {
    const result = await fn()
    const serialized = JSON.stringify(result ?? null)
    const responseRef =
      serialized.length > MAX_STORED_RESPONSE_BYTES
        ? JSON.stringify({ truncated: true, note: "响应超过幂等缓存上限，未缓存完整结果" })
        : serialized
    await prisma.idempotencyKey.update({
      where,
      data: { status: "completed", responseRef },
    })
    return result
  } catch (error) {
    await prisma.idempotencyKey
      .update({ where, data: { status: "failed" } })
      .catch(() => undefined)
    throw error
  }
}
