import { prisma } from "@/lib/prisma"
import { stringifyJsonField } from "@/lib/api-utils"
import { writeAuditLog, actorFromSession, createAuditEntry, updateAuditEntry } from "@/lib/server/audit"
import { writeAgentLog } from "@/lib/server/agent-log"
import { checkConfirmQuery, checkConfirmValue, checkAutomationGate } from "@/lib/server/guardrail"

export class AgentMutationError extends Error {
  constructor(public readonly httpStatus: number, message: string, public readonly response?: Response) { super(message); this.name = "AgentMutationError" }
}

const VALID_AGENT_STATUS_TRANSITIONS: Record<string, string[]> = {
  idle: ["running", "paused"],
  running: ["idle", "paused"],
  paused: ["running", "idle"],
  error: ["idle", "running"],
}

/** 自动化授权等级白名单（值域与契约 AutomationLevel L1–L4 对齐） */
const AUTOMATION_LEVEL_VALUES = ["L1", "L2", "L3", "L4"] as const
type AutomationLevelValue = (typeof AUTOMATION_LEVEL_VALUES)[number]
function isAutomationLevelValue(v: string | undefined): v is AutomationLevelValue {
  return typeof v === "string" && (AUTOMATION_LEVEL_VALUES as readonly string[]).includes(v)
}

/** 查询 Agent 当前 Harness 治理状态（从最新 HarnessProposal 派生） */
async function getAgentHarnessStatus(id: string): Promise<string> {
  const proposals = await prisma.harnessProposal.findMany({
    where: { status: { in: ["draft", "pending", "approved", "canary", "active", "rolled_back"] } },
    orderBy: { createdAt: "desc" },
    take: 50,
  })
  const latest = proposals.find((p) => {
    try {
      const ids: unknown = JSON.parse((p.affectedAgents as string) ?? "[]")
      return Array.isArray(ids) && ids.includes(id)
    } catch {
      return false
    }
  })
  return (latest?.status as string) ?? "none"
}

interface PatchAgentBody {
  name?: string
  role?: string
  description?: string
  status?: string
  memoryPermission?: string
  automationLevel?: "L1" | "L2" | "L3" | "L4"
  category?: string[]
  bindConnectors?: unknown
  canDo?: unknown
  cannotDo?: unknown
  confirm?: unknown
}

export async function patchAgent(id: string, workspaceId: string, body: PatchAgentBody) {
  const existing = await prisma.agent.findUnique({ where: { id, workspaceId } })
  if (!existing) throw new AgentMutationError(404, "智能体不存在")
  const isBoundaryChange = body.canDo !== undefined || body.cannotDo !== undefined
  if (isBoundaryChange) {
    const gate = await checkAutomationGate({ automationLevel: body.automationLevel ?? existing.automationLevel, riskLevel: "high", confirmed: body.confirm === true, actionName: "修改任务边界" })
    if (!gate.ok) throw new AgentMutationError(409, "需确认", gate.response)
    const guard = await checkConfirmValue(body.confirm, "修改智能体任务边界需二次确认")
    if (!guard.ok) throw new AgentMutationError(409, "需确认", guard.response)
  }

  // 状态变更治理：启动 Agent 必须处于 active Harness 状态
  if (body.status !== undefined && body.status !== existing.status) {
    const allowed = VALID_AGENT_STATUS_TRANSITIONS[existing.status] ?? []
    if (!allowed.includes(body.status)) {
      throw new AgentMutationError(409, `状态变更被阻止：${existing.status} → ${body.status} 不是合法转移`)
    }
    if (body.status === "running") {
      const harnessStatus = await getAgentHarnessStatus(id)
      if (harnessStatus !== "active" && harnessStatus !== "none") {
        throw new AgentMutationError(409, `Harness 尚未激活（当前状态：${harnessStatus}），请在审批通过且 Canary 晋级后再启动智能体`)
      }
    }
  }

  // 边界变更：自动化等级发生变更
  const isAutomationLevelChange = body.automationLevel !== undefined && body.automationLevel !== existing.automationLevel
  let auditEntry: { auditId: string; ok: boolean } | null = null
  if (isAutomationLevelChange) {
    // 白名单收窄：审计入参 automationLevel 值域为 L1–L4。
    // 兜底分支（理论上不可达）回退到现有 DB 等级，保证审计与库内状态一致。
    const nextAutomationLevel = isAutomationLevelValue(body.automationLevel)
      ? body.automationLevel
      : isAutomationLevelValue(existing.automationLevel)
        ? existing.automationLevel
        : "L1"
    auditEntry = await createAuditEntry({
      actor: await actorFromSession(),
      action: "automation.level.change",
      targetType: "agent",
      targetId: id,
      detail: `修改智能体「${existing.name}」自动化等级: ${existing.automationLevel} → ${body.automationLevel}`,
      riskLevel: "high",
      workspaceId,
      automationLevel: nextAutomationLevel,
      contextSnapshot: {
        agentId: id,
        agentName: existing.name,
        oldLevel: existing.automationLevel,
        newLevel: body.automationLevel,
      }
    })
  }

  try {
    const data: Record<string, unknown> = {}
    for (const k of ["name", "role", "description", "status", "memoryPermission", "automationLevel"] as const) if (body[k] !== undefined) data[k] = body[k]
    // P0-2 修复（2026-07-07）：从 patchAgent 移除 bindSkills 的直接写入。
    // bindSkills 变更必须走 PATCH /api/agents/[id]/skill-bindings 提案审批流程，
    // 由 harness-proposal-service.ts:applyProposalChangesIfAny 在审批通过后双写。
    // bindConnectors 暂保留（不在本次 P0-2 范围；ConnectorPolicy 治理边界另议）。
    for (const k of ["category", "bindConnectors", "canDo", "cannotDo"] as const) if (body[k] !== undefined) data[k] = stringifyJsonField(body[k])
    const agent = await prisma.agent.update({ where: { id }, data })
    if (body.status !== undefined && body.status !== existing.status) void writeAgentLog({ workspaceId, agentId: id, source: "agent", taskName: `状态变更: ${existing.status} → ${body.status}`, status: body.status === "error" ? "error" : "success", duration: "0ms", detail: "手动触发状态变更" })
    if (isBoundaryChange) void writeAuditLog({ actor: await actorFromSession(), action: "update.agent.boundary", targetType: "agent", targetId: id, detail: existing.name, riskLevel: "high", workspaceId })
    
    if (auditEntry?.ok) {
      await updateAuditEntry({
        auditId: auditEntry.auditId,
        status: "success",
        detail: `成功将智能体「${existing.name}」自动化等级修改为 ${body.automationLevel}`,
      })
    }
    
    return agent
  } catch (error) {
    if (auditEntry?.ok) {
      await updateAuditEntry({
        auditId: auditEntry.auditId,
        status: "failed",
        detail: `修改自动化等级失败: ${error instanceof Error ? error.message : "未知错误"}`,
      })
    }
    throw error
  }
}

export async function deleteAgent(id: string, workspaceId: string, request: Request) {
  const existing = await prisma.agent.findUnique({ where: { id, workspaceId } })
  if (!existing) throw new AgentMutationError(404, "智能体不存在")
  const guard = await checkConfirmQuery(request, "删除智能体需二次确认")
  if (!guard.ok) throw new AgentMutationError(409, "需确认", guard.response)
  await prisma.agentLog.updateMany({ where: { agentId: id }, data: { archivedAt: new Date() } })
  await prisma.agent.delete({ where: { id, workspaceId } })
  void writeAuditLog({ actor: guard.actor, action: "delete.agent", targetType: "agent", targetId: id, detail: existing.name, riskLevel: "high", workspaceId })
  return { message: "智能体已删除" }
}
