/**
 * /api/agents/[id]/connectors — 智能体连接器绑定治理路由（B3 修复）
 *
 * 三域归属：Hermes 控制核 — HarnessProposal 生命周期
 *
 * 治理流程（仿 /skill-bindings）：
 *   PUT  → 创建 HarnessProposal(proposalType=connector_policy) + ApprovalCheckpoint(acp- 前缀)
 *   GET  → 返回当前 Agent.bindConnectors 列表
 *   POST → 单个 connector 绑定（同样走 Proposal）
 *
 * 设计依据：AGENTS.md §4 Harness 治理闭环 + CLAUDE.md §2.3 Runtime-First Evolution
 *           连接器变更必须经审批生效，禁止 PATCH /api/agents/[id] 直写 bindConnectors
 */
import { prisma } from "@/lib/prisma"
import { withRBAC } from "@/lib/server/api-handler"
import type { RouteContext } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { ApiResponse } from "@/lib/server/api-response"
import {
  createAuditEntry,
  updateAuditEntry,
  actorFromSession,
} from "@/lib/server/audit"
import {
  createApprovalCheckpoint,
  PROPOSAL_APPROVAL_EXPIRY_MS,
} from "@/lib/server/approval"
import crypto from "crypto"
import { logger } from "@/lib/logger"

// ==============================
// PUT /api/agents/[id]/connectors — 批量更新连接器绑定（走 Proposal）
// ==============================

export const PUT = withRBAC<{ params: Promise<{ id: string }> }>(
  async (
    request: Request,
    ctx: WorkspaceContext,
    routeCtx: RouteContext<{ id: string }>,
  ) => {
    const { id: agentId } = await routeCtx.params
    const actor = await actorFromSession()

    // 1. 验证 Agent 存在
    const agent = await prisma.agent.findUnique({
      where: { id: agentId, workspaceId: ctx.workspaceId },
    })
    if (!agent) {
      return ApiResponse.error("智能体不存在", 404)
    }

    // 2. 解析 body
    let body: { connectorBindings?: Array<{ connectorId: string; enabled: boolean }> }
    try {
      body = await request.json()
    } catch {
      return ApiResponse.error("请求体解析失败", 400)
    }

    const patches = body.connectorBindings
    if (!Array.isArray(patches)) {
      return ApiResponse.error("参数 'connectorBindings' 必须是数组", 400)
    }

    // 3. 计算最终绑定列表
    let currentBoundIds: string[] = []
    try {
      currentBoundIds = JSON.parse(agent.bindConnectors || "[]")
    } catch {
      currentBoundIds = []
    }

    const boundSet = new Set<string>(currentBoundIds)
    for (const patch of patches) {
      if (typeof patch !== "object" || !patch.connectorId) {
        return ApiResponse.error("绑定配置格式错误", 400)
      }
      if (patch.enabled) {
        boundSet.add(patch.connectorId)
      } else {
        boundSet.delete(patch.connectorId)
      }
    }
    const finalConnectorIds = Array.from(boundSet)

    const addedCount = finalConnectorIds.filter(
      (id) => !currentBoundIds.includes(id),
    ).length
    const removedCount = currentBoundIds.filter(
      (id) => !finalConnectorIds.includes(id),
    ).length

    // 4. 二阶段审计：预记录 pending
    const auditEntry = await createAuditEntry({
      actor,
      action: "connector.bind.proposal",
      targetType: "proposal",
      targetId: "pending",
      detail: `提交智能体「${agent.name}」的连接器绑定变更提案`,
      riskLevel: "medium",
      workspaceId: ctx.workspaceId,
      automationLevel: "L3",
      triggeredBy: "user",
    })

    try {
      // 5. 创建 HarnessProposal（proposalType=connector_policy）
      const proposalId = `HEP-${Date.now()}`
      const proposalDbId = crypto.randomUUID()

      const proposal = await prisma.harnessProposal.create({
        data: {
          id: proposalDbId,
          proposalId,
          workspaceId: ctx.workspaceId,
          title: `修改智能体「${agent.name}」的连接器绑定`,
          severity: "medium",
          proposalType: "connector_policy",
          triggeredBy: "manual",
          triggerReason: "用户手动调整连接器绑定",
          problemStatement: `智能体 ${agent.name} 需要重新绑定连接器`,
          evidence: JSON.stringify([
            "用户在智能体编辑器中手动提交连接器变更",
          ]),
          proposedChange: {
            targetComponent: "连接器策略",
            description: `将智能体「${agent.name}」的连接器绑定修改为 ${
              finalConnectorIds.length
            } 个`,
            riskLevel: "medium",
            automationLevel: "L3",
            agentId: agent.id,
            connectorBindings: finalConnectorIds,
            addedCount,
            removedCount,
          },
          requiresHumanApproval: true,
          estimatedImpact: "更新智能体可用连接器范围，影响外部动作能力",
          affectedAgents: JSON.stringify([agent.id]),
          rollbackPlan: "审批拒绝后自动恢复原 bindConnectors 字段",
          status: "draft",
          previousSnapshot: {
            agentId: agent.id,
            bindConnectors: currentBoundIds,
            harnessVersion: agent.harnessVersion,
          },
        },
      })

      // 6. 创建 ApprovalCheckpoint（acp- 前缀租约）
      const checkpointId = `acp-${crypto.randomUUID()}`
      await createApprovalCheckpoint({
        checkpointId,
        proposalId: proposal.id,
        workspaceId: proposal.workspaceId,
        triggerReason: "manual.escalation",
        riskLevel: "medium",
        automationLevel: "L3",
        actionSummary: `修改智能体连接器绑定待审批：${proposal.title}`,
        inputSnapshot: {
          proposalId: proposal.id,
          agentId: agent.id,
          proposedConnectors: finalConnectorIds,
          checkpointId,
        },
        policySnapshotVersion: agent.harnessVersion || "1.0.0",
        expiresAt: new Date(Date.now() + PROPOSAL_APPROVAL_EXPIRY_MS),
        creator: actor,
      } as any)

      await updateAuditEntry({
        auditId: auditEntry.auditId,
        status: "success",
        detail: `连接器绑定提案已创建：${proposal.proposalId}（+${addedCount} / -${removedCount}）`,
      })

      return ApiResponse.ok({
        proposalId: proposal.proposalId,
        checkpointId,
        addedCount,
        removedCount,
        finalConnectorIds,
        message: `连接器绑定变更提案已提交，等待审批（提案 ID: ${proposal.proposalId}）`,
      })
    } catch (err: any) {
      await updateAuditEntry({
        auditId: auditEntry.auditId,
        status: "failed",
        detail: err instanceof Error ? err.message : "未知错误",
      })
      return ApiResponse.error(
        `提交连接器绑定变更提案失败: ${err instanceof Error ? err.message : "未知错误"}`,
        500,
      )
    }
  },
  "MEMBER",
)

export const PATCH = PUT

// ==============================
// GET /api/agents/[id]/connectors — 查询当前连接器绑定
// ==============================

export const GET = withRBAC<{ params: Promise<{ id: string }> }>(
  async (
    _request: Request,
    ctx: WorkspaceContext,
    routeCtx: RouteContext<{ id: string }>,
  ) => {
    try {
      const { id: agentId } = await routeCtx.params
      const agent = await prisma.agent.findUnique({
        where: { id: agentId, workspaceId: ctx.workspaceId },
        select: { bindConnectors: true, name: true },
      })
      if (!agent) {
        return ApiResponse.error("智能体不存在", 404)
      }

      let connectorIds: string[] = []
      try {
        const parsed = JSON.parse(agent.bindConnectors || "[]")
        if (Array.isArray(parsed)) connectorIds = parsed
      } catch {
        connectorIds = []
      }

      // 同时查询 pending 提案，便于前端提示
      const pendingProposals = await prisma.harnessProposal.findMany({
        where: {
          workspaceId: ctx.workspaceId,
          proposalType: "connector_policy",
          status: { in: ["draft", "pending"] },
        },
        select: {
          proposalId: true,
          status: true,
          proposedChange: true,
          createdAt: true,
        },
        take: 10,
        orderBy: { createdAt: "desc" },
      })

      return ApiResponse.ok({
        connectors: connectorIds,
        pendingProposals,
      })
    } catch (error) {
      logger.error("GET /api/agents/[id]/connectors: 失败", {
        error: error instanceof Error ? error.message : "未知错误",
      })
      return ApiResponse.error("查询连接器绑定失败", 500)
    }
  },
  "VIEWER",
)

// ==============================
// POST /api/agents/[id]/connectors — 单个连接器绑定（走 Proposal）
// ==============================

export const POST = withRBAC<{ params: Promise<{ id: string }> }>(
  async (
    request: Request,
    ctx: WorkspaceContext,
    routeCtx: RouteContext<{ id: string }>,
  ) => {
    try {
      const { id: agentId } = await routeCtx.params
      const actor = await actorFromSession()

      let body: { connectorId?: string; enabled?: boolean }
      try {
        body = await request.json()
      } catch {
        return ApiResponse.error("请求体解析失败", 400)
      }

      if (!body.connectorId || typeof body.connectorId !== "string") {
        return ApiResponse.error("参数 'connectorId' 必须为非空字符串", 400)
      }

      const enabled = body.enabled !== false

      // 复用 PUT 逻辑
      const patchBody = {
        connectorBindings: [
          { connectorId: body.connectorId, enabled },
        ],
      }
      const fakeRequest = new Request(request.url, {
        method: "PUT",
        headers: request.headers,
        body: JSON.stringify(patchBody),
      })
      return await PUT(fakeRequest, ctx, routeCtx)
    } catch (error) {
      logger.error("POST /api/agents/[id]/connectors: 失败", {
        error: error instanceof Error ? error.message : "未知错误",
      })
      return ApiResponse.error(
        error instanceof Error ? error.message : "连接器绑定失败",
        500,
      )
    }
  },
  "MEMBER",
)
