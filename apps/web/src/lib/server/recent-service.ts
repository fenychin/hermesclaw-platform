/**
 * Recent Records Service — 最近记录聚合
 *
 * v0.2 — 2026-07-21
 *  - LIMIT 从硬编码 50 改为可配置（默认 100，上限 200）
 *  - 新增 searchTerm 参数：对 Conversation.title 做 contains 模糊匹配
 *  - userId 过滤保留不变（数据主权，AGENTS.md §6.1）
 *
 * —— 对话类型：直接查 Conversation 表（不依赖 AuditLog，保证所有历史对话可见）
 * —— 其他类型：查 AuditLog（task / project / file / upgrade / workflow / approval / connector）
 * —— 合并结果按 updatedAt 降序排列
 */
import { prisma } from "@/lib/prisma"
import { writeAgentLog } from "@/lib/server/agent-log"
import { logger } from "@/lib/logger"
import type { RecentRecordItem } from "@/lib/api-client"

/** v0.2 — 默认拉取条数（原 50，提升至 100 避免常见场景被截断） */
const DEFAULT_LIMIT = 100

/** v0.2 — 单次查询硬上限（保护数据库与网络） */
const MAX_LIMIT = 200

/** v0.2 — 解析 limit 参数：默认 100，上限 200 */
function resolveLimit(limit?: number): number {
  if (!limit || !Number.isFinite(limit) || limit <= 0) return DEFAULT_LIMIT
  return Math.min(Math.floor(limit), MAX_LIMIT)
}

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
 * 白名单：所有"用户面向"的 AuditLog action（v0.3 — 2026-07-21 彻底修复）
 *
 * 背景：原 type=all 查询使用黑名单 `notIn: ["conversation.create", "conversation.message"]`，
 *   导致所有其他 conversation.* 前缀的治理型 action（conversation.projection.read /
 *   conversation.projection.cross_workspace_denied / conversation.render.fallback_used /
 *   conversation.update / conversation.userId.backfill 等）被错误展示在【最近】面板，
 *   表现为"blocks=answer"和"attempted read projection for conversation=..."等奇怪信息反复出现。
 *
 * 修复：改为白名单模式 —— type=all 时只查 TYPE_ACTION_MAP 中明确列出的非 conversation action。
 *   conversation 类型走 Conversation 表查询（line 128），不需要 AuditLog。
 *   未来新增任何治理型 action（如 conversation.projection.* / conversation.render.*）
 *   只要不在本白名单中，就自动被排除，根除"反复出现"问题。
 */
const RECENT_VISIBLE_ACTIONS: string[] = Array.from(
  new Set(
    Object.entries(TYPE_ACTION_MAP)
      .flatMap(([type, actions]) => (type === "conversation" ? [] : actions)),
  ),
)

// ============================================================
// 核心函数
// ============================================================

/**
 * 获取最近记录（v0.2 — 支持 searchTerm 与 limit）
 *
 * —— 对话类型：直接查 Conversation 表（按 updatedAt 降序，按 userId 隔离保证数据主权）
 * —— 其他类型：查 AuditLog（status=success）
 * —— 合并结果按时间降序排列
 *
 * @param workspaceId 工作区 ID（必填，数据主权边界）
 * @param type 类型筛选（all | conversation | task | project | file | upgrade | workflow | approval | connector）
 * @param userId 用户 ID（可选，用于数据主权隔离；为空时仅按 workspaceId 隔离）
 * @param options.searchTerm 搜索词（可选，对 Conversation.title 做 contains 模糊匹配，大小写不敏感）
 * @param options.limit 拉取条数（可选，默认 100，上限 200）
 */
export async function getRecentRecords(
  workspaceId: string,
  type: string,
  userId?: string,
  options?: { searchTerm?: string; limit?: number },
): Promise<{ records: RecentRecordItem[] }> {
  const start = Date.now()
  const limit = resolveLimit(options?.limit)
  // v0.2 — searchTerm 规范化：trim + 空字符串视为未提供
  const searchTerm = options?.searchTerm?.trim() || undefined
  try {
    const records: RecentRecordItem[] = []

    // 对话类型：直接查 Conversation 表（不依赖 AuditLog）
    // 关键修复：按 userId 隔离，每个用户只能看到自己创建的对话
    if (type === "all" || type === "conversation") {
      const conversationWhere: Record<string, unknown> = {
        workspaceId,
        ...(userId ? { userId } : {}),
      }
      // v0.2 — searchTerm 对 title 做 contains 模糊匹配
      if (searchTerm) {
        conversationWhere.title = { contains: searchTerm }
      }
      const conversations = await prisma.conversation.findMany({
        where: conversationWhere,
        orderBy: { updatedAt: "desc" },
        take: limit,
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

      // v0.3 — 白名单模式：只查用户面向的 action（彻底修复治理型 AuditLog 污染【最近】面板）
      // 原黑名单 `notIn: ["conversation.create", "conversation.message"]` 会漏放
      // conversation.projection.* / conversation.render.* / conversation.update 等治理型 action
      // 白名单确保未来新增的治理型 action 自动被排除，根除"反复出现"问题
      if (type === "all") {
        auditWhere.action = { in: RECENT_VISIBLE_ACTIONS }
      } else if (TYPE_ACTION_MAP[type]) {
        auditWhere.action = { in: TYPE_ACTION_MAP[type] }
      }

      // v0.2 — searchTerm 对 AuditLog.detail 做 contains 模糊匹配
      // 注：仅当用户显式指定 searchTerm 且 type 不为 conversation 时生效
      if (searchTerm) {
        auditWhere.detail = { contains: searchTerm }
      }

      const logs = await prisma.auditLog.findMany({
        where: auditWhere,
        orderBy: { createdAt: "desc" },
        take: limit,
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

    // 截断到 limit（v0.2 — 替换原硬编码 LIMIT）
    return { records: records.slice(0, limit) }
  } catch (error) {
    logger.error(
      `recent-service: 查询失败 — ${error instanceof Error ? error.message : String(error)}`,
    )
    void writeAgentLog({
      workspaceId,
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
