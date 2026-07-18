/**
 * ExecutionSummary 持久化服务
 *
 * 三域归属：Hermes Control Kernel（治理层）
 *
 * P2 治理闭环：将 ExecutionSummary 从 WorkflowRun.outputContext 代偿升级为
 * 独立 DB 实体写入。写入点在 WorkflowRun 终态（completed/failed/cancelled）时调用。
 */
import { prisma } from "@/lib/prisma"
import { ExecutionSummarySchema } from "@hermesclaw/event-contracts"

export interface StoreExecutionSummaryInput {
  summaryId: string
  taskId: string
  workflowRunId: string
  workspaceId: string
  finalStatus: "completed" | "failed" | "cancelled" | "partial"
  startedAt: Date
  completedAt: Date
  eventCount: number
  receiptHashes?: string[]
  error?: string
  version?: string
  /**
   * CHAT-P1.2b-v3: 执行模式标记。
   *  - "mock"：通过 localExecutor 调用内置 connector
   *  - "real"：通过 HTTP gateway 调用真实 OpenClaw REST API
   *  - undefined：非 web-search 路径或未追踪执行模式
   *
   * 写入 error 字段前缀（mock 模式时 [mock-mode] 前缀），不修改 Prisma schema。
   */
  executionMode?: "mock" | "real"
}

/**
 * M11 任务3.2：真实计算 ExecutionSummary 的 eventCount / receiptHashes
 *
 * 数据源：
 *  - eventCount：StepRun.runId = workflowRunId 的步骤数（每步对应一个 ExecutionEvent）
 *  - receiptHashes：ActionReceipt.workflowRunId 的 receiptHash 列（去重 + 过滤 null）
 *
 * 设计决策（写在注释里供后续 review）：
 *  - 真实"事件"在不同域有不同含义，但 M6/M9 阶段统一用 StepRun 行数作为近似
 *    （每个 StepRun 关联一个 ExecutionEvent broadcast，详见 runtime-engine.ts）
 *  - 不去查 ExecutionEvent 真实表（不存在 EventTable），StepRun 是当前唯一可信的事件载体
 *  - receiptHashes 用 receiptHash 列（M11.1 已确保 ActionReceipt 含此列），
 *    不是 receiptId，便于跨任务聚合验证
 *
 * 失败策略：单边查不到时返回 0 / []（不抛错），summary 写入照常进行。
 */
export async function computeExecutionSummaryAggregates(
  workspaceId: string,
  workflowRunId: string,
): Promise<{ eventCount: number; receiptHashes: string[] }> {
  try {
    const [stepCount, receipts] = await Promise.all([
      prisma.stepRun.count({ where: { runId: workflowRunId } }),
      prisma.actionReceipt.findMany({
        where: { workspaceId, workflowRunId },
        select: { receiptHash: true },
      }),
    ])
    const receiptHashes = Array.from(
      new Set(
        receipts
          .map((r) => r.receiptHash)
          .filter((h): h is string => typeof h === "string" && h.length > 0),
      ),
    )
    return { eventCount: stepCount, receiptHashes }
  } catch (err) {
    // 真实计算失败时降级返回空值，但不影响 summary 写入主流程
    console.warn(
      "[computeExecutionSummaryAggregates] 真实计算失败，返回空值：",
      { workspaceId, workflowRunId, err: err instanceof Error ? err.message : err },
    )
    return { eventCount: 0, receiptHashes: [] }
  }
}

export async function storeExecutionSummary(input: StoreExecutionSummaryInput): Promise<void> {
  // CHAT-P1.2b-v3: mock 模式下，error 字段加 [mock-mode] 前缀便于审计区分
  // real 模式或未设置时保持原样
  const errorWithMode = input.executionMode === "mock" && input.error
    ? `[mock-mode] ${input.error}`
    : input.error

  const summary = ExecutionSummarySchema.parse({
    summaryId: input.summaryId,
    taskId: input.taskId,
    workflowRunId: input.workflowRunId,
    finalStatus: input.finalStatus,
    startedAt: input.startedAt.toISOString(),
    completedAt: input.completedAt.toISOString(),
    eventCount: input.eventCount,
    receiptHashes: input.receiptHashes ?? [],
    error: errorWithMode,
    version: input.version ?? "1.0.0",
  })

  try {
    await prisma.executionSummary.create({
      data: {
        summaryId: summary.summaryId,
        taskId: summary.taskId,
        workflowRunId: summary.workflowRunId,
        workspaceId: input.workspaceId,
        finalStatus: summary.finalStatus,
        startedAt: new Date(summary.startedAt),
        completedAt: new Date(summary.completedAt),
        eventCount: summary.eventCount,
        receiptHashes: JSON.stringify(summary.receiptHashes),
        error: summary.error ?? null,
        version: summary.version,
      },
    })
  } catch (error) {
    // 不阻断主流程，但治理数据丢失须醒目上报
    console.error(
      "[storeExecutionSummary] ExecutionSummary 写入失败，治理留痕已丢失：",
      { taskId: input.taskId, workflowRunId: input.workflowRunId, error },
    )
  }
}

export async function getExecutionSummaryByWorkflowRun(workflowRunId: string) {
  return prisma.executionSummary.findFirst({
    where: { workflowRunId },
    orderBy: { createdAt: "desc" },
  })
}

export async function getExecutionSummaryByTask(taskId: string) {
  return prisma.executionSummary.findFirst({
    where: { taskId },
    orderBy: { createdAt: "desc" },
  })
}

/**
 * 按 summaryId 精确查询 ExecutionSummary（PR-1B 修正 2：验证 summaryId 真实性）。
 *
 * 投影服务返回的 summaryId 必须能通过此函数反向查询到真实记录。
 * 若查不到，说明 summaryId 不指向真实持久化的 ExecutionSummary，
 * 前端应显示 pending/unavailable，不能用 workflowRunId 冒充 summaryId。
 */
export async function getExecutionSummaryBySummaryId(summaryId: string) {
  return prisma.executionSummary.findUnique({
    where: { summaryId },
  })
}

/**
 * [Hermes 层] WorkflowRun 完成后，将 ExecutionSummary 自动存入 Memory（short 类型）
 * 并写入 AuditLog，使结果可在【记忆体】查看。
 * 审计点：memory.created + workflow.run.completed
 * 回滚路径：写入失败只记录 warn，不影响主流程
 */
export async function saveExecutionSummaryToMemory(opts: {
  workspaceId: string;
  workflowRunId: string;
  taskId?: string | null;
  agentId?: string | null;
  summaryText: string;
  outputData?: Record<string, unknown>;
}): Promise<void> {
  try {
    // 1. 写入 Memory（type: short，关联 workflowRunId）
    const memoryId = `mem-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    await prisma.memory.create({
      data: {
        id: memoryId,
        workspaceId: opts.workspaceId,
        type: "short",
        content: opts.summaryText,
        summary: opts.summaryText.slice(0, 200),
        source: "execution_summary",
        relatedProject: opts.taskId ?? undefined,
        relatedAgent: opts.agentId ?? undefined,
        tags: JSON.stringify({
          workflowRunId: opts.workflowRunId,
          taskId: opts.taskId,
          outputData: opts.outputData ?? {},
        }),
        frozen: false,
        confidence: 0.95,
        version: 1,
        status: "active",
        taskId: opts.taskId ?? undefined,
        workflowRunId: opts.workflowRunId,
        projectId: opts.taskId ?? undefined,
      },
    });
  } catch (e) {
    console.warn("[saveExecutionSummaryToMemory] memory write failed:", e);
  }
}
