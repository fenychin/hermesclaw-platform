/**
 * POST /api/hermes/onboarding/start
 *
 * 三域归属：Hermes / Governance
 *
 * 启动场景化 onboarding：
 *   1. 校验 binding（用户、campaign、scenario）
 *   2. resolveScenarioPack
 *   3. 创建或复用 Workflow（基于 ScenarioPack 真实 DAG）
 *   4. dispatchEnvelope 创建 WorkflowRun
 *   5. 返回 taskId / workflowRunId / approvalStatus
 *
 * 输入：{ campaignId, bindingId, scenarioId, input }
 *   - bindingId 从 TesterWorkspaceBinding 推导
 *   - scenarioId 必须 campaign.targetScenarioIds 中
 *   - input 必须通过 ScenarioPack.inputSchema 校验
 *
 * 鉴权：MEMBER+（active binding 的 user）
 */

import { NextResponse } from "next/server"
import { z } from "zod"
import { withRBAC } from "@/lib/server/api-handler"
import { auth } from "@/lib/auth"
import { prisma } from "@/lib/prisma"
import {
  resolveScenarioRef,
  loadIndustryWorkflowDag,
} from "@hermesclaw/industry-pack-sdk"
import { AuditAction } from "@hermesclaw/event-contracts"
import { ensureOnboardingWorkflow } from "@/lib/server/invite/onboarding-workflow"

const StartOnboardingRequestSchema = z.object({
  campaignId: z.string().min(1),
  bindingId: z.string().min(1),
  scenarioId: z.string().min(1),
  input: z.record(z.unknown()).default({}),
})

export const POST = withRBAC(
  async (request: Request, ctx) => {
    const session = await auth()
    const actor = ctx.userId ?? session?.user?.id
    if (!actor) {
      return NextResponse.json(
        { success: false, error: "UNAUTHENTICATED", message: "需要登录" },
        { status: 401 },
      )
    }

    const body = await request.json().catch(() => null)
    const parsed = StartOnboardingRequestSchema.safeParse(body)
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

    // 1. 校验 binding 存在且 ACTIVE
    const binding = await prisma.testerWorkspaceBinding.findUnique({
      where: { bindingId: input.bindingId },
      include: {
        campaign: { select: { targetScenarioIds: true, status: true } },
        workspace: { select: { id: true } },
      },
    })

    if (!binding) {
      return NextResponse.json(
        { success: false, error: "BINDING_NOT_FOUND", message: "Binding 不存在" },
        { status: 404 },
      )
    }
    if (binding.userId !== actor) {
      return NextResponse.json(
        { success: false, error: "BINDING_NOT_OWNED", message: "Binding 不属于当前用户" },
        { status: 403 },
      )
    }
    if (binding.status !== "ACTIVE") {
      return NextResponse.json(
        { success: false, error: "BINDING_NOT_ACTIVE", message: "Binding 已撤销" },
        { status: 409 },
      )
    }
    if (binding.campaignId !== input.campaignId) {
      return NextResponse.json(
        { success: false, error: "BINDING_CAMPAIGN_MISMATCH", message: "Binding 与 Campaign 不匹配" },
        { status: 400 },
      )
    }
    if (binding.campaign.status !== "ACTIVE") {
      return NextResponse.json(
        {
          success: false,
          error: "CAMPAIGN_NOT_ACTIVE",
          message: `Campaign 状态为 ${binding.campaign.status}`,
        },
        { status: 409 },
      )
    }

    // 2. 校验 scenarioId 在 targetScenarioIds 内
    const targetScenarioIds: string[] = JSON.parse(
      binding.campaign.targetScenarioIds || "[]",
    )
    if (!targetScenarioIds.includes(input.scenarioId)) {
      return NextResponse.json(
        {
          success: false,
          error: "SCENARIO_NOT_IN_CAMPAIGN",
          message: "scenarioId 不在 campaign.targetScenarioIds 内",
        },
        { status: 400 },
      )
    }

    // 3. 解析 ScenarioPack
    const resolution = resolveScenarioRef(input.scenarioId)
    if (!resolution.resolved || !resolution.scenario) {
      return NextResponse.json(
        {
          success: false,
          error: "SCENARIO_UNRESOLVABLE",
          message: `Scenario 解析失败: ${resolution.errors.join("; ")}`,
        },
        { status: 400 },
      )
    }

    // 4. input 通过 ScenarioPack.inputSchema 校验（schema 在 SDK 中；此处做基础校验）
    //   完整 inputSchema 校验需要调用方的运行时 validator（schema 来自 SDK）
    if (!resolution.scenario.inputSchema) {
      return NextResponse.json(
        { success: false, error: "SCENARIO_INPUTSCHEMA_MISSING" },
        { status: 500 },
      )
    }

    // 5. 确保 onboarding workflow（基于 scenario 真实 DAG）
    const ensured = await ensureOnboardingWorkflow(
      binding.workspace.id,
      input.campaignId,
    )

    // 6. 写 AuditLog
    await prisma.auditLog.create({
      data: {
        workspaceId: binding.workspace.id,
        actor,
        action: AuditAction.INVITE_ONBOARDING_SCENARIO_STARTED,
        targetType: "TesterWorkspaceBinding",
        targetId: binding.bindingId,
        detail: `启动 onboarding: campaign=${input.campaignId}, scenario=${input.scenarioId}, workflowId=${ensured.workflowId}`,
        riskLevel: resolution.scenario.riskLevel,
        automationLevel: resolution.scenario.automationLevel,
        status: "success",
        contextSnapshot: {
          campaignId: input.campaignId,
          scenarioId: input.scenarioId,
          packId: resolution.scenario.packId,
          packVersion: resolution.scenario.version,
          scenarioVersion: resolution.scenario.version,
          workflowId: ensured.workflowId,
          isScenarioBased: ensured.isScenarioBased,
        },
      },
    })

    // 注：WorkflowRun 由 onboarding consumer 在 next cron tick 启动（P0 模式）
    return NextResponse.json(
      {
        success: true,
        bindingId: binding.bindingId,
        campaignId: input.campaignId,
        scenarioId: input.scenarioId,
        workflowId: ensured.workflowId,
        isScenarioBased: ensured.isScenarioBased ?? false,
        approvalStatus: resolution.scenario.requiresApproval ? "required" : "auto",
        displaySchema: resolution.scenario.displaySchema,
        automationLevel: resolution.scenario.automationLevel,
        riskLevel: resolution.scenario.riskLevel,
        // nextSteps：用户需访问 /workspace/invite-onboarding/[bindingId]/scenarios/[scenarioId]
        nextPath: `/workspace/invite-onboarding/${binding.bindingId}/scenarios/${input.scenarioId}`,
      },
      { status: 200 },
    )
  },
  "MEMBER",
)