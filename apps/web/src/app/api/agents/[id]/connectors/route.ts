/**
 * /api/agents/[id]/connectors — 智能体连接器绑定治理路由（B3 修复 + D3 重构）
 *
 * 三域归属：Hermes 控制核 — HarnessProposal 生命周期
 *
 * 治理流程（仿 /skill-bindings）：
 *   PUT  → 创建 HarnessProposal(proposalType=connector_policy) + ApprovalCheckpoint(acp- 前缀)
 *   GET  → 返回当前 Agent.bindConnectors 列表 + pending 提案
 *   POST → 单个 connector 绑定（同样走 Proposal）
 *
 * D3 修复（2026-07-20）：
 *   将内联业务逻辑提取到 /lib/server/connector-binding-proposal-service.ts 共享服务，
 *   供 /api/agents/[id]/connectors 和 /api/brain/agents/[id]/connectors 复用，
 *   避免代码重复，符合 §8.2 三域 Store 隔离的薄门卫设计。
 *
 * 设计依据：AGENTS.md §4 Harness 治理闭环 + CLAUDE.md §2.3 Runtime-First Evolution
 *           连接器变更必须经审批生效，禁止 PATCH /api/agents/[id] 直写 bindConnectors
 */
import { withRBAC, type RouteContext } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { ApiResponse } from "@/lib/server/api-response"
import { actorFromSession } from "@/lib/server/audit"
import {
  createConnectorBindingProposal,
  getAgentConnectorBindings,
  type ConnectorBindingPatch,
} from "@/lib/server/connector-binding-proposal-service"
import { logger } from "@/lib/logger"

type RouteCtx = RouteContext<{ id: string }>

// ==============================
// PUT /api/agents/[id]/connectors — 批量更新连接器绑定（走 Proposal）
// ==============================

export const PUT = withRBAC(
  async (request: Request, ctx: WorkspaceContext, routeContext: RouteCtx) => {
    const { id: agentId } = await routeContext.params
    const actor = await actorFromSession()

    let body: { connectorBindings?: ConnectorBindingPatch[] } = {}
    try {
      body = await request.json()
    } catch {
      return ApiResponse.error("请求体解析失败", 400)
    }

    const patches = body.connectorBindings
    if (!Array.isArray(patches)) {
      return ApiResponse.error("参数 'connectorBindings' 必须是数组", 400)
    }

    const result = await createConnectorBindingProposal(
      ctx.workspaceId,
      agentId,
      actor,
      patches,
    )
    if (!result.ok) return result.response

    return ApiResponse.ok({
      proposalId: result.data.proposalId,
      checkpointId: result.data.checkpointId,
      addedCount: result.data.addedCount,
      removedCount: result.data.removedCount,
      finalConnectorIds: result.data.finalConnectorIds,
      message: `连接器绑定变更提案已提交，等待审批（提案 ID: ${result.data.proposalId}）`,
    })
  },
  "MEMBER",
)

export const PATCH = PUT

// ==============================
// GET /api/agents/[id]/connectors — 查询当前连接器绑定
// ==============================

export const GET = withRBAC(
  async (_request: Request, ctx: WorkspaceContext, routeContext: RouteCtx) => {
    try {
      const { id: agentId } = await routeContext.params
      const result = await getAgentConnectorBindings(ctx.workspaceId, agentId)
      if (!result) {
        return ApiResponse.error("智能体不存在", 404)
      }
      return ApiResponse.ok(result)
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

export const POST = withRBAC(
  async (request: Request, ctx: WorkspaceContext, routeContext: RouteCtx) => {
    try {
      const { id: agentId } = await routeContext.params
      const actor = await actorFromSession()

      let body: { connectorId?: string; enabled?: boolean } = {}
      try {
        body = await request.json()
      } catch {
        return ApiResponse.error("请求体解析失败", 400)
      }

      if (!body.connectorId || typeof body.connectorId !== "string") {
        return ApiResponse.error("参数 'connectorId' 必须为非空字符串", 400)
      }

      const enabled = body.enabled !== false
      const patches: ConnectorBindingPatch[] = [
        { connectorId: body.connectorId, enabled },
      ]

      const result = await createConnectorBindingProposal(
        ctx.workspaceId,
        agentId,
        actor,
        patches,
      )
      if (!result.ok) return result.response

      return ApiResponse.ok({
        proposalId: result.data.proposalId,
        checkpointId: result.data.checkpointId,
        addedCount: result.data.addedCount,
        removedCount: result.data.removedCount,
        finalConnectorIds: result.data.finalConnectorIds,
        message: `连接器绑定变更提案已提交，等待审批（提案 ID: ${result.data.proposalId}）`,
      })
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
