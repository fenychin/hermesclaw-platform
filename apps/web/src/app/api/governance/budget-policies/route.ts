/**
 * POST /api/governance/budget-policies
 * GET  /api/governance/budget-policies
 *
 * 三域归属：Hermes / Governance
 *
 * 创建 / 列出 BudgetPolicy。
 * RBAC：POST 必须 OWNER；GET 允许 ADMIN+OWNER。
 * isDefault=true 时事务内先取消同 workspace 其他 default。
 *
 * P0 修复（2026-09-05，docs/invite-governance-closure-hardening.md A3）：
 *   POST 新增可选 body 字段 `campaignId`（邀约配额调整）：
 *     - 仅全局管理员可用（治理路由统一门禁）；
 *     - 新策略创建于该 Campaign 所在 workspace（非调用方 ws，审批型邀约在 TESTER ws），
 *       置为该 ws 默认并**原子重绑 InviteCampaign.budgetPolicyId**；
 *     - 旧策略保留，写审计留档（含旧/新 policyId、campaignId）。
 *   修复前：管理员在自己 ws 建策略并改自己 ws 默认，从不更新 campaign 引用
 *   ——配额调整对邀约不生效，且误改管理员 ws 默认策略。
 */

import { NextResponse } from "next/server"
import { z } from "zod"
import { prisma } from "@/lib/prisma"
import {
  withRBAC,
} from "@/lib/server/api-handler"
import { auth } from "@/lib/auth"
import {
  CreateBudgetPolicyRequestSchema,
  AuditAction,
} from "@orrix/agent-os/event-contracts"
import { resolveCampaignBudgetTarget } from "@/lib/server/governance-scope"

interface BudgetRebindContext {
  campaignId: string
  /** Campaign 所在 workspace（新策略创建于此，而非调用方 ws） */
  campaignWorkspaceId: string
  /** 重绑前的旧策略（审计留档） */
  previousPolicyId: string
}

/**
 * 服务层：处理 isDefault 唯一性事务 + 审计。
 *
 * @param rebind 非空时表示「邀约配额调整」：策略建在 rebind.campaignWorkspaceId，
 *               强制 isDefault=true，并原子更新 Campaign 引用（旧策略保留供审计）。
 */
async function createBudgetPolicy(
  input: z.infer<typeof CreateBudgetPolicyRequestSchema>,
  actor: string,
  callerWorkspaceId: string,
  rebind: BudgetRebindContext | null = null,
) {
  const effectiveWorkspaceId = rebind ? rebind.campaignWorkspaceId : callerWorkspaceId
  const effectiveIsDefault = rebind ? true : input.isDefault

  const result = await prisma.$transaction(async (tx) => {
    // 若 isDefault=true，先取消该生效 workspace 内其他 default
    if (effectiveIsDefault) {
      await tx.budgetPolicy.updateMany({
        where: { workspaceId: effectiveWorkspaceId, isDefault: true },
        data: { isDefault: false },
      })
    }

    const policy = await tx.budgetPolicy.create({
      data: {
        workspaceId: effectiveWorkspaceId,
        dailyTaskQuota: input.dailyTaskQuota,
        dailyRealLlmCallQuota: input.dailyRealLlmCallQuota,
        connectorCallQuota: input.connectorCallQuota,
        llmNodeWhitelist: JSON.stringify(input.llmNodeWhitelist ?? []),
        isDefault: effectiveIsDefault,
        createdBy: actor,
      },
    })

    const contextSnapshot = {
      quotas: {
        dailyTaskQuota: input.dailyTaskQuota,
        dailyRealLlmCallQuota: input.dailyRealLlmCallQuota,
        connectorCallQuota: input.connectorCallQuota,
      },
      isDefault: effectiveIsDefault,
      llmNodeWhitelist: input.llmNodeWhitelist,
      ...(rebind
        ? {
            rebind: {
              campaignId: rebind.campaignId,
              previousPolicyId: rebind.previousPolicyId,
              targetWorkspaceId: rebind.campaignWorkspaceId,
            },
          }
        : {}),
    }

    // 审计（在事务内写，保证原子性）
    await tx.auditLog.create({
      data: {
        workspaceId: effectiveWorkspaceId,
        actor,
        action: AuditAction.BUDGET_POLICY_CREATE,
        targetType: "BudgetPolicy",
        targetId: policy.policyId,
        detail: `创建 BudgetPolicy: dailyTaskQuota=${input.dailyTaskQuota}, dailyRealLlmCallQuota=${input.dailyRealLlmCallQuota}, connectorCallQuota=${input.connectorCallQuota}, isDefault=${effectiveIsDefault}` +
          (rebind ? `, rebindCampaignId=${rebind.campaignId}` : ""),
        riskLevel: "medium",
        status: "success",
        contextSnapshot,
      },
    })

    // 邀约配额调整：原子重绑 Campaign → 新策略，旧策略不删除（上一条审计已留档）
    if (rebind) {
      await tx.inviteCampaign.update({
        where: { campaignId: rebind.campaignId },
        data: { budgetPolicyId: policy.policyId },
      })
      // 以 campaign 为 target 再记一条，便于按 campaignId 检索到该调整（数据链闭环）
      await tx.auditLog.create({
        data: {
          workspaceId: effectiveWorkspaceId,
          actor,
          action: AuditAction.BUDGET_POLICY_CREATE,
          targetType: "InviteCampaign",
          targetId: rebind.campaignId,
          detail: `预算策略重绑 InviteCampaign: previousPolicyId=${rebind.previousPolicyId}, newPolicyId=${policy.policyId}`,
          riskLevel: "medium",
          status: "success",
          contextSnapshot: {
            campaignId: rebind.campaignId,
            previousPolicyId: rebind.previousPolicyId,
            newPolicyId: policy.policyId,
            targetWorkspaceId: rebind.campaignWorkspaceId,
          },
        },
      })
    }

    return policy
  })

  return result
}

export const POST = withRBAC(
  async (request: Request, ctx) => {
    // ctx.userId 由 withRBAC 在 buildWorkspaceContext 内已解析
    const actor = ctx.userId ?? "system"

    const body = await request.json().catch(() => null)
    const parsed = CreateBudgetPolicyRequestSchema.safeParse(body)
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

    // P0：解析可选 campaignId（配额重绑）；普通策略创建不带该字段
    const raw = (body ?? {}) as Record<string, unknown>
    const campaignId =
      typeof raw.campaignId === "string" && raw.campaignId.trim().length > 0
        ? raw.campaignId.trim()
        : undefined

    let rebind: BudgetRebindContext | null = null
    if (campaignId) {
      // 治理路由统一门禁：带 campaignId 的配额调整仅全局管理员可执行
      const session = await auth()
      const globalRole = (session?.user as { role?: string } | undefined)?.role
      if (globalRole !== "admin") {
        return NextResponse.json(
          {
            success: false,
            error: "RBAC_DENIED",
            message: "调整邀约预算配额需要全局管理员权限",
          },
          { status: 403 },
        )
      }

      const scope = await resolveCampaignBudgetTarget({
        campaignId,
        callerWorkspaceId: ctx.workspaceId,
        callerGlobalAdmin: true,
      })
      if (!scope.authorized) {
        const status = scope.reason === "not_found" ? 404 : 403
        return NextResponse.json(
          {
            success: false,
            error:
              scope.reason === "not_found" ? "CAMPAIGN_NOT_FOUND" : "CAMPAIGN_FORBIDDEN",
            message:
              scope.reason === "not_found"
                ? "InviteCampaign 不存在"
                : "无权调整该邀约的预算配额",
          },
          { status },
        )
      }
      rebind = {
        campaignId,
        campaignWorkspaceId: scope.value.workspaceId,
        previousPolicyId: scope.value.budgetPolicyId,
      }
    }

    try {
      const policy = await createBudgetPolicy(parsed.data, actor, ctx.workspaceId, rebind)
      return NextResponse.json(
        {
          success: true,
          policyId: policy.policyId,
          isDefault: policy.isDefault,
          ...(rebind ? { reboundCampaignId: rebind.campaignId } : {}),
        },
        { status: 201 },
      )
    } catch (error) {
      console.error("[POST /api/governance/budget-policies] failed", error)
      return NextResponse.json(
        {
          success: false,
          error: "BUDGET_POLICY_CREATE_FAILED",
          message: "BudgetPolicy 创建失败",
        },
        { status: 500 },
      )
    }
  },
  "OWNER",
)

export const GET = withRBAC(
  async (_request: Request, ctx) => {
    try {
      const policies = await prisma.budgetPolicy.findMany({
        where: { workspaceId: ctx.workspaceId },
        orderBy: [{ isDefault: "desc" }, { createdAt: "desc" }],
      })
      return NextResponse.json(
        {
          success: true,
          policies: policies.map((p) => ({
            policyId: p.policyId,
            workspaceId: p.workspaceId,
            dailyTaskQuota: p.dailyTaskQuota,
            dailyRealLlmCallQuota: p.dailyRealLlmCallQuota,
            connectorCallQuota: p.connectorCallQuota,
            llmNodeWhitelist: JSON.parse(p.llmNodeWhitelist || "[]"),
            isDefault: p.isDefault,
            createdBy: p.createdBy,
            createdAt: p.createdAt.toISOString(),
          })),
        },
        { status: 200 },
      )
    } catch (error) {
      console.error("[GET /api/governance/budget-policies] failed", error)
      return NextResponse.json(
        {
          success: false,
          error: "BUDGET_POLICY_LIST_FAILED",
          message: "BudgetPolicy 列表查询失败",
        },
        { status: 500 },
      )
    }
  },
  "ADMIN",
)
