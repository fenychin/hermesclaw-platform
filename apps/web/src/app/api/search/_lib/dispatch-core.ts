/**
 * Search Dispatch Core —— POST /api/search/dispatch 与 POST /api/search/runs 共用
 *
 * 抽取原则（CLAUDE.md §11 / AGENTS.md §10.3）：
 * - 不重写业务逻辑：保留原 dispatch/route.ts 中的全部链路
 * - dispatch/route.ts 保留原 schema 不变（兼容 11 个 dispatch 单测）
 * - runs/route.ts 是 MVP 入口收敛版（depthMode 字段替代 depth 字符串）
 * - 两端通过 input.depthMode 字段差异进入相同核心 → 行为完全等价
 *
 * 三域边界（AGENTS.md §3.5）：
 * - 这是 apps/web 集成层代码，不侵入 Hermes / OpenClaw / Industry Pack 内部
 * - 所有控制逻辑仍通过 @hermesclaw/hermes-kernel
 * - 所有执行异步触发仍走 @/lib/server/search/execute-search-task
 */

import { Prisma } from "@/generated/prisma-v3/client"
import { prisma } from "@/lib/prisma"
import { logger } from "@/lib/logger"
import { writeAuditLog, actorFromSession, createAuditEntry, updateAuditEntry } from "@/lib/server/audit"
// P0-F.4 修复：统一审批入口（替代 prisma.approvalCheckpoint.create 直写）
import { createApprovalCheckpoint } from "@/lib/server/approval"
import type { RiskLevel, ApprovalTriggerReason } from "@orrix/agent-os/event-contracts"
import { executeSearchTask } from "@/lib/server/search/execute-search-task"

/**
 * P0-F.4 修复：SearchRiskLevel (L1_low/L2_medium/L3_high/L4_critical) → RiskLevel (low/medium/high/critical)
 * 去掉 L\d_ 前缀，使 SearchTaskEnvelope.riskLevel 对齐 HumanApprovalCheckpoint.riskLevel 契约类型。
 */
const SEARCH_RISK_TO_APPROVAL_RISK: Record<string, RiskLevel> = {
  L1_low: "low",
  L2_medium: "medium",
  L3_high: "high",
  L4_critical: "critical",
}
import {
  createSearchIntentRouter,
  createSearchPolicy,
  createSearchWorkflowPlanner,
  buildSearchTaskEnvelope,
  resolveFailureAction,
  type SearchFrontendPrimary,
} from "@orrix/agent-os/kernel"
import type { WorkspaceContext } from "@/lib/workspace"

/**
 * 共用入参（dispatch 与 runs 路由都填这个）
 */
export interface DispatchCoreInput {
  query: string
  /** 5 种意图枚举，与 dispatch Schema 对齐 */
  mode?:
    | "direct_url_fetch"
    | "company_discovery"
    | "official_website_validation"
    | "social_footprint_search"
    | "industry_research"
  /** "quick" | "standard" | "deep"（由外部 router 转 depthMode→depth）*/
  depth?: "quick" | "standard" | "deep"
  workflowRunId?: string
  traceId: string
  industryId?: string
  agentId?: string
  maxResults?: number
  allowedDomains?: string[]
  blockedDomains?: string[]
  browserProfileId?: string
  idempotencyKey?: string
  /**
   * SEARCH-P2-#100：前端一级 mode（UI 域颗粒度信号）。
   * - 与 mode（业务意图）正交：mode 决定"搜什么业务实体"，primary 决定"用多大力度搜"
   * - 缺省视作 "search"
   * - "model_committee" 会让 policy 升 riskLevel 一档 + 强制审批
   */
  frontendPrimary?: SearchFrontendPrimary
  /**
   * SEARCH-P2-#101：派发来源标识（仅 audit + SearchTask.targetJson 落库使用）。
   * - user: 默认（搜索抽屉或 chat composer 直接派发）
   * - chat_url_paste: chat composer 嗅探到 URL 后自动派发（chat/route.ts 调用）
   */
  triggeredBy?: "user" | "chat_url_paste" | "command_box"
}

export interface DispatchCoreResult {
  taskId: string
  workflowRunId: string | null
  traceId: string
  intent: ReturnType<ReturnType<typeof createSearchIntentRouter>["route"]>
  policy: ReturnType<ReturnType<typeof createSearchPolicy>["evaluate"]>
  plan: ReturnType<ReturnType<typeof createSearchWorkflowPlanner>["plan"]>["plan"]
  approvalCheckpointId: string | undefined
  envelope: {
    taskId: string
    engineType: string
    riskLevel: string
    approvalStatus: string
  }
  idempotentReplay?: boolean
}

/**
 * 与 dispatch 路由路径完全一致的派发核心。
 * 抽出后供 runs/route.ts 薄壳委派。
 *
 * 不返回 HTTP Response，而是返回 DispatchCoreResult，调用方按需包装 successResponse/errorResponse。
 *
 * @throws when db write fails / profile conflict —— 调用方用 try/catch 转 5xx
 */
export async function dispatchSearchCore(
  input: DispatchCoreInput,
  ctx: WorkspaceContext,
): Promise<DispatchCoreResult> {
  // 1. workspace.automationLevel 注入策略引擎
  let workspaceAutomation: "L1" | "L2" | "L3" | "L4" | undefined
  try {
    const ws = await prisma.workspace.findUnique({
      where: { id: ctx.workspaceId },
      select: { automationLevel: true },
    })
    workspaceAutomation =
      (ws?.automationLevel as "L1" | "L2" | "L3" | "L4") ?? undefined
  } catch {
    // ignore
  }

  // 2. Hermes 内核：意图路由 + 策略 + 计划
  const router = createSearchIntentRouter()
  const policy = createSearchPolicy({
    workspaceMaxAutomationLevel: workspaceAutomation,
  })
  // SEARCH-P2-#100：把 frontendPrimary 透传给 router；router 把它写进 SearchIntent，
  //   再由 policy.evaluate() 据此升 riskLevel / 改 enginePreference / 强制审批
  const intent = router.route({
    rawText: input.query,
    mode: input.mode,
    frontendPrimary: input.frontendPrimary ?? "search",
  })

  if (input.maxResults) intent.maxResults = input.maxResults
  if (input.depth) intent.depth = input.depth
  if (input.allowedDomains) intent.allowedDomains = input.allowedDomains
  if (input.blockedDomains) intent.blockedDomains = input.blockedDomains

  const policyResult = policy.evaluate(intent)
  const planner = createSearchWorkflowPlanner()
  const { plan } = planner.plan(intent, policyResult)

  // 3. 任务标识生成
  // I2 修复：search taskId 前缀统一为 `task-`，与 chat-search-bridge / task-dispatch-service 对齐
  const taskId = `task-${crypto.randomUUID()}`
  const workflowRunId = input.workflowRunId ?? null
  const traceId = input.traceId

  // 3.5 幂等查重
  const idempotencyKey = input.idempotencyKey ?? null
  if (idempotencyKey) {
    const existing = await prisma.searchTask.findUnique({
      where: {
        workspace_idempotency_key_unique: {
          workspaceId: ctx.workspaceId,
          idempotencyKey,
        },
      },
      select: {
        taskId: true,
        workflowRunId: true,
        traceId: true,
        executionStatus: true,
        approvalStatus: true,
      },
    })
    if (existing) {
      return {
        taskId: existing.taskId,
        workflowRunId: existing.workflowRunId,
        traceId: existing.traceId,
        intent,
        policy: policyResult,
        plan,
        approvalCheckpointId: undefined,
        envelope: {
          taskId: existing.taskId,
          engineType: "replay",
          riskLevel: policyResult.riskLevel,
          approvalStatus: existing.approvalStatus,
        },
        idempotentReplay: true,
      }
    }
  }

  // 3.6 BrowserProfile 校验
  let resolvedBrowserProfileId: string | null = null
  let resolvedBrowserProfile: {
    id: string
    profileId: string
    userAgent: string | null
    javaScriptEnabled: boolean
    cookieScopes: string
    targetSites: string
  } | null = null
  if (input.browserProfileId) {
    const profile = await prisma.browserProfile.findFirst({
      where: {
        workspaceId: ctx.workspaceId,
        OR: [
          { profileId: input.browserProfileId },
          { id: input.browserProfileId },
        ],
      },
      select: {
        id: true,
        profileId: true,
        userAgent: true,
        javaScriptEnabled: true,
        cookieScopes: true,
        targetSites: true,
        status: true,
      },
    })
    if (!profile) {
      throw new DispatchCoreError(404, "browserProfileId 不存在或无权访问")
    }
    if (profile.status !== "active") {
      throw new DispatchCoreError(
        409,
        `浏览器 Profile 已处于 ${profile.status} 状态，不可使用`,
      )
    }
    resolvedBrowserProfileId = profile.id
    resolvedBrowserProfile = {
      id: profile.id,
      profileId: profile.profileId,
      userAgent: profile.userAgent,
      javaScriptEnabled: profile.javaScriptEnabled,
      cookieScopes: profile.cookieScopes,
      targetSites: profile.targetSites,
    }
  }

  // 4. 写 SearchTask 与 AuditEntry（预记录模式）
  const actor = await actorFromSession()
  // userId 兜底链：ctx.userId → actor.userId → "anonymous"
  // Prisma schema 要求 SearchTask.userId 非空，因此不能传 undefined。
  const resolvedUserId =
    ctx.userId ||
    (typeof actor === "object" && actor !== null && "userId" in actor
      ? String((actor as { userId?: unknown }).userId ?? "")
      : "") ||
    "anonymous"
  const auditEntry = await createAuditEntry({
    actor,
    action: "search.dispatch",
    targetType: "search",
    targetId: taskId,
    detail: `派发搜索任务: ${intent.type}`,
    riskLevel:
      policyResult.riskLevel === "L3_high" ||
      policyResult.riskLevel === "L4_critical"
        ? "high"
        : "medium",
    workspaceId: ctx.workspaceId,
    automationLevel: workspaceAutomation ?? "L2",
    triggeredBy: "user",
    contextSnapshot: {
      intentType: intent.type,
      engineType: policyResult.enginePreference[0],
      approvalRequired: policyResult.requiresApproval,
      idempotencyKey,
    },
  })

  try {
    const persisted = await prisma.searchTask.create({
      data: {
        taskId,
        workspaceId: ctx.workspaceId,
        workflowRunId,
        traceId,
        industryId: input.industryId,
        agentId: input.agentId,
        userId: resolvedUserId,
        intentType: intent.type,
        riskLevel: policyResult.riskLevel,
        engineType: policyResult.enginePreference[0] ?? "general",
        approvalStatus: policyResult.requiresApproval ? "pending" : "approved",
        query: intent.query,
        targetJson: cleanJsonValue({
          entities: intent.entities,
          allowedDomains: input.allowedDomains ?? intent.allowedDomains,
          blockedDomains: input.blockedDomains ?? intent.blockedDomains,
          maxResults: intent.maxResults ?? input.maxResults,
          depth: intent.depth ?? input.depth,
          // SEARCH-P2-#101：派发来源记录（audit / targetJson）
          triggeredBy: input.triggeredBy ?? "user",
        }),
        planJson: cleanJsonValue(plan),
        executionStatus: "dispatched",
        idempotencyKey,
        browserProfileId: resolvedBrowserProfileId,
      },
    })

    // 5. 高风险 → 创建/复用 ApprovalCheckpoint
    //    复用策略：同一 workspace 内查找有效期内已批准的搜索类检查点，避免反复审批
    let approvalCheckpointId: string | undefined
    if (policyResult.requiresApproval) {
      const existingApproved = await prisma.approvalCheckpoint.findFirst({
        where: {
          workspaceId: ctx.workspaceId,
          decision: "approved",
          expiresAt: { gt: new Date() },
          actionSummary: { contains: "search.dispatch" },
        },
        orderBy: { createdAt: "desc" },
        select: { checkpointId: true, expiresAt: true },
      })

      if (existingApproved) {
        approvalCheckpointId = existingApproved.checkpointId
      } else {
        // P0-F.4 修复：经 createApprovalCheckpoint 统一入口（补全 APPROVAL_REQUESTED 审计 + 幂等查重）
        //   - triggerReason 用 ApprovalTriggerReason 枚举（risk.level.high / risk.level.critical / manual.escalation）
        //   - riskLevel 需从 SearchRiskLevel (L1_low..L4_critical) 映射为 RiskLevel (low..critical)
        const mappedRiskLevel: RiskLevel = SEARCH_RISK_TO_APPROVAL_RISK[policyResult.riskLevel] ?? "high"
        const triggerReason: ApprovalTriggerReason =
          policyResult.riskLevel === "L4_critical" ? "risk.level.critical"
          : policyResult.riskLevel === "L3_high" ? "risk.level.high"
          : "manual.escalation"
        const checkpoint = await createApprovalCheckpoint({
          workspaceId: ctx.workspaceId,
          taskId,
          workflowRunId: workflowRunId ?? undefined,
          triggerReason,
          riskLevel: mappedRiskLevel,
          automationLevel: workspaceAutomation ?? "L3",
          actionSummary: `search.dispatch：${intent.query.slice(0, 60)}`.slice(0, 200),
          inputSnapshot: {
            intent,
            policy: policyResult,
            plan,
          },
          policySnapshotVersion: "1.0.0",
          expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
          creator: ctx.userId ?? "system",
        })
        approvalCheckpointId = checkpoint.checkpointId
      }
    }

    // 6. 构造派发给 OpenClaw 的 SearchTaskEnvelope
    // envelope.workflowRunId 是必填 string，独立搜索任务用空字符串占位，
    // 真正追溯靠 AuditLog.workflowRunId（与 persistReceipts 一致）。
    const envelopeRunId = workflowRunId ?? ""
    const envelope = buildSearchTaskEnvelope({
      intent,
      policy: policyResult,
      workflowRunId: envelopeRunId,
      traceId,
      workspaceId: ctx.workspaceId,
      industryId: input.industryId ?? "default",
      agentId: input.agentId ?? ctx.userId ?? "anonymous",
    })
    envelope.taskId = taskId

    if (resolvedBrowserProfile) {
      envelope.browserSessionProfile = {
        sessionId: `sess-${crypto.randomUUID()}`,
        isolated: true,
        javaScriptEnabled: resolvedBrowserProfile.javaScriptEnabled,
        allowedCookieDomains: parseCookieScopes(resolvedBrowserProfile.cookieScopes),
        userAgent: resolvedBrowserProfile.userAgent ?? undefined,
      }
    }

    await updateAuditEntry({
      auditId: auditEntry.auditId,
      status: "success",
      detail: `派发成功: taskId=${taskId}, approvalPending=${policyResult.requiresApproval}`,
    })

    void writeAuditLog({
      actor,
      action: "search.task.dispatched",
      targetType: "search_task",
      targetId: taskId,
      detail: `workflowRunId=${workflowRunId} traceId=${traceId}`,
      riskLevel:
        policyResult.riskLevel === "L3_high" ||
        policyResult.riskLevel === "L4_critical"
          ? "high"
          : "medium",
      workspaceId: ctx.workspaceId,
      workflowRunId: workflowRunId ?? undefined,
    }).catch(() => {})

    // 7. P0-#2：异步触发 BrowserRuntime
    void executeSearchTask({
      taskId,
      envelope,
      workspaceId: ctx.workspaceId,
      userId: ctx.userId ?? undefined,
    }).catch((err) => {
      logger.error("[dispatch-core] executeSearchTask 抛错", {
        taskId,
        error: err instanceof Error ? err.message : String(err),
      })
    })

    return {
      taskId: persisted.taskId,
      workflowRunId,
      traceId,
      intent,
      policy: policyResult,
      plan,
      approvalCheckpointId,
      envelope: {
        taskId: envelope.taskId,
        engineType: envelope.engineType,
        riskLevel: envelope.riskLevel,
        approvalStatus: envelope.approvalStatus,
      },
    }
  } catch (error) {
    await updateAuditEntry({
      auditId: auditEntry.auditId,
      status: "failed",
      detail: `派发失败: ${error instanceof Error ? error.message : "未知错误"}`,
    })
    logger.error("[dispatch-core] 派发失败", {
      taskId,
      error: error instanceof Error ? error.message : String(error),
    })
    void resolveFailureAction("network_error", 0, 1)
    throw error
  }
}

/**
 * 错误码 + 消息。可携带 HTTP 状态码，以让路由薄壳返回正确的状态。
 */
export class DispatchCoreError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

/**
 * 解析 BrowserProfile.cookieScopes（JSON 字符串）→ string[]。
 */
function parseCookieScopes(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed)
      ? (parsed as string[]).filter((s) => typeof s === "string")
      : []
  } catch {
    return []
  }
}

/**
 * 把 dispatch-core 的深度值映射到 hermes-kernel 期望的字符串。
 *    MVP "standard" → 内部 "standard"
 *    MVP "enhanced" → 内部 "deep"（最深的合法档）
 */
export function mapDepthModeToInternal(
  mode: "standard" | "enhanced",
): "standard" | "deep" {
  return mode === "enhanced" ? "deep" : "standard"
}

/**
 * 深度清理对象中的 undefined 字段，使其成为合法 Prisma.InputJsonValue。
 *
 * Prisma 7 typed client 对 InputJsonValue 校验严格：值必须为 JSON 兼容类型
 * （string / number / boolean / null / object / array），不允许 undefined。
 * 未过滤的 undefined 会导致 "Invalid ... prisma.X.create() invocation" 错误。
 *
 * 与 `JSON.stringify` 不同：JSON.stringify 会把 undefined 字段直接删除（不报错），
 * 但 Prisma 在 typed client 序列化前已校验对象结构，因此必须显式过滤。
 */
function cleanJsonValue(value: unknown): Prisma.InputJsonValue {
  if (value === null || value === undefined) return null as unknown as Prisma.InputJsonValue
  if (typeof value === "string" || typeof value === "boolean") {
    return value
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : (null as unknown as Prisma.InputJsonValue)
  }
  if (Array.isArray(value)) {
    return value.map((v) =>
      v === undefined ? null : cleanJsonValue(v),
    ) as Prisma.InputJsonValue
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>
    const out: Record<string, Prisma.InputJsonValue> = {}
    for (const key of Object.keys(obj)) {
      const v = obj[key]
      if (v === undefined) continue
      out[key] = cleanJsonValue(v)
    }
    return out
  }
  // function / symbol / bigint 等不支持类型 → 降级为 null
  return null as unknown as Prisma.InputJsonValue
}
