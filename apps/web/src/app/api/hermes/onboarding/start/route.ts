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
} from "@orrix/agent-os/sdk"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { ensureOnboardingWorkflow } from "@/lib/server/invite/onboarding-workflow"
import { validateScenarioInput } from "@/lib/server/invite/scenario-validator"
import { budgetGuard } from "@/lib/server/invite/budget-guard"
// P0-E.2 修复：统一审计入口（替代 2 处 prisma.auditLog.create 直写）
import { writeAuditLog, createAuditEntry, updateAuditEntry } from "@/lib/server/audit"
// P6-3：默认运营行业包收敛为运行时配置（环境变量 DEFAULT_INDUSTRY_PACK_ID）
import { DEFAULT_PACK_ID } from "@/lib/server/industry-pack-defaults"

const StartOnboardingRequestSchema = z.object({
  campaignId: z.string().min(1),
  bindingId: z.string().min(1),
  scenarioId: z.string().min(1),
  input: z.record(z.string(), z.unknown()).default({}),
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
        campaign: { select: { targetScenarioIds: true, status: true, expiresAt: true } },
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

    // P2 修复断点 I：校验 campaign 未过期
    // 原实现仅校验 status=ACTIVE，但 ACTIVE 状态的 campaign 也可能已过 expiresAt
    // （invite-sweep-expiry cron 每小时才扫描一次，存在时间窗口）
    if (binding.campaign.expiresAt.getTime() < Date.now()) {
      return NextResponse.json(
        {
          success: false,
          error: "CAMPAIGN_EXPIRED",
          message: `Campaign 已于 ${binding.campaign.expiresAt.toISOString()} 过期`,
        },
        { status: 410 },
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
    const resolution = resolveScenarioRef(input.scenarioId, DEFAULT_PACK_ID)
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

    // 4a. 字段级 inputSchema 校验（required / type / enum / minLength 等）
    const inputValidation = validateScenarioInput(
      input.input,
      resolution.scenario.inputSchema,
    )
    if (!inputValidation.valid) {
      // P0-G1 修复：status=failed 路径用 createAuditEntry + updateAuditEntry 预记录模式
      //   （P0-E.2 修复时遗漏的分支；与 scenario-token-guard.ts / email-consumer.ts 同模式）
      try {
        const _entry = await createAuditEntry({
          workspaceId: binding.workspace.id,
          actor,
          action: AuditAction.INVITE_ONBOARDING_SCENARIO_FAILED,
          targetType: "TesterWorkspaceBinding",
          targetId: binding.bindingId,
          detail: `Scenario input 校验失败: ${inputValidation.errors
            .map((e) => `${e.field}(${e.code})`)
            .join(", ")}`,
          riskLevel: "low",
          triggeredBy: "user",
          contextSnapshot: {
            campaignId: input.campaignId,
            scenarioId: input.scenarioId,
            errors: inputValidation.errors as unknown as Record<
              string,
              string
            >[],
          },
        })
        await updateAuditEntry({
          auditId: _entry.auditId,
          status: "failed",
        })
      } catch {
        // 审计写入失败不阻塞校验拒绝响应
      }
      return NextResponse.json(
        {
          success: false,
          error: "INVALID_SCENARIO_INPUT",
          message: "Scenario 输入校验失败",
          errors: inputValidation.errors,
        },
        { status: 400 },
      )
    }

    // 5. 预算守卫检查（在 ensureOnboardingWorkflow 之前）
    const budgetResult = await budgetGuard({
      workspaceId: binding.workspace.id,
      campaignId: input.campaignId,
      kind: "task",
      actor,
    })

    if (!budgetResult.allowed) {
      // 预算耗尽，fast-fail 拦截
      // P0-E.2 #1 修复：success 路径 → writeAuditLog（事实记录，status=success）
      await writeAuditLog({
        workspaceId: binding.workspace.id,
        actor,
        action: AuditAction.INVITE_ONBOARDING_BUDGET_BLOCKED,
        targetType: "TesterWorkspaceBinding",
        targetId: binding.bindingId,
        detail: `onboarding 被预算拦截: campaign=${input.campaignId}, reason=${budgetResult.reason}`,
        riskLevel: "high",
        triggeredBy: "user",
        contextSnapshot: {
          campaignId: input.campaignId,
          scenarioId: input.scenarioId,
          budgetReason: budgetResult.reason,
          budgetDecision: budgetResult.decision ? {
            allowed: budgetResult.decision.allowed,
            degraded: budgetResult.decision.degraded,
            reason: budgetResult.decision.reason,
            currentUsage: budgetResult.decision.currentUsage,
            quota: Number.isFinite(budgetResult.decision.quota)
              ? budgetResult.decision.quota
              : "Infinity",
          } : undefined,
        },
      })

      return NextResponse.json(
        {
          success: false,
          error: "BUDGET_EXHAUSTED",
          message: `每日任务配额已耗尽（reason: ${budgetResult.reason}）`,
          budgetReason: budgetResult.reason,
        },
        { status: 429 },
      )
    }

    // 6. 确保 onboarding workflow（基于 scenario 真实 DAG）
    const ensured = await ensureOnboardingWorkflow(
      binding.workspace.id,
      input.campaignId,
    )

    // 7. 写 AuditLog
    // P0-E.2 #2 修复：success 路径 → writeAuditLog（critical → high 降级，与 P0-D 组同模式）
    await writeAuditLog({
      workspaceId: binding.workspace.id,
      actor,
      action: AuditAction.INVITE_ONBOARDING_SCENARIO_STARTED,
      targetType: "TesterWorkspaceBinding",
      targetId: binding.bindingId,
      detail: `启动 onboarding: campaign=${input.campaignId}, scenario=${input.scenarioId}, workflowId=${ensured.workflowId}`,
      // AuditRiskLevel 不含 critical；scenario.riskLevel 含 critical → 降级为 high
      riskLevel: resolution.scenario.riskLevel === "critical" ? "high" : resolution.scenario.riskLevel,
      automationLevel: resolution.scenario.automationLevel as "L1" | "L2" | "L3" | "L4",
      triggeredBy: "user",
      contextSnapshot: {
        campaignId: input.campaignId,
        scenarioId: input.scenarioId,
        packId: resolution.scenario.packId,
        packVersion: resolution.scenario.version,
        scenarioVersion: resolution.scenario.version,
        workflowId: ensured.workflowId,
        isScenarioBased: ensured.isScenarioBased,
      },
    })

    // P2 断点F修复：记录 binding 当前场景
    await prisma.testerWorkspaceBinding.update({
      where: { bindingId: input.bindingId },
      data: { scenarioId: input.scenarioId },
    })

    // P2 修复断点 C：best-effort 触发 onboarding consumer tick
    // 原实现仅返回 workflowId，用户需等 cron tick（最多 1 分钟）才能看到 WorkflowRun
    // 此处主动触发一次 tick，缩短用户等待；失败不阻断响应，cron 兜底
    try {
      const { onboardingConsumerTick } = await import(
        "@/lib/server/invite/onboarding-consumer"
      )
      await onboardingConsumerTick(
        `start-${input.bindingId}-${Date.now()}`,
      )
    } catch (tickErr) {
      console.error(
        "[onboarding/start] best-effort onboardingConsumerTick failed",
        tickErr,
      )
    }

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
        // nextSteps：用户需访问 /invite-onboarding/[bindingId]/scenarios/[scenarioId]
        nextPath: `/invite-onboarding/${binding.bindingId}/scenarios/${input.scenarioId}`,
      },
      { status: 200 },
    )
  },
  "MEMBER",
)