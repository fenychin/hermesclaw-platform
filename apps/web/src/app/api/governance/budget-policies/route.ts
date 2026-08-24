/**
 * POST /api/governance/budget-policies
 * GET  /api/governance/budget-policies
 *
 * 三域归属：Hermes / Governance
 *
 * 创建 / 列出 BudgetPolicy。
 * RBAC：POST 必须 OWNER；GET 允许 ADMIN+OWNER。
 * isDefault=true 时事务内先取消同 workspace 其他 default。
 */

import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"
import { prisma } from "@/lib/prisma"
import {
  withRBAC,
} from "@/lib/server/api-handler"
import {
  CreateBudgetPolicyRequestSchema,
  AuditAction,
} from "@orrix/agent-os/event-contracts"

/** 服务层：处理 isDefault 唯一性事务 + 审计 */
async function createBudgetPolicy(input: z.infer<typeof CreateBudgetPolicyRequestSchema>, actor: string, workspaceId: string) {
  const result = await prisma.$transaction(async (tx) => {
    // 若 isDefault=true，先取消同 workspace 内其他 default
    if (input.isDefault) {
      await tx.budgetPolicy.updateMany({
        where: { workspaceId, isDefault: true },
        data: { isDefault: false },
      })
    }

    const policy = await tx.budgetPolicy.create({
      data: {
        workspaceId,
        dailyTaskQuota: input.dailyTaskQuota,
        dailyRealLlmCallQuota: input.dailyRealLlmCallQuota,
        connectorCallQuota: input.connectorCallQuota,
        llmNodeWhitelist: JSON.stringify(input.llmNodeWhitelist ?? []),
        isDefault: input.isDefault,
        createdBy: actor,
      },
    })

    // 审计（在事务内写，保证原子性）
    await tx.auditLog.create({
      data: {
        workspaceId,
        actor,
        action: AuditAction.BUDGET_POLICY_CREATE,
        targetType: "BudgetPolicy",
        targetId: policy.policyId,
        detail: `创建 BudgetPolicy: dailyTaskQuota=${input.dailyTaskQuota}, dailyRealLlmCallQuota=${input.dailyRealLlmCallQuota}, connectorCallQuota=${input.connectorCallQuota}, isDefault=${input.isDefault}`,
        riskLevel: "medium",
        status: "success",
        contextSnapshot: {
          quotas: {
            dailyTaskQuota: input.dailyTaskQuota,
            dailyRealLlmCallQuota: input.dailyRealLlmCallQuota,
            connectorCallQuota: input.connectorCallQuota,
          },
          isDefault: input.isDefault,
          llmNodeWhitelist: input.llmNodeWhitelist,
        },
      },
    })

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

    try {
      const policy = await createBudgetPolicy(parsed.data, actor, ctx.workspaceId)
      return NextResponse.json(
        {
          success: true,
          policyId: policy.policyId,
          isDefault: policy.isDefault,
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
  async (request: Request, ctx) => {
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
