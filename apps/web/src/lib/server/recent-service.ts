/**
 * Recent Records Service — 最近记录聚合
 *
 * —— 对话类型：直接查 Conversation 表（不依赖 AuditLog，保证所有历史对话可见）
 * —— 其他类型：查 AuditLog（task / project / file / upgrade / workflow / approval / connector）
 * —— 合并结果按 updatedAt 降序排列
 */
import { prisma } from "@/lib/prisma"
import { writeAgentLog } from "@/lib/server/agent-log"
import { logger } from "@/lib/logger"
import type { RecentRecordItem } from "@/lib/api-client"

const LIMIT = 50

// ============================================================
// 辅助函数
// ============================================================

/** targetType + projectId → 跳转链接 */
function buildConversationLink(conversationId: string, projectId?: string | null): string {
  return projectId
    ? `/projects/${projectId}?load=${conversationId}`
    : `/workspace/chat?load=${conversationId}`
}

/** action 标签映射（供无 detail 记录使用） */
const ACTION_LABELS: Record<string, string> = {
  "conversation.create": "新对话已创建",
  "conversation.message": "新消息",
  "task.create": "新任务已创建",
  "task.dispatch": "任务已派发",
  "task.cancel": "任务已取消",
  "project.create": "新项目已创建",
  "project.update": "项目已更新",
  "project.archive": "项目已归档",
  "workflow.generate": "工作流已生成",
  "workflow.run": "工作流已启动",
  "file.upload": "文件已上传",
  "file.delete": "文件已删除",
  "proposal.create": "新提案已提交",
  "proposal.approve": "提案已批准",
  "proposal.reject": "提案已驳回",
  "connector.create": "连接器已创建",
  "connector.authorize": "连接器已授权",
  "approval.requested": "审批已发起",
  "approval.resolved": "审批已通过",
  "approval.rejected": "审批已驳回",
}

function formatActionLabel(action: string): string {
  return ACTION_LABELS[action] ?? action
}

/** 提取展示标题 */
function extractTitle(detail: string | null, action: string): string {
  if (detail) return detail
  return formatActionLabel(action)
}

// ============================================================
// type 筛选 → action 映射（仅用于 AuditLog 查询）
// ============================================================

const TYPE_ACTION_MAP: Record<string, string[]> = {
  conversation: ["conversation.create", "conversation.message"],
  task: ["task.create", "task.dispatch", "task.cancel"],
  project: ["project.create", "project.update", "project.archive"],
  file: ["file.upload", "file.delete"],
  upgrade: ["proposal.create", "proposal.approve", "proposal.reject"],
  workflow: ["workflow.generate", "workflow.run"],
  approval: [
    "approval.requested",
    "approval.resolved",
    "approval.rejected",
    "proposal.approve",
    "proposal.reject",
  ],
  connector: ["connector.create", "connector.authorize", "connector.execute"],
}

/**
 * "最近"可展示的 AuditLog action 白名单（type=all 时使用）。
 *
 * 根因防线（v3.6 §14.2/§14.5）：AuditLog 会记录大量内部治理 / 投影 / 读取类
 * 事件（如 conversation.projection.read，detail 形如 "blocks=answer,..."）。
 * 这些技术记录绝不能作为面向用户的"最近"条目泄漏出去。
 *
 * 因此这里采用**白名单**而非黑名单：只有明确定义在 TYPE_ACTION_MAP 中的
 * 用户可见 action 才进入聚合结果。任何未来新增的内部审计 action 默认被拒，
 * 从根本上杜绝技术字符串泄漏到 UI（避免黑名单遗漏导致问题反复出现）。
 *
 * 排除 conversation.* —— 对话记录由 Conversation 表直接提供。
 */
const RECENT_VISIBLE_ACTIONS: string[] = Array.from(
  new Set(
    Object.entries(TYPE_ACTION_MAP)
      .filter(([type]) => type !== "conversation")
      .flatMap(([, actions]) => actions),
  ),
)

// ============================================================
// 核心函数
// ============================================================

/**
 * 获取最近记录
 *
 * —— 对话类型：直接查 Conversation 表（按 updatedAt 降序，按 userId 隔离保证数据主权）
 * —— 其他类型：查 AuditLog（status=success）
 * —— 合并结果按时间降序排列
 */
export async function getRecentRecords(
  workspaceId: string,
  type: string,
  userId?: string,
): Promise<{ records: RecentRecordItem[] }> {
  const start = Date.now()
  try {
    const records: RecentRecordItem[] = []

    // 对话类型：直接查 Conversation 表（不依赖 AuditLog）
    // 关键修复：按 userId 隔离，每个用户只能看到自己创建的对话
    if (type === "all" || type === "conversation") {
      const conversations = await prisma.conversation.findMany({
        where: { workspaceId, ...(userId ? { userId } : {}) },
        orderBy: { updatedAt: "desc" },
        take: LIMIT,
        select: {
          id: true,
          title: true,
          projectId: true,
          updatedAt: true,
        },
      })

      for (const conv of conversations) {
        records.push({
          id: conv.id,
          type: "conversation",
          title: conv.title,
          timestamp: conv.updatedAt.toISOString(),
          href: buildConversationLink(conv.id, conv.projectId),
          action: "conversation.message",
          traceId: conv.id,
          targetType: "conversation",
          targetId: conv.id,
          status: "success",
          projectId: conv.projectId,
          meta: {
            actor: "user",
            action: "conversation.message",
            targetType: "conversation",
            targetId: conv.id,
          },
        })
      }
    }

    // 其他类型：查 AuditLog
    if (type === "all" || type !== "conversation") {
      const auditWhere: Record<string, unknown> = {
        workspaceId,
        status: "success",
      }

      // 排除 conversation 类型（已直接查 Conversation 表）
      if (type === "all") {
        // 白名单：仅放行 TYPE_ACTION_MAP 中明确定义的用户可见 action。
        // 未知 / 内部审计 action（如 conversation.projection.read）默认被拒，
        // 从根本上防止技术 detail 泄漏到"最近"（v3.6 §14.2/§14.5）。
        auditWhere.action = { in: RECENT_VISIBLE_ACTIONS }
      } else if (TYPE_ACTION_MAP[type]) {
        auditWhere.action = { in: TYPE_ACTION_MAP[type] }
      } else {
        // 未知筛选类型：不返回任何 AuditLog 记录（安全默认）
        auditWhere.action = { in: [] }
      }

      const logs = await prisma.auditLog.findMany({
        where: auditWhere,
        orderBy: { createdAt: "desc" },
        take: LIMIT,
        select: {
          id: true,
          action: true,
          actor: true,
          targetType: true,
          targetId: true,
          detail: true,
          riskLevel: true,
          status: true,
          workflowRunId: true,
          createdAt: true,
        },
      })

      // 对相同资源类型与资源的最近审计事件在内存中去重
      const seen = new Set<string>()
      const uniqueLogs = []
      for (const log of logs) {
        const key = `${log.targetType}-${log.targetId}`
        if (!seen.has(key)) {
          seen.add(key)
          uniqueLogs.push(log)
        }
      }

      // 批量提取会话的 projectId（用于跳转链接）
      const conversationIds = uniqueLogs
        .filter((l) => l.targetType === "conversation")
        .map((l) => l.targetId)

      const convProjectMap = new Map<string, string | null>()
      if (conversationIds.length > 0) {
        const conversations = await prisma.conversation.findMany({
          where: { id: { in: conversationIds } },
          select: { id: true, projectId: true },
        })
        for (const c of conversations) {
          convProjectMap.set(c.id, c.projectId)
        }
      }

      for (const log of uniqueLogs) {
        const uiType = inferUiTypeFromAction(log.action)
        const associatedProjectId = log.targetType === "conversation"
          ? convProjectMap.get(log.targetId) || null
          : null

        const href = buildResourceLink(
          log.targetType,
          log.targetId,
          log.action,
          log.workflowRunId,
          associatedProjectId,
        )

        records.push({
          id: log.id,
          type: uiType,
          title: extractTitle(log.detail, log.action),
          timestamp: log.createdAt.toISOString(),
          href,
          action: log.action,
          traceId: log.id,
          workflowRunId: log.workflowRunId ?? undefined,
          targetType: log.targetType,
          targetId: log.targetId,
          status: log.status,
          projectId: associatedProjectId,
          meta: {
            actor: log.actor,
            riskLevel: log.riskLevel,
            action: log.action,
            targetType: log.targetType,
            targetId: log.targetId,
            workflowRunId: log.workflowRunId,
          },
        })
      }
    }

    // 合并结果按时间降序排列
    records.sort((a, b) => {
      const timeA = new Date(a.timestamp).getTime()
      const timeB = new Date(b.timestamp).getTime()
      return timeB - timeA
    })

    // 截断到 LIMIT
    return { records: records.slice(0, LIMIT) }
  } catch (error) {
    logger.error(
      `recent-service: 查询失败 — ${error instanceof Error ? error.message : String(error)}`,
    )
    void writeAgentLog({
      source: "hermes-chat",
      taskName: "最近记录聚合",
      status: "error",
      duration: `${((Date.now() - start) / 1000).toFixed(1)}s`,
      detail: error instanceof Error ? error.message : "查询失败",
    })
    return { records: [] }
  }
}

/** action 前缀 → UI type 推断 */
function inferUiTypeFromAction(action: string): RecentRecordItem["type"] {
  const prefix = action.split(".")[0]
  const map: Record<string, RecentRecordItem["type"]> = {
    conversation: "conversation",
    task: "task",
    project: "project",
    file: "file",
    proposal: "upgrade",
    workflow: "workflow",
    connector: "connector",
    approval: "approval",
  }
  return map[prefix] ?? "system"
}

/** targetType + action → 跳转链接 */
function buildResourceLink(
  targetType: string,
  targetId: string,
  action: string,
  workflowRunId: string | null | undefined,
  projectId?: string | null,
): string {
  const linkMap: Record<string, string> = {
    conversation: projectId
      ? `/projects/${projectId}?load=${targetId}`
      : `/workspace/chat?load=${targetId}`,
    task: `/workspace/tasks`,
    project: `/projects/${targetId}`,
    proposal: `/workspace/settings?tab=harness`,
    workflow: workflowRunId
      ? `/workspace/workflows/runs/${workflowRunId}`
      : `/workspace/workflows`,
    agent: `/brain/agents/${targetId}`,
    connector: `/workspace/brain/connectors`,
    approval: `/workspace/approvals`,
    file: `/files`,
    memory: `/workspace/brain/memory`,
  }
  return linkMap[targetType] ?? `/workspace/chat`
}
