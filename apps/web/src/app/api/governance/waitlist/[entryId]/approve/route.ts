/**
 * POST /api/governance/waitlist/[entryId]/approve
 *
 * 三域归属：Hermes / Governance
 *
 * 简化邀约流程（统一初始密码 + 强制改密码，无邮件投递）：
 *   1. 管理员一键批复 → 自动创建用户账号（统一初始密码来自 INVITE_DEFAULT_PASSWORD）
 *      + 创建 Campaign + 签发 Token + 标记 mustChangePassword=true
 *   2. 管理员通过 IM/短信/口头告知用户：邮箱 + 初始密码
 *   3. 用户用邮箱 + 初始密码登录 → 强制跳转 /settings/security 改密码
 *   4. 改密码成功 → 跳转重新登录 → 完成邀约
 *
 * 后期扩展：支持手机号验证码登录（待落地）
 *
 * RBAC：ADMIN+
 */
import { NextResponse } from "next/server"
import crypto from "node:crypto"
import bcrypt from "bcryptjs"
import { z } from "zod"
import { prisma } from "@/lib/prisma"
import {
  withRBAC,
  type RouteContext,
} from "@/lib/server/api-handler"
import { AuditAction, normalizeEmail } from "@hermesclaw/event-contracts"
import {
  generateRawToken,
  hashToken,
  fingerprintEmail,
} from "@/lib/server/invite/token-hash"
import { encryptRecipient } from "@/lib/server/invite/recipient-crypto"
import { createAuditEntry, updateAuditEntry } from "@/lib/server/audit"
import { requireDefaultInvitePassword } from "@/lib/server/invite/default-password"
// M-04 修复：管理员操作速率限制（补全导入，之前调用未导入导致 TS2304）
import { rateLimitDistributed } from "@/lib/rate-limit"

const DEFAULT_TARGET_SCENARIOS = ["foreign-trade:inquiry-triage-v1"]

// P3 N-04 修复：approve body Zod schema 校验（原无校验，targetScenarioIds 可传字符串导致 500）
const approveBodySchema = z.object({
  budgetPolicyId: z.string().min(1).optional(),
  targetScenarioIds: z.array(z.string().min(1)).optional(),
}).strict()

export const POST = withRBAC<RouteContext<{ entryId: string }>>(
  async (request, ctx, routeContext) => {
    const reviewerId = ctx.userId ?? "system"
    const { entryId } = await routeContext.params

    // M-04 修复：管理员操作速率限制（每用户每分钟 20 次）
    if (ctx.userId && !(await rateLimitDistributed(`governance:approve:${ctx.userId}`, 20, 60_000))) {
      return NextResponse.json(
        { success: false, error: "RATE_LIMITED", message: "操作过于频繁，请稍后再试" },
        { status: 429 },
      )
    }

    const workspaceId = ctx.workspaceId
    if (!workspaceId) {
      return NextResponse.json(
        { success: false, error: "NO_WORKSPACE", message: "缺少 workspace 上下文" },
        { status: 400 },
      )
    }

    // 解析可选 body（允许空 body）
    // P3 N-04 修复：使用 Zod schema 校验，防止 targetScenarioIds 传字符串等类型错误
    let body: { budgetPolicyId?: string; targetScenarioIds?: string[] } = {}
    try {
      const raw = await request.json()
      const parsed = approveBodySchema.safeParse(raw)
      if (parsed.success) body = parsed.data
      // 校验失败时忽略 body（向后兼容，使用默认值）
    } catch {
      // body 可选
    }

    // 1. 取出 entry，校验状态（C-03 修复：按 workspaceId 隔离，防止跨 workspace 越权审批）
    // —— 注意：此处的状态校验仅为快速失败，真正的并发控制在事务内通过条件 UPDATE 完成（H-11 修复）
    const entry = await prisma.waitlistEntry.findFirst({
      where: { id: entryId, workspaceId },
    })
    if (!entry) {
      return NextResponse.json(
        { success: false, error: "NOT_FOUND", message: "申请记录不存在" },
        { status: 404 },
      )
    }
    if (entry.status === "APPROVED") {
      // 幂等：已通过 → 返回已关联的 campaignId
      return NextResponse.json({
        success: true,
        message: "申请已通过",
        campaignId: entry.approvedCampaignId,
        idempotent: true,
      })
    }
    if (entry.status === "REJECTED") {
      return NextResponse.json(
        { success: false, error: "ALREADY_REJECTED", message: "申请已被拒绝，无法通过" },
        { status: 409 },
      )
    }

    // 2. 解析 BudgetPolicy：优先 body → workspace 默认
    let budgetPolicyId = body.budgetPolicyId
    if (!budgetPolicyId) {
      const defaultPolicy = await prisma.budgetPolicy.findFirst({
        where: { workspaceId, isDefault: true },
        select: { policyId: true },
      })
      if (!defaultPolicy) {
        return NextResponse.json(
          {
            success: false,
            error: "NO_BUDGET_POLICY",
            message: "当前 workspace 无默认 BudgetPolicy，请先创建或在 body 中指定 budgetPolicyId",
          },
          { status: 400 },
        )
      }
      budgetPolicyId = defaultPolicy.policyId
    } else {
      // 校验 budgetPolicyId 属于当前 workspace
      const policy = await prisma.budgetPolicy.findUnique({
        where: { policyId: budgetPolicyId },
        select: { workspaceId: true },
      })
      if (!policy || policy.workspaceId !== workspaceId) {
        return NextResponse.json(
          { success: false, error: "INVALID_BUDGET_POLICY", message: "BudgetPolicy 不存在或不属于当前 workspace" },
          { status: 400 },
        )
      }
    }

    const targetScenarioIds = body.targetScenarioIds?.length
      ? body.targetScenarioIds
      : DEFAULT_TARGET_SCENARIOS

    // 3. 创建审批审计预记录
    // M-02 修复：detail 不再包含明文 email，仅使用 emailFingerprint（PII 保护）
    const auditEntry = await createAuditEntry({
      workspaceId,
      actor: reviewerId,
      action: AuditAction.INVITE_CAMPAIGN_ACTIVATE,
      targetType: "WaitlistEntry",
      targetId: entryId,
      detail: `审批通过 waitlist 申请: emailFingerprint=${entry.emailFingerprint.slice(0, 12)}...`,
      riskLevel: "medium",
      triggeredBy: "user",
      contextSnapshot: {
        waitlistEntryId: entryId,
        emailFingerprint: entry.emailFingerprint,
      },
    })

    const baseUrl =
      process.env.NEXT_PUBLIC_BASE_URL || "http://localhost:3000"

    // C-01 修复：统一初始密码必须从环境变量读取，未配置则拒绝审批（不硬编码兜底）
    let defaultPassword: string
    try {
      defaultPassword = requireDefaultInvitePassword()
    } catch (e) {
      const errMsg = e instanceof Error ? e.message : String(e)
      await updateAuditEntry({
        auditId: auditEntry.auditId,
        status: "failed",
        detail: `环境变量未配置: ${errMsg}`,
      })
      // L-04 修复：开发环境错误信息双重条件
      // —— 仅当 NODE_ENV=development 且显式开启 ENABLE_DEV_ERROR_DETAIL=true 时返回完整错误
      // —— 防止生产环境误配置 NODE_ENV=development 导致敏感信息泄露
      const devErrorDetailEnabled =
        process.env.NODE_ENV === "development" &&
        process.env.ENABLE_DEV_ERROR_DETAIL === "true"
      return NextResponse.json(
        {
          success: false,
          error: "NO_DEFAULT_PASSWORD",
          message: devErrorDetailEnabled
            ? `无法创建账号: ${errMsg}`
            : "服务端未配置初始密码，请联系系统管理员",
        },
        { status: 500 },
      )
    }

    try {
      // I-P1-2 修复：bcrypt.hash 移出事务（CPU 密集，约 100ms），避免高并发审批下连接池耗尽
      // —— 事务外预计算 passwordHash，事务内仅做写入；密码哈希本身无副作用，移出事务安全
      const saltRounds = parseInt(process.env.BCRYPT_SALT_ROUNDS || "10", 10)
      const passwordHash = await bcrypt.hash(defaultPassword, saltRounds)

      const result = await prisma.$transaction(async (tx) => {
        // H-11 修复：并发审批 TOCTOU 防护 —— 事务内条件 UPDATE 抢占 entry
        // —— 仅当 status='PENDING' 时才能更新为 'APPROVING' 中间态
        // —— 若 updateMany.count === 0，说明并发竞争失败或状态已被其他请求改变
        const claim = await tx.waitlistEntry.updateMany({
          where: { id: entryId, status: "PENDING" },
          data: { status: "APPROVING" },
        })
        if (claim.count === 0) {
          // 并发竞争失败 —— 查询当前状态返回幂等/冲突响应
          const latest = await tx.waitlistEntry.findUnique({
            where: { id: entryId },
            select: { status: true, approvedCampaignId: true },
          })
          if (latest?.status === "APPROVED") {
            return {
              kind: "idempotent" as const,
              campaignId: latest.approvedCampaignId,
            }
          }
          throw new Error(
            `并发审批失败：当前状态为 ${latest?.status ?? "UNKNOWN"}，无法通过`,
          )
        }

        const normalizedEmail = normalizeEmail(entry.email)

        // 4.1 自动创建用户账号（统一初始密码）
        // —— 简化邀约闭环：用户无需自己注册，审批通过即创建账号
        // —— 统一初始密码来自 INVITE_DEFAULT_PASSWORD 环境变量，用户首次登录后强制改密码
        // 注意：User 模型字段为 `password`（非 passwordHash），与 register API 一致
        // I-P0-3 + I-P1-2 修复：passwordHash 已在事务外预计算（见上方）

        // 检查用户是否已存在（同邮箱可能之前审批过但失败）
        // M-07 修复：捕获 P2002 唯一约束错误，避免并发审批时 entry 卡在 APPROVING 中间态
        const existingUser = await tx.user.findUnique({
          where: { email: normalizedEmail },
          select: { id: true },
        })

        let userId: string
        if (existingUser) {
          // H-01 修复：跨 workspace 密码重置账户接管防护
          // —— 仅允许重置本 workspace 成员的密码，禁止跨 workspace 越权重置
          const membership = await tx.workspaceMember.findUnique({
            where: { workspaceId_userId: { workspaceId, userId: existingUser.id } },
            select: { role: true },
          })
          if (!membership) {
            // P3 N-01 修复：错误消息不嵌入明文 email，改用 fingerprint 标识
            throw new Error(
              `安全拦截：邮箱 fingerprint=${fingerprintEmail(normalizedEmail).slice(0, 12)}... 已存在但不属于当前 workspace，禁止跨 workspace 重置密码`,
            )
          }
          // 已存在且属于本 workspace → 重置为统一初始密码 + 标记必须改密码
          await tx.user.update({
            where: { id: existingUser.id },
            data: {
              password: passwordHash,
              status: "ACTIVE",
              emailVerified: new Date(),
              mustChangePassword: true,
            },
          })
          userId = existingUser.id
        } else {
          // 不存在 → 创建新用户（标记必须改密码）
          // M-07 修复：捕获 P2002 唯一约束错误（并发审批同一 email 时第二个请求会触发）
          try {
            const newUser = await tx.user.create({
              data: {
                email: normalizedEmail,
                password: passwordHash,
                name: entry.company || normalizedEmail.split("@")[0],
                role: "member",
                status: "ACTIVE",
                emailVerified: new Date(),
                mustChangePassword: true,
              },
            })
            userId = newUser.id
          } catch (createErr: any) {
            // M-07 修复：P2002 唯一约束错误 → 并发审批同一 email，回退到 update
            if (createErr?.code === "P2002") {
              const concurrentUser = await tx.user.findUnique({
                where: { email: normalizedEmail },
                select: { id: true },
              })
              if (concurrentUser) {
                // 校验 workspace 成员（与 existingUser 分支一致）
                const membership = await tx.workspaceMember.findUnique({
                  where: { workspaceId_userId: { workspaceId, userId: concurrentUser.id } },
                  select: { role: true },
                })
                if (!membership) {
                  // P3 N-01 修复：错误消息不嵌入明文 email
                  throw new Error(
                    `安全拦截：并发创建时发现邮箱 fingerprint=${fingerprintEmail(normalizedEmail).slice(0, 12)}... 已存在但不属于当前 workspace`,
                  )
                }
                await tx.user.update({
                  where: { id: concurrentUser.id },
                  data: {
                    password: passwordHash,
                    status: "ACTIVE",
                    emailVerified: new Date(),
                    mustChangePassword: true,
                  },
                })
                userId = concurrentUser.id
              } else {
                throw createErr
              }
            } else {
              throw createErr
            }
          }
        }

        // 4.2 创建 InviteCampaign（直接 ACTIVE）
        const campaignId = `camp-${crypto.randomUUID()}`
        const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000)
        await tx.inviteCampaign.create({
          data: {
            campaignId,
            workspaceId,
            // P3 N-03 修复：Campaign name 不含明文 email 片段（原 slice(0,16) 对短邮箱近乎完整泄露）
            name: `Waitlist 邀约 (${entry.id.slice(-8)})`,
            targetScenarioIds: JSON.stringify(targetScenarioIds),
            budgetPolicyId,
            // P3 N-02 修复：emailRecipients 存储 fingerprint 而非明文 email
            // —— 与 invite-campaigns/route.ts 一致，防止通过 Campaign 列表接口泄露 PII
            emailRecipients: JSON.stringify([fingerprintEmail(entry.email)]),
            expiresAt,
            status: "ACTIVE",
            createdBy: reviewerId,
            approvedAt: new Date(),
            approvedBy: reviewerId,
          },
        })

        // 4.3 签发 InviteToken
        const rawToken = generateRawToken()
        const tokenHashVal = hashToken(rawToken)
        const tokenRow = await tx.inviteToken.create({
          data: {
            campaignId,
            email: normalizedEmail,
            emailFingerprint: fingerprintEmail(normalizedEmail),
            tokenHash: tokenHashVal,
            expiresAt,
            singleUse: true,
            status: "ISSUED",
          },
        })

        // 4.4 创建 InviteEmailOutbox
        // M-11 修复：outbox 不再存储 defaultPassword，仅存储 redeemUrl
        // —— 密钥复用会扩大泄露影响面，密码由管理员口头告知即可
        // —— outbox 仅保留 redeemUrl 作为审计 + 后期邮件通知可选启用
        const outboxId = `email-${crypto.randomUUID()}`
        const emailTaskId = `task-email-${crypto.randomUUID()}`
        const redeemUrl = `${baseUrl}/invite/redeem?token=${encodeURIComponent(rawToken)}`
        const outboxPayload = JSON.stringify({ redeemUrl })
        await tx.inviteEmailOutbox.create({
          data: {
            outboxId,
            workspaceId,
            campaignId,
            tokenId: tokenRow.tokenId,
            recipientFingerprint: fingerprintEmail(normalizedEmail),
            recipientEncrypted: encryptRecipient(normalizedEmail),
            redeemUrlEncrypted: encryptRecipient(outboxPayload),
            taskId: emailTaskId,
            status: "PENDING",
            attemptCount: 0,
            idempotencyKey: `waitlist-approve:${entryId}:${tokenRow.tokenId}`,
          },
        })

        // 4.5 更新 WaitlistEntry
        await tx.waitlistEntry.update({
          where: { id: entryId },
          data: {
            status: "APPROVED",
            reviewedAt: new Date(),
            reviewerId,
            approvedCampaignId: campaignId,
          },
        })

        // 4.6 写审计
        await tx.auditLog.create({
          data: {
            workspaceId,
            actor: reviewerId,
            action: AuditAction.INVITE_CAMPAIGN_CREATE,
            targetType: "InviteCampaign",
            targetId: campaignId,
            detail: `Waitlist 审批通过：自动创建用户 + Campaign + Token + outbox`,
            riskLevel: "medium",
            status: "success",
            contextSnapshot: {
              waitlistEntryId: entryId,
              campaignId,
              userId,
            },
          },
        })

        return { kind: "success" as const, campaignId, rawToken, tokenId: tokenRow.tokenId, userId }
      })

      // H-11 修复：处理并发竞争失败的幂等返回
      if (result.kind === "idempotent") {
        await updateAuditEntry({
          auditId: auditEntry.auditId,
          status: "success",
          detail: `并发审批检测到已通过状态，返回幂等响应：campaignId=${result.campaignId}`,
        })
        return NextResponse.json({
          success: true,
          message: "申请已通过（并发幂等）",
          campaignId: result.campaignId,
          idempotent: true,
        })
      }

      // 5. 更新审批审计为成功
      await updateAuditEntry({
        auditId: auditEntry.auditId,
        status: "success",
        detail: `审批通过：campaignId=${result.campaignId}, userId=${result.userId}`,
      })

      // 6. 不再触发邮件投递 —— 统一初始密码方案无需邮件
      // 管理员通过 IM/短信/口头告知用户：邮箱/手机号 + 统一初始密码（来自环境变量）
      // 用户登录后强制改密码，完成邀约闭环
      // 改密码成功后，InviteToken 状态自动更新为 REDEEMED（由 /api/settings/security 处理）

      // M-01 修复：不再在 API 响应中返回 defaultPassword 明文
      // —— 管理员通过环境变量已知密码，无需通过 API 回显
      // —— 防止网络中间人/浏览器扩展/前端错误监控捕获系统级凭据
      return NextResponse.json({
        success: true,
        message: "申请已通过，账号已创建（统一初始密码已通过环境变量配置）",
        campaignId: result.campaignId,
        // 仅返回布尔标志，前端据此决定是否展示"密码已配置"提示
        hasDefaultPassword: true,
      })
    } catch (err) {
      // P3 N-01 修复：console.error 脱敏 email（错误消息可能含明文 email）
      const safeMsg = err instanceof Error
        ? err.message.replace(/[\w.+-]+@[\w.-]+/, "[email]")
        : String(err)
      console.error("[waitlist-approve] transaction failed:", safeMsg)
      await updateAuditEntry({
        auditId: auditEntry.auditId,
        status: "failed",
        detail: `审批事务失败: ${err instanceof Error ? err.message : String(err)}`,
      })
      // L-04 修复：开发环境错误信息双重条件（与 NO_DEFAULT_PASSWORD 分支一致）
      // —— 仅当 NODE_ENV=development 且显式开启 ENABLE_DEV_ERROR_DETAIL=true 时返回完整错误
      const errMsg = err instanceof Error ? err.message : String(err)
      const devErrorDetailEnabled =
        process.env.NODE_ENV === "development" &&
        process.env.ENABLE_DEV_ERROR_DETAIL === "true"
      return NextResponse.json(
        {
          success: false,
          error: "APPROVE_FAILED",
          message: devErrorDetailEnabled
            ? `审批失败: ${errMsg}`
            : "审批失败，请稍后重试",
        },
        { status: 500 },
      )
    }
  },
  "ADMIN",
)
