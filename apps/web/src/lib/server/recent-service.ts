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

/** 提取展示标题
 * —— 治理/过程态/诊断型 detail（如 "blocks=answer" / "attempted read projection for conversation=..."）
 *    不可作为用户可见标题：识别为诊断型 payload 时回退到 action 标签。
 * —— 长度限制：单行 ≤ 80 字符（与侧栏/列表展示一致，避免长 detail 占满屏幕）。
 */
function extractTitle(detail: string | null, action: string): string {
  if (detail) {
    // 诊断型 payload 检测：
    // 1) 包含 "="（key=value 模式，常用于 projection detail / intent payload）
    // 2) 以 "attempted" 开头（跨工作区拒绝审计固定前缀）
    // 3) 包含 ",projection" / "blocks=answer" / "redacted_notice" 等已知诊断关键词
    const isDiagPayload =
      /=/.test(detail) ||
      detail.startsWith("attempted ") ||
      /(blocks=|redacted_notice|evaluation_summary|projection)/i.test(detail)
    if (!isDiagPayload) {
      const trimmed =
        detail.length > 80 ? detail.slice(0, 80) + "…" : detail
      return trimmed
    }
  }
  return formatActionLabel(action)
}

// ============================================================
// type 筛选 → action 映射（仅用于 AuditLog 查询）
// ============================================================

/**
 * 单一真源：用户可见的 AuditLog action 白名单
 * —— 治理/过程态/诊断型 action（如 conversation.projection.read、
 *    conversation.projection.cross_workspace_denied、task.intent.classified、
 *    model.route、chat.*、workflow.run.* 等）一律不在此集合内，绝不出现在"最近"面板
 * —— 最近面板 = 用户可感知的真实事件（CLAUDE.md §8.1 / 三域原则）
 *
 * 添加新 action 时请同时评估：
 *   1) 是否为用户可感知事件（治理/过程态/诊断/内部记账应排除）
 *   2) 对应 TYPE_ACTION_MAP 是否需要补充分组
 */
const USER_FACING_AUDIT_ACTIONS = new Set<string>([
  "task.create",
  "task.dispatch",
  "task.cancel",
  "project.create",
  "project.update",
  "project.archive",
  "file.upload",
  "file.delete",
  "proposal.create",
  "proposal.approve",
  "proposal.reject",
  "workflow.generate",
  "workflow.run",
  "connector.create",
  "connector.authorize",
  "connector.execute",
  "approval.requested",
  "approval.resolved",
  "approval.rejected",
])

const TYPE_ACTION_MAP: Record<string, string[]> = {
  // 注：conversation 类型不走 AuditLog 路径（直接查 Conversation 表，保证对话完整性）
  // 保留键是为了类型对齐与未来扩展需要
  conversation: [],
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
    // —— 关键修复：使用 USER_FACING_AUDIT_ACTIONS 白名单，仅查询用户可感知的真实事件
    //    治理/过程态/诊断型 action（如 conversation.projection.*、task.intent.classified、
    //    model.route、chat.*、workflow.run.* 等）一律排除，绝不外露到"最近"面板
    //    历史问题：原实现仅 notIn(["conversation.create","conversation.message"])，
    //    导致 AuditLog 中的诊断型/跨工作区拒绝记录被前缀匹配为 "conversation"/"task"，
    //    进而显示成 "blocks=answer" / "attempted read projection for ..." 等无意义标题，
    //    且点击后跳转 404（targetId 实际不存在于 Conversation 表）。
    if (type === "all" || type !== "conversation") {
      const auditWhere: Record<string, unknown> = {
        workspaceId,
        status: "success",
      }

      // 严格白名单：未知 type（如 "garbage"）不允许查询 AuditLog，避免全量审计事件外露
      let auditQueryAllowed = false
      if (type === "all") {
        // 白名单：仅查询用户可见 action
        auditWhere.action = { in: Array.from(USER_FACING_AUDIT_ACTIONS) }
        auditQueryAllowed = true
      } else if (TYPE_ACTION_MAP[type] && TYPE_ACTION_MAP[type].length > 0) {
        auditWhere.action = { in: TYPE_ACTION_MAP[type] }
        auditQueryAllowed = true
      } else {
        // type 是 conversation / 未知 / 空数组 → 跳过 AuditLog 分支
        // 对话走 Conversation 表（前面已处理），未知 type 应返回空，绝不返回全量 AuditLog
      }

      if (!auditQueryAllowed) {
        // 不查询，直接跳过 AuditLog 分支
      } else {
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
        // 防御层：即便上游 SQL 因迁移/边界情况漏过滤，未在白名单的 action 也跳过
        // 避免 "blocks=answer" / "attempted read projection for ..." 等诊断型记录污染用户面板
        if (uiType === "system") continue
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
      }  // closes else (auditQueryAllowed)
    }  // closes if (type === "all" || type !== "conversation")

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

/** action 前缀 → UI type 推断
 * —— 严格白名单匹配：仅 USER_FACING_AUDIT_ACTIONS 内的 action 才返回有意义类型
 * —— 未在白名单内的 action（治理/过程态/诊断型）返回 "system"，调用方应据此过滤
 * —— 历史问题：原实现用 action.split(".")[0] 前缀匹配，把
 *    "conversation.projection.read" / "task.intent.classified" / "chat.*" /
 *    "workflow.run.*" 等内部事件错误归类为"对话/任务/工作流"，污染"最近"面板
 */
function inferUiTypeFromAction(action: string): RecentRecordItem["type"] | "system" {
  // 严格白名单：未注册的 action 一律归为 system（防御层，即便上游 SQL 漏过滤也不会污染）
  if (!USER_FACING_AUDIT_ACTIONS.has(action)) {
    return "system"
  }
  const prefix = action.split(".")[0]
  const map: Record<string, RecentRecordItem["type"]> = {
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
