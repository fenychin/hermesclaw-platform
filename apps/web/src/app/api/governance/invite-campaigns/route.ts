/**
 * POST /api/governance/invite-campaigns
 * GET  /api/governance/invite-campaigns
 *
 * 三域归属：Hermes / Governance
 *
 * 创建 InviteCampaign：
 *   - 低风险（默认 BudgetPolicy + recipients < 阈值）：事务内创建 Campaign(ACTIVE)
 *     并批量签发 InviteToken；rawToken 通过 redeemUrl 一次性回显
 *   - 高风险（非默认 / recipients >= 阈值）：创建 Campaign(PENDING_APPROVAL)
 *     + ApprovalCheckpoint(requiredSigners=OWNER 真实 userId[])。
 *     按 P0 决策，审批通过后**不**签发 token（TOKEN_DELIVERY_NOT_AVAILABLE_IN_P0）
 *
 * RBAC：POST + GET 至少 ADMIN
 */

import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"
import crypto from "node:crypto"
import { prisma } from "@/lib/prisma"
// P6-3：默认运营行业包收敛为运行时配置（环境变量 DEFAULT_INDUSTRY_PACK_ID）
import { DEFAULT_PACK_ID } from "@/lib/server/industry-pack-defaults"
import { ApprovalTriggerReason } from "@orrix/agent-os/event-contracts"
import {
  withRBAC,
} from "@/lib/server/api-handler"
import {
  CreateInviteCampaignRequestSchema,
  InviteCampaignStatus,
  type CreateInviteCampaignResponse,
  AuditAction,
  normalizeEmail,
  INVITE_CAMPAIGN_CREATE_APPROVAL_TYPE,
} from "@orrix/agent-os/event-contracts"
import {
  decideOwnerApproval,
  resolveOwnerUserIds,
} from "@/lib/server/invite/requires-owner-approval"
import {
  generateRawToken,
  hashToken,
  fingerprintEmail,
} from "@/lib/server/invite/token-hash"
import { encryptRecipientBatch, encryptRecipient } from "@/lib/server/invite/recipient-crypto"
import { createApprovalCheckpoint } from "@/lib/server/approval"
import { PROPOSAL_APPROVAL_EXPIRY_MS } from "@/lib/server/approval"

function getBaseUrl(req: NextRequest): string {
  // 优先环境变量
  if (process.env.NEXT_PUBLIC_BASE_URL) return process.env.NEXT_PUBLIC_BASE_URL
  // 退化从 request URL 推导
  const u = new URL(req.url)
  return `${u.protocol}//${u.host}`
}

function buildRedeemUrl(baseUrl: string, rawToken: string): string {
  return `${baseUrl}/invite/redeem?token=${encodeURIComponent(rawToken)}`
}

export const POST = withRBAC(
  async (request, ctx) => {
    const actor = ctx.userId ?? "system"
    const nextReq = request as unknown as NextRequest

    const body = await request.json().catch(() => null)
    const parsed = CreateInviteCampaignRequestSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json(
        {
          success: false,
          error: "INVALID_INPUT",
          message: "请求参数校验失败",
          details: parsed.error.issues,
        },
        { status: 400 },
      )
    }
    const input = parsed.data

    // 1a. P1：校验 targetScenarioIds 引用了合法的 ScenarioPack
    // P6-3：默认运营行业包收敛为运行时配置（环境变量 DEFAULT_INDUSTRY_PACK_ID）
    const { resolveScenarioRef } = await import(
      "@orrix/agent-os/sdk"
    )
    for (const scenarioRef of input.targetScenarioIds) {
      const resolution = resolveScenarioRef(scenarioRef, DEFAULT_PACK_ID)
      if (!resolution.resolved) {
        return NextResponse.json(
          {
            success: false,
            error: "SCENARIO_PACK_INVALID",
            message: `ScenarioPack '${scenarioRef}' 无法解析`,
            details: resolution.errors,
          },
          { status: 400 },
        )
      }
    }

    // 1. 校验 BudgetPolicy 存在并属于当前 workspace
    const policy = await prisma.budgetPolicy.findUnique({
      where: { policyId: input.budgetPolicyId },
      select: { workspaceId: true, isDefault: true },
    })
    if (!policy || policy.workspaceId !== ctx.workspaceId) {
      return NextResponse.json(
        {
          success: false,
          error: "BUDGET_POLICY_NOT_FOUND",
          message: "指定的 BudgetPolicy 不存在或不属于当前 workspace",
        },
        { status: 404 },
      )
    }

    // 2. 判定是否需 OWNER 审批
    const decision = await decideOwnerApproval(
      ctx.workspaceId,
      input.budgetPolicyId,
      input.emailRecipients.length,
    )

    // 3a. 高风险分支：返回 202 + ApprovalCheckpoint
    if (decision.kind === "owner-approval-required") {
      // 解析 OWNER 真实 userId 列表作为 requiredSigners
      const ownerUserIds = await resolveOwnerUserIds(ctx.workspaceId)
      if (ownerUserIds.length === 0) {
        return NextResponse.json(
          {
            success: false,
            error: "NO_OWNER_AVAILABLE",
            message: "当前 workspace 没有 OWNER 成员，无法处理审批链",
          },
          { status: 409 },
        )
      }

      try {
        const checkpoint = await prisma.$transaction(async (tx) => {
          const expiresAt = new Date(Date.now() + PROPOSAL_APPROVAL_EXPIRY_MS)
          // 创建 Campaign(PENDING_APPROVAL)
          // emailRecipients 仅存 emailFingerprint 数组（不存明文 email）
          const campaign = await tx.inviteCampaign.create({
            data: {
              workspaceId: ctx.workspaceId,
              name: input.name,
              targetScenarioIds: JSON.stringify(input.targetScenarioIds),
              budgetPolicyId: input.budgetPolicyId,
              workspaceTemplateId: input.workspaceTemplateId ?? null,
              emailRecipients: JSON.stringify(
                input.emailRecipients.map((e) => fingerprintEmail(e)),
              ),
              expiresAt: new Date(input.expiresAt),
              status: "PENDING_APPROVAL",
              createdBy: actor,
            },
          })
          await tx.auditLog.create({
            data: {
              workspaceId: ctx.workspaceId,
              actor,
              action: AuditAction.INVITE_CAMPAIGN_CREATE,
              targetType: "InviteCampaign",
              targetId: campaign.campaignId,
              detail: `创建 InviteCampaign (高风险, PENDING_APPROVAL): name=${input.name}, recipientCount=${input.emailRecipients.length}, policyId=${input.budgetPolicyId}`,
              riskLevel: "high",
              status: "success",
              contextSnapshot: {
                requiresOwnerApproval: true,
                ownerUserIds,
                budgetPolicyIsDefault: policy.isDefault,
                recipientCount: input.emailRecipients.length,
                recipientFingerprints: input.emailRecipients.map((e) =>
                  fingerprintEmail(e),
                ),
              },
            },
          })

          // P1 PII 整改：高风险路径把原始 email 加密存储到 InviteRecipientBatch
          //   ApprovalCheckpoint.inputSnapshot 仅引用 batchId + fingerprint set
          //   原始 email 不进入 ApprovalCheckpoint（避免 checkpoint.snapshot 含 PII）
          const normalizedEmails = input.emailRecipients.map((e) =>
            normalizeEmail(e),
          )
          const batchEncrypted = encryptRecipientBatch(normalizedEmails)
          const fingerprintSet = JSON.stringify(
            normalizedEmails
              .map((e) => fingerprintEmail(e))
              .sort(),
          )
          const batch = await tx.inviteRecipientBatch.create({
            data: {
              workspaceId: ctx.workspaceId,
              campaignId: campaign.campaignId,
              batchEncrypted,
              fingerprintSet,
              count: normalizedEmails.length,
              approvalCheckpointId: null, // 创建 checkpoint 后回填
              createdBy: actor,
            },
          })

          // 创建 ApprovalCheckpoint（用既有 createApprovalCheckpoint 函数）
          // PII 整改：inputSnapshot 仅引用 batchId 与 fingerprint set，绝不含原始 email
          const acp = await createApprovalCheckpoint(
            {
              workspaceId: ctx.workspaceId,
              triggerReason: ApprovalTriggerReason.MANUAL_ESCALATION,
              riskLevel: "medium",
              automationLevel: "L2",
              actionSummary: `InviteCampaign 创建审批：${input.name}`,
              inputSnapshot: {
                type: INVITE_CAMPAIGN_CREATE_APPROVAL_TYPE,
                campaignId: campaign.campaignId,
                campaignName: input.name,
                budgetPolicyId: input.budgetPolicyId,
                emailRecipientsCount: input.emailRecipients.length,
                // PII 整改：仅引用 batchId + fingerprint set，原始 email 不入 snapshot
                recipientBatchId: batch.batchId,
                emailRecipientsFingerprints: normalizedEmails.map((e) =>
                  fingerprintEmail(e),
                ),
                targetScenarioIds: input.targetScenarioIds,
              },
              policySnapshotVersion: "1.0.0",
              expiresAt,
              requiredSigners: ownerUserIds,
              creator: actor,
            },
            {
              writeAuditLog: async () => {
                // createApprovalCheckpoint 内部已经走 AuditAction.APPROVAL_REQUESTED；
                // 此处不重复写。
              },
            },
          )

          // 回填 batch 的 approvalCheckpointId
          await tx.inviteRecipientBatch.update({
            where: { batchId: batch.batchId },
            data: { approvalCheckpointId: acp.checkpointId },
          })

          // 记录 AuditLog：batch 创建
          await tx.auditLog.create({
            data: {
              workspaceId: ctx.workspaceId,
              actor,
              action: AuditAction.INVITE_CAMPAIGN_CREATE,
              targetType: "InviteRecipientBatch",
              targetId: batch.batchId,
              detail: `加密存储收件人 batch (PII 整改): batchId=${batch.batchId}, count=${batch.count}, approvalCheckpointId=${acp.checkpointId}`,
              riskLevel: "medium",
              status: "success",
              contextSnapshot: {
                campaignId: campaign.campaignId,
                fingerprintCount: batch.count,
                approvalCheckpointId: acp.checkpointId,
                piiProtection: "AES-GCM-encrypted blob",
              },
            },
          })

          return { campaign, acp, batch }
        })

        const bodyResp: CreateInviteCampaignResponse = {
          campaignId: checkpoint.campaign.campaignId,
          status: "PENDING_APPROVAL",
          approvalCheckpointId: checkpoint.acp.checkpointId,
          inviteTokens: [],
          tokenDeliveryStatus: "TOKEN_DELIVERY_NOT_AVAILABLE_IN_P0",
        }
        return NextResponse.json(bodyResp, { status: 202 })
      } catch (error) {
        console.error("[POST /api/governance/invite-campaigns] owner-approval failed", error)
        return NextResponse.json(
          {
            success: false,
            error: "INVITE_CAMPAIGN_CREATE_FAILED",
            message: "InviteCampaign 审批创建失败",
          },
          { status: 500 },
        )
      }
    }

    // 3b. 低风险分支：直签发 token
    try {
      const baseUrl = getBaseUrl(nextReq)
      // 规范化 + 去重 email
      const emails = Array.from(
        new Set(input.emailRecipients.map((e) => normalizeEmail(e))),
      )
      const result = await prisma.$transaction(async (tx) => {
        // 创建 Campaign(ACTIVE)
        const campaign = await tx.inviteCampaign.create({
          data: {
            workspaceId: ctx.workspaceId,
            name: input.name,
            targetScenarioIds: JSON.stringify(input.targetScenarioIds),
            budgetPolicyId: input.budgetPolicyId,
            workspaceTemplateId: input.workspaceTemplateId ?? null,
            emailRecipients: JSON.stringify(
              emails.map((e) => fingerprintEmail(e)),
            ),
            expiresAt: new Date(input.expiresAt),
            status: "ACTIVE",
            createdBy: actor,
          },
        })
        await tx.auditLog.create({
          data: {
            workspaceId: ctx.workspaceId,
            actor,
            action: AuditAction.INVITE_CAMPAIGN_CREATE,
            targetType: "InviteCampaign",
            targetId: campaign.campaignId,
            detail: `创建 InviteCampaign (低风险, ACTIVE): name=${input.name}, recipientCount=${emails.length}, policyId=${input.budgetPolicyId}`,
            riskLevel: "medium",
            status: "success",
            contextSnapshot: {
              requiresOwnerApproval: false,
              budgetPolicyIsDefault: true,
              recipientCount: emails.length,
            },
          },
        })

        // 批量签发 token
        const tokens: Array<{ tokenId: string; emailFingerprint: string; redeemUrl: string }> = []
        for (const email of emails) {
          const rawToken = generateRawToken()
          const tokenHash = hashToken(rawToken)
          const fp = fingerprintEmail(email)
          // P1.x：同步加密存储 rawToken，使授权人可重新取回 redeemUrl
          // 复用 INVITE_RECIPIENT_KEY；与 email outbox 共用同一密钥
          const rawTokenEncrypted = encryptRecipient(rawToken)
          const tokenRow = await tx.inviteToken.create({
            data: {
              campaignId: campaign.campaignId,
              email,
              emailFingerprint: fp,
              tokenHash,
              rawTokenEncrypted,
              expiresAt: new Date(input.expiresAt),
              singleUse: true,
              status: "ISSUED",
            },
          })
          await tx.auditLog.create({
            data: {
              workspaceId: ctx.workspaceId,
              actor,
              action: AuditAction.INVITE_TOKEN_ISSUE,
              targetType: "InviteToken",
              targetId: tokenRow.tokenId,
              detail: `签发 InviteToken: campaignId=${campaign.campaignId}`,
              riskLevel: "low",
              status: "success",
              contextSnapshot: {
                campaignId: campaign.campaignId,
                emailFingerprint: fp,
              },
            },
          })
          tokens.push({
            tokenId: tokenRow.tokenId,
            emailFingerprint: fp,
            redeemUrl: buildRedeemUrl(baseUrl, rawToken),
          })
        }

        // P1：批量插入 InviteEmailOutbox（PENDING 邮件待发）
        // PII 整改：原始 email 仅以 AES-GCM 加密 blob 持久化（recipientEncrypted）
        const emailOutboxRows: Array<{ outboxId: string; emailFingerprint: string }> = []
        for (const email of emails) {
          const fp = fingerprintEmail(email)
          const normalizedEmail = normalizeEmail(email)
          const recipientTokenId =
            tokens.find((t) => t.emailFingerprint === fp)?.tokenId ?? ""
          const outboxId = `email-${crypto.randomUUID()}`
          const emailTaskId = `task-email-${crypto.randomUUID()}`
          await tx.inviteEmailOutbox.create({
            data: {
              outboxId,
              workspaceId: ctx.workspaceId,
              campaignId: campaign.campaignId,
              tokenId: recipientTokenId,
              recipientFingerprint: fp,
              recipientEncrypted: encryptRecipient(normalizedEmail),
              taskId: emailTaskId,
              status: "PENDING",
              attemptCount: 0,
              idempotencyKey: `invite-email:${campaign.campaignId}:${recipientTokenId}`,
            },
          })
          emailOutboxRows.push({ outboxId, emailFingerprint: fp })
        }

        // P1 AuditLog
        if (emailOutboxRows.length > 0) {
          await tx.auditLog.create({
            data: {
              workspaceId: ctx.workspaceId,
              actor,
              action: AuditAction.INVITE_EMAIL_OUTBOX_CREATED,
              targetType: "InviteCampaign",
              targetId: campaign.campaignId,
              detail: `创建 InviteEmailOutbox: campaignId=${campaign.campaignId}, count=${emailOutboxRows.length}`,
              riskLevel: "medium",
              status: "success",
              contextSnapshot: {
                campaignId: campaign.campaignId,
                emailOutboxCount: emailOutboxRows.length,
              },
            },
          })
        }

        return { campaign, tokens }
      })

      const bodyResp: CreateInviteCampaignResponse = {
        campaignId: result.campaign.campaignId,
        status: "ACTIVE",
        inviteTokens: result.tokens,
        tokenDeliveryStatus: "AVAILABLE",
      }
      return NextResponse.json(bodyResp, { status: 201 })
    } catch (error) {
      console.error("[POST /api/governance/invite-campaigns] low-risk failed", error)
      return NextResponse.json(
        {
          success: false,
          error: "INVITE_CAMPAIGN_CREATE_FAILED",
          message: "InviteCampaign 创建失败",
        },
        { status: 500 },
      )
    }
  },
  "ADMIN",
  { requireGlobalAdmin: true },
)

export const GET = withRBAC(
  async (request: Request, ctx) => {
    try {
      const url = new URL(request.url)
      const includeArchived =
        url.searchParams.get("includeArchived") === "true"

      // 修复 workspace 隔离过度：审批通过后创建的 InviteCampaign 存在于
      // 用户独立 workspace（ws-user-{uuid}）下，不在管理员 workspace 下。
      // 若仅按 ctx.workspaceId 过滤，管理员看不到自己审批过的邀约，无法管理。
      // 解决方案：通过 WaitlistEntry.approvedCampaignId 反向关联，
      // 把管理员 workspace 下的 WaitlistEntry 已通过的 campaign 一并查出。
      const waitlistLinks = await prisma.waitlistEntry.findMany({
        where: {
          workspaceId: ctx.workspaceId,
          status: "APPROVED",
          approvedCampaignId: { not: null },
        },
        select: { approvedCampaignId: true },
      })
      const crossWorkspaceCampaignIds = waitlistLinks
        .map((w) => w.approvedCampaignId!)
        .filter(Boolean)

      const campaigns = await prisma.inviteCampaign.findMany({
        where: {
          OR: [
            {
              workspaceId: ctx.workspaceId,
              // 默认隐藏已归档（archivedAt IS NOT NULL 即视为已归档）；
              // includeArchived=true 时不过滤，列表 UI 提供 toggle 切换
              ...(includeArchived ? {} : { archivedAt: null }),
            },
            // 跨 workspace 邀约：通过 WaitlistEntry 关联的被审批通过的 campaign
            // —— 这些 campaign 在用户独立 workspace 下，但管理员需要管理
            ...(crossWorkspaceCampaignIds.length > 0
              ? [{ campaignId: { in: crossWorkspaceCampaignIds } }]
              : []),
          ],
        },
        orderBy: { createdAt: "desc" },
        include: {
          tokens: {
            select: {
              tokenId: true,
              email: true,
              emailFingerprint: true,
              status: true,
              expiresAt: true,
              redeemedAt: true,
              redeemedByUserId: true,
              revokedAt: true,
              // P2 修复断点 E：关联 TesterWorkspaceBinding 以取 bindingId
              // 原前端链接用 tokenId 跳转 /invite-onboarding/[bindingId] 导致 404
              bindings: {
                select: { bindingId: true },
                take: 1,
              },
            },
          },
        },
      })
      return NextResponse.json(
        {
          success: true,
          campaigns: campaigns.map((c) => ({
            campaignId: c.campaignId,
            workspaceId: c.workspaceId,
            name: c.name,
            targetScenarioIds: JSON.parse(c.targetScenarioIds || "[]"),
            budgetPolicyId: c.budgetPolicyId,
            workspaceTemplateId: c.workspaceTemplateId,
            emailRecipients: JSON.parse(c.emailRecipients || "[]"),
            expiresAt: c.expiresAt.toISOString(),
            status: c.status,
            createdBy: c.createdBy,
            createdAt: c.createdAt.toISOString(),
            approvedAt: c.approvedAt?.toISOString() ?? null,
            approvedBy: c.approvedBy,
            closedAt: c.closedAt?.toISOString() ?? null,
            closedReason: c.closedReason,
            archivedAt: c.archivedAt?.toISOString() ?? null,
            archivedBy: c.archivedBy ?? null,
            archivedPrevStatus: c.archivedPrevStatus ?? null,
            // 修复 M-05 过度：恢复 token.email 返回。
            // —— 原修复意图：防止 ADMIN session 被劫持后批量导出邮箱。
            // —— 但本接口本身就是 ADMIN 权限，且详情页也复用此接口，
            //    剥光 email 后详情页 TokenRow 无法显示用户账号，管理员无法管理。
            // —— 兼顾管理便利与安全：保留 email 用于管理界面展示，
            //    批量导出场景由前端 UI 控制（不提供批量导出按钮）。
            tokens: c.tokens.map((t) => ({
              tokenId: t.tokenId,
              email: t.email,
              emailFingerprint: t.emailFingerprint,
              status: t.status,
              expiresAt: t.expiresAt.toISOString(),
              redeemedAt: t.redeemedAt?.toISOString() ?? null,
              redeemedByUserId: t.redeemedByUserId,
              revokedAt: t.revokedAt?.toISOString() ?? null,
              // P2 修复断点 E：扁平化 bindingId 供前端跳转使用
              bindingId: t.bindings?.[0]?.bindingId ?? null,
            })),
          })),
        },
        { status: 200 },
      )
    } catch (error) {
      console.error("[GET /api/governance/invite-campaigns] failed", error)
      return NextResponse.json(
        {
          success: false,
          error: "INVITE_CAMPAIGN_LIST_FAILED",
          message: "InviteCampaign 列表查询失败",
        },
        { status: 500 },
      )
    }
  },
  "ADMIN",
  { requireGlobalAdmin: true },
)
