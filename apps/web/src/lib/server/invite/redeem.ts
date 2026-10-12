/**
 * Redeem Transaction —— Stage 4 P0（Stage 7 注释完善）
 *
 * 三域归属：Hermes / Governance
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 事务原子性边界（Stage 7 G.5 修复）
 * ═══════════════════════════════════════════════════════════════════════════
 *
 * 整个 redeemTransaction 的 6 步全部包裹在单一 prisma.$transaction 内；
 * 任一 Prisma 写失败（DB 异常、约束冲突、Prisma Client 抛错）→ 整个事务回滚：
 *   - Workspace / WorkspaceMember / TesterWorkspaceBinding 全部不写入
 *   - TaskEnvelope / InviteOnboardingOutbox 不写入
 *   - 3 类 AuditLog 不写入
 *
 * 关键决策：条件 UPDATE InviteToken 在事务**最前**执行：
 *   - 成功：1 行变 REDEEMED，后续 5 步全部在同一事务内提交
 *   - 失败（0 行）：直接 return race-lost / token-not-issued，不写后续 5 步
 *
 * 与此事务**无关**的副作用（NOT in scope）：
 *   - dispatchEnvelope 不在事务内调用（按 Q1 决策：outbox PENDING 由 cron tick
 *     异步消费；事务内调用 dispatcher 会引入跨事务副作用，无法可靠回滚）
 *   - WorkflowRun / ExecutionEvent 不在此事务内创建（consumer tick 处理）
 *
 * 与此事务**相关的副作用**：
 *   - redeemTransaction 由 caller（route handler）调用；route handler 捕获
 *     catch 异常时**主动反向 UPDATE** Token 复原（rollback-on-fail，见
 *     apps/web/src/app/api/governance/invite-tokens/redeem/route.ts）。
 *     注意：route 的反向 UPDATE 不在原事务内（事务已失败），但效果是
 *     把 Token 状态从 REDEEMED 恢复为 ISSUED，让用户能重试。
 *
 * ═══════════════════════════════════════════════════════════════════════════
 * 六步原子事务
 * ═══════════════════════════════════════════════════════════════════════════
 *   1. 条件 UPDATE InviteToken: ISSUED → REDEEMED（防并发双花）
 *   2. Insert Workspace (kind=TESTER)
 *   3. Insert WorkspaceMember (workspaceId, userId, role=MEMBER)
 *   4. Insert TesterWorkspaceBinding
 *   5. Insert TaskEnvelope (idempotencyKey=outbox-{outboxId})
 *   6. Insert InviteOnboardingOutbox (status=PENDING)
 *   + 3 类 AuditLog（tester.workspace.create / tester.binding.create /
 *                    invite.token.redeem）
 *
 * 全部在 prisma.$transaction 内；任一失败 → 全 rollback（Token 保持 ISSUED 可重试）。
 * 不调 dispatchEnvelope（Q1 决策：事务内不调 dispatcher）。
 *
 * ═══════════════════════════════════════════════════════════════════════════
 */

import crypto from "node:crypto"
import { prisma } from "@/lib/prisma"
import type { Prisma } from "@/generated/prisma-v3/client"
import { TaskEnvelopeSchema } from "@orrix/agent-os/event-contracts"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { fingerprintEmail } from "@/lib/server/invite/token-hash"

export interface RedeemInput {
  tokenId: string
  userId: string
  email: string
}

export type RedeemResult =
  | {
      kind: "success"
      workspaceId: string
      bindingId: string
      onboardingTaskId: string
      outboxId: string
      role: "MEMBER"
    }
  | {
      kind: "race-lost"
      tokenId: string
    }
  | {
      kind: "token-not-issued"
      tokenId: string
    }
  | {
      kind: "campaign-not-active"
      campaignId: string
      status: string
    }

const ONBOARDING_TASK_ACTION_TYPE = "invite.onboarding.greeting"

/**
 * 执行六步原子兑换事务。
 * 必须在 caller 已完成 session/emailVerified/email-match 前置校验后调用。
 */
export async function redeemTransaction(input: RedeemInput): Promise<RedeemResult> {
  const { tokenId, userId, email } = input
  const emailFingerprint = fingerprintEmail(email)
  // P2 断点G修复：端到端 traceId，贯穿 TaskEnvelope + Outbox + AuditLog
  const traceId = crypto.randomUUID()
  // P2 断点I修复：outbox 绝对超时（24h），超过则 consumer 标记 FAILED
  const deadlineAt = new Date(Date.now() + 24 * 60 * 60 * 1000)

  return await prisma.$transaction(async (tx) => {
    // 1. 条件 UPDATE Token: ISSUED → REDEEMED（防并发）
    const tokenUpdate = await tx.inviteToken.updateMany({
      where: {
        tokenId,
        status: "ISSUED",
      },
      data: {
        status: "REDEEMED",
        redeemedAt: new Date(),
        redeemedByUserId: userId,
      },
    })

    if (tokenUpdate.count === 0) {
      // 已被并发请求或状态已变更
      const latest = await tx.inviteToken.findUnique({
        where: { tokenId },
        select: { status: true },
      })
      if (!latest || latest.status !== "ISSUED") {
        return { kind: "token-not-issued", tokenId }
      }
      return { kind: "race-lost", tokenId }
    }

    // 取 token + campaign 关联信息
    const tokenRow = await tx.inviteToken.findUnique({
      where: { tokenId },
      select: {
        campaignId: true,
        campaign: {
          select: { campaignId: true, workspaceId: true, status: true, expiresAt: true },
        },
      },
    })
    if (!tokenRow) {
      // 极端：被并发删除；理论上 condition update 已锁住
      throw new Error("InviteToken 不存在")
    }

    // 二次校验 campaign 状态（防御性）
    if (tokenRow.campaign.status !== "ACTIVE") {
      return {
        kind: "campaign-not-active",
        campaignId: tokenRow.campaignId,
        status: tokenRow.campaign.status,
      }
    }

    // 二次校验 campaign 是否已过期（弥补 sweep-expiry 定时任务窗口期）
    if (tokenRow.campaign.expiresAt.getTime() < Date.now()) {
      return {
        kind: "campaign-not-active",
        campaignId: tokenRow.campaignId,
        status: "EXPIRED",
      }
    }

    const parentWorkspaceId = tokenRow.campaign.workspaceId

    // 2. Insert Workspace (kind=TESTER)
    const workspaceId = `ws-tester-${crypto.randomUUID()}`
    await tx.workspace.create({
      data: {
        id: workspaceId,
        name: `Tester Workspace (${emailFingerprint.slice(0, 8)})`,
        plan: "free",
        kind: "TESTER",
        automationLevel: "L1",
        status: "active",
      },
    })

    // 3. Insert WorkspaceMember (role=MEMBER)
    await tx.workspaceMember.create({
      data: {
        workspaceId,
        userId,
        role: "MEMBER",
      },
    })

    // 4. Insert TesterWorkspaceBinding
    const bindingId = `binding-${crypto.randomUUID()}`
    await tx.testerWorkspaceBinding.create({
      data: {
        bindingId,
        userId,
        workspaceId,
        campaignId: tokenRow.campaignId,
        tokenId,
        role: "MEMBER",
        status: "ACTIVE",
      },
    })

    // 5. Insert TaskEnvelope (idempotencyKey=outbox-{outboxId})
    //   outboxId 先生成，保证 envelope 与 outbox 用同一 idempotencyKey
    const outboxId = `outbox-${crypto.randomUUID()}`
    const taskId = `task-${crypto.randomUUID()}`
    const workflowRunId = `run-${crypto.randomUUID()}`

    const envelope = TaskEnvelopeSchema.parse({
      taskId,
      workflowRunId,
      workspaceId,
      industryId: "general", // 不挂 Industry Pack
      agentId: "__onboarding__", // 通用占位 agent
      actionType: ONBOARDING_TASK_ACTION_TYPE,
      input: {
        kind: "onboarding.greeting",
        userId,
        bindingId,
        workspaceId,
        campaignId: tokenRow.campaignId,
      },
      automationLevel: "L1",
      riskLevel: "low",
      idempotencyKey: `outbox-${outboxId}`, // 与 outbox id 对齐防重
      callbackTarget: "workflow-callback",
      policySnapshotVersion: "1.0.0",
      version: "1.0.0",
    })

    await tx.taskEnvelope.create({
      data: {
        taskId: envelope.taskId,
        workflowRunId: envelope.workflowRunId,
        workspaceId: envelope.workspaceId,
        industryId: envelope.industryId ?? null,
        agentId: envelope.agentId ?? null,
        actionType: envelope.actionType,
        input: envelope.input as Prisma.InputJsonValue, // Prisma Json 字段
        automationLevel: envelope.automationLevel,
        riskLevel: envelope.riskLevel,
        idempotencyKey: envelope.idempotencyKey,
        callbackTarget: envelope.callbackTarget ?? null,
        policySnapshotVersion: envelope.policySnapshotVersion,
        version: envelope.version,
        traceId, // P2 断点G修复：端到端 traceId
        status: "pending",
      },
    })

    // 6. Insert InviteOnboardingOutbox (status=PENDING)
    await tx.inviteOnboardingOutbox.create({
      data: {
        outboxId,
        workspaceId,
        userId,
        campaignId: tokenRow.campaignId,
        tokenId,
        taskId,
        workflowRunId: null, // 派发成功后由 consumer 写入
        status: "PENDING",
        attemptCount: 0,
        traceId, // P2 断点G修复：端到端 traceId
        deadlineAt, // P2 断点I修复：绝对超时
      },
    })

    // 三类审计
    await tx.auditLog.create({
      data: {
        workspaceId,
        actor: userId,
        action: AuditAction.TESTER_WORKSPACE_CREATE,
        targetType: "Workspace",
        targetId: workspaceId,
        detail: `创建 Tester Workspace (kind=TESTER): bindingId=${bindingId}`,
        riskLevel: "medium",
        status: "success",
        traceId, // P2 断点G修复
        contextSnapshot: {
          kind: "TESTER",
          userId,
          bindingId,
          campaignId: tokenRow.campaignId,
          parentWorkspaceId,
        },
      },
    })

    await tx.auditLog.create({
      data: {
        workspaceId,
        actor: userId,
        action: AuditAction.TESTER_BINDING_CREATE,
        targetType: "TesterWorkspaceBinding",
        targetId: bindingId,
        detail: `绑定 Tester 用户到 Workspace (role=MEMBER): userId=${userId}`,
        riskLevel: "medium",
        status: "success",
        traceId, // P2 断点G修复
        contextSnapshot: {
          userId,
          workspaceId,
          campaignId: tokenRow.campaignId,
          role: "MEMBER",
        },
      },
    })

    await tx.auditLog.create({
      data: {
        workspaceId,
        actor: userId,
        action: AuditAction.INVITE_TOKEN_REDEEM,
        targetType: "InviteToken",
        targetId: tokenId,
        detail: `兑换成功：workspaceId=${workspaceId}, bindingId=${bindingId}, onboardingTaskId=${taskId}, outboxId=${outboxId}`,
        riskLevel: "medium",
        status: "success",
        traceId, // P2 断点G修复
        contextSnapshot: {
          campaignId: tokenRow.campaignId,
          tokenId,
          workspaceId,
          bindingId,
          taskId,
          outboxId,
          emailFingerprint,
        },
      },
    })

    return {
      kind: "success",
      workspaceId,
      bindingId,
      onboardingTaskId: taskId,
      outboxId,
      role: "MEMBER",
    }
  })
}