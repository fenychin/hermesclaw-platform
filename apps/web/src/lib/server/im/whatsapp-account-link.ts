/**
 * WhatsApp 扫码成功后的账号落库（幂等）
 *
 * 单部署只有一个 WhatsApp 个人号（网关 openclaw_state 卷唯一）。本模块把
 * 「跨工作区冲突检查 → upsert ImChannelAccount → 审计」收敛到一处，供
 * `/login/wait`（扫码成功）与 `/status`（网关已连、本工作区尚无账号行时的
 * 对账）复用，避免两套写入逻辑漂移。
 *
 * @module im/whatsapp-account-link
 */

import { logger } from "@/lib/logger"
import { prisma } from "@/lib/prisma"
import { writeAuditLog } from "@/lib/server/audit"
import { upsertChannelAccount, type ChannelAccountSummary } from "./channel-accounts"

export class WhatsAppWorkspaceConflictError extends Error {
  constructor(public readonly conflictWorkspaceId: string) {
    super(
      "该 WhatsApp 号码已绑定到其他工作区。请先到原工作区「IM 渠道 → WhatsApp → 断开连接」，再回到本工作区扫码",
    )
    this.name = "WhatsAppWorkspaceConflictError"
  }
}

export interface EnsureWhatsAppAccountInput {
  workspaceId: string
  actor: string
  /** 网关回读的 E.164；缺失时写空凭据（仍可建立账号行） */
  phone: string | null
  /** 网关账号 ID（默认 default，仅入审计） */
  accountId?: string
  /** 审计 detail 前缀（区分扫码成功 / 状态对账） */
  source: "qr.login.wait" | "status.reconcile"
}

/** 冲突检查 + upsert + 审计；跨工作区冲突抛 WhatsAppWorkspaceConflictError */
export async function ensureWhatsAppAccountLinked(
  input: EnsureWhatsAppAccountInput,
): Promise<ChannelAccountSummary> {
  const foreign = await prisma.imChannelAccount.findFirst({
    where: {
      channel: "whatsapp",
      purpose: "personal",
      workspaceId: { not: input.workspaceId },
    },
    select: { workspaceId: true },
  })
  if (foreign) {
    await writeAuditLog({
      actor: input.actor,
      action: "im.channel.upserted",
      targetType: "ImChannelAccount",
      targetId: "whatsapp",
      detail: "WhatsApp 已连通，但号码已被其他工作区占用，拒绝落库",
      riskLevel: "medium",
      workspaceId: input.workspaceId,
      contextSnapshot: {
        channel: "whatsapp",
        action: input.source,
        conflictWorkspaceId: foreign.workspaceId,
      },
    }).catch(() => {})
    throw new WhatsAppWorkspaceConflictError(foreign.workspaceId)
  }

  const account = await upsertChannelAccount({
    workspaceId: input.workspaceId,
    channel: "whatsapp",
    purpose: "personal",
    credentials: input.phone ? { phone: input.phone } : {},
    enabled: true,
    ingressMode: "gateway",
  })

  await writeAuditLog({
    actor: input.actor,
    action: "im.channel.upserted",
    targetType: "ImChannelAccount",
    targetId: account.id,
    detail: `WhatsApp 个人号已连接${input.phone ? `（${input.phone}）` : ""}`,
    riskLevel: "medium",
    workspaceId: input.workspaceId,
    contextSnapshot: {
      channel: "whatsapp",
      action: input.source,
      accountId: input.accountId ?? "default",
      phone: input.phone ?? null,
    },
  }).catch((err) => {
    logger.error("[im/whatsapp-account-link] 审计写入失败", {
      error: err instanceof Error ? err.message : String(err),
    })
  })

  return account
}
