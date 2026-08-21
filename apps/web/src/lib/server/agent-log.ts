/**
 * 执行日志写入工具（AGENTS.md 第四章 4.4 闭环反馈 / 第五章「无日志的执行属违规」）
 *
 * —— 所有真实执行（Hermes 对话、快捷任务、智能体任务）须在结束后留下运行日志，
 *    供 Harness Level 2 评估引擎读取（src/lib/server/harness-eval.ts）。
 *
 * ⚠️ 仅在服务端调用；写日志失败不得阻断主流程，故全程 try/catch 静默吞错。
 */
import { prisma } from "../prisma"
import { logger } from "../logger"

/** 执行来源：agent（绑定智能体）| hermes-chat（控制面对话）| quick-task（快捷任务）| hermes-suggestions（今日建议）| workflow（DAG 工作流节点）| conversation（对话创建写库） */
export type AgentLogSource = "agent" | "hermes-chat" | "quick-task" | "hermes-suggestions" | "workflow" | "conversation" | "morning-brief" | "evening-brief" | "weekly-brief" | "connector" | "knowledge-gap" | "human-correction"

export interface WriteAgentLogInput {
  /**
   * 归属 workspaceId（必填）。
   *
   * P2-5 同源修复：AgentLog.workspaceId 此前依赖 DB 层 @default("default")，
   * 导致所有运行日志静默落入 default 租户 —— 在无 default workspace 的环境
   * （如测试库）直接违反 AgentLog_workspaceId_fkey 外键；在生产则造成
   * 跨租户归属污染（Harness 评估引擎按 workspace 读取日志永远读不到）。
   */
  workspaceId: string
  /** 绑定的智能体 ID；控制面 / 快捷任务无绑定时为空 */
  agentId?: string | null
  source: AgentLogSource
  taskName: string
  /** success | error | timeout ...（评估引擎兼容中英文失败写法） */
  status: string
  /** 耗时文本，如 "1.2s" */
  duration: string
  detail?: string
  /** 风险等级（AGENTS.md §4.4 闭环反馈 / §4.7 自动化授权）：low | medium | high */
  riskLevel?: string
  /** 关联的工作流运行 ID */
  workflowRunId?: string | null
  /**
   * 顶层 traceId（B5 修复，审查报告 §六 P2-B5）。
   * §3.5 四层日志链 AuditLog → ActionReceipt → ExecutionSummary → AgentLog
   * 通过 workflowRunId + traceId 双顶层字段关联。
   */
  traceId?: string | null
}

/**
 * 写入一条运行日志。失败仅打印告警，不抛出。
 */
export async function writeAgentLog(input: WriteAgentLogInput): Promise<void> {
  // P2-5 同源防御：workspaceId 缺失时拒绝写入（与 createAuditEntry 守卫一致），
  // 避免 DB 层默认值把日志静默归到 default 租户。
  if (!input.workspaceId) {
    logger.error("[writeAgentLog] 拒绝写入：workspaceId 缺失", {
      source: input.source, taskName: input.taskName, status: input.status,
    })
    return
  }
  try {
    await prisma.agentLog.create({
      data: {
        id: crypto.randomUUID(),
        workspaceId: input.workspaceId,
        agentId: input.agentId ?? null,
        source: input.source,
        taskName: input.taskName,
        status: input.status,
        duration: input.duration,
        detail: input.detail ?? null,
        riskLevel: input.riskLevel ?? null,
        workflowRunId: input.workflowRunId ?? null,
        // B5 修复：traceId 顶层字段写入，缺失时为 null
        traceId: input.traceId ?? null,
      },
    })
  } catch (error) {
    // P0 上下文安全边界：不再 console.warn 原始 error 对象（可能含 SQL/连接串）
    // 仅通过 logger.warn 记录错误消息，不暴露敏感堆栈信息
    logger.warn("[writeAgentLog] 运行日志写入失败（已忽略）", {
      errorMessage: error instanceof Error ? error.message : "未知错误",
      errorName: error instanceof Error ? error.name : "Unknown",
    })
  }
}
