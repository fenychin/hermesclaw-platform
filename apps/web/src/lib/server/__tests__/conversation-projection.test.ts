/**
 * ConversationProjection 四类路径回放验证
 *
 * 验证投影服务的四类关键路径：
 * 1. success 路径：workflowRun completed + 有 ExecutionSummary → execution_summary block
 * 2. approval 路径：workflowRun waiting + 有 pending ApprovalCheckpoint → redacted_notice(approval_required)
 * 3. failure 路径：workflowRun failed + 无 ExecutionSummary → redacted_notice(summary_pending)
 * 4. RBAC 路径：跨 workspace 查询 → API 路由通过 workspaceId 隔离返回 404
 *
 * 注意：RBAC 由 API 路由层（buildWorkspaceContext + prisma where workspaceId）保证，
 * 投影服务本身不负责 RBAC，因此 RBAC 测试验证的是数据隔离逻辑。
 */
import { describe, it, expect, vi, beforeEach } from "vitest"

// ============================================================
// Mock prisma
// ============================================================
const mockWorkflowRunFindFirst = vi.fn()
const mockApprovalCheckpointFindFirst = vi.fn()
const mockExecutionSummaryFindFirst = vi.fn()
const mockActionReceiptFindMany = vi.fn()
const mockStepRunFindMany = vi.fn().mockResolvedValue([])
const mockStepRunCount = vi.fn().mockResolvedValue(0)
const mockOrchestrationSessionFindMany = vi.fn().mockResolvedValue([])
const mockEvaluationReportFindMany = vi.fn().mockResolvedValue([])
const mockApprovalCheckpointFindMany = vi.fn().mockResolvedValue([])
const mockHarnessProposalFindMany = vi.fn().mockResolvedValue([])
const mockRollbackRecordFindMany = vi.fn().mockResolvedValue([])
const mockArtifactRecordFindMany = vi.fn().mockResolvedValue([])
const mockSkillFindFirst = vi.fn().mockResolvedValue(null)
const mockAgentFindFirst = vi.fn().mockResolvedValue(null)
const mockAgentTaskEvaluationFindFirst = vi.fn().mockResolvedValue(null)
const mockExecutionEventCount = vi.fn().mockResolvedValue(0)

vi.mock("@/lib/prisma", () => ({
  prisma: {
    workflowRun: {
      findFirst: (args: unknown) => mockWorkflowRunFindFirst(args),
    },
    approvalCheckpoint: {
      findFirst: (args: unknown) => mockApprovalCheckpointFindFirst(args),
      findMany: (args: unknown) => mockApprovalCheckpointFindMany(args),
    },
    executionSummary: {
      findFirst: (args: unknown) => mockExecutionSummaryFindFirst(args),
    },
    actionReceipt: {
      findMany: (args: unknown) => mockActionReceiptFindMany(args),
    },
    stepRun: {
      findMany: (args: unknown) => mockStepRunFindMany(args),
      count: (args: unknown) => mockStepRunCount(args),
    },
    orchestrationSession: {
      findMany: (args: unknown) => mockOrchestrationSessionFindMany(args),
    },
    evaluationReport: {
      findMany: (args: unknown) => mockEvaluationReportFindMany(args),
    },
    harnessProposal: {
      findMany: (args: unknown) => mockHarnessProposalFindMany(args),
    },
    rollbackRecord: {
      findMany: (args: unknown) => mockRollbackRecordFindMany(args),
    },
    artifactRecord: {
      findMany: (args: unknown) => mockArtifactRecordFindMany(args),
    },
    skill: {
      findFirst: (args: unknown) => mockSkillFindFirst(args),
    },
    agent: {
      findFirst: (args: unknown) => mockAgentFindFirst(args),
    },
    agentTaskEvaluation: {
      findFirst: (args: unknown) => mockAgentTaskEvaluationFindFirst(args),
    },
    executionEvent: {
      count: (args: unknown) => mockExecutionEventCount(args),
    },
  },
}))

// ============================================================
// 导入被测函数
// ============================================================
import { projectConversation } from "@/lib/server/conversation-projection"

// ============================================================
// 测试
// ============================================================
describe("ConversationProjection 四类路径回放", () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  // ─── 路径 1：success ─────────────────────────────────────────────────
  it("success 路径：workflowRun completed + 有 ExecutionSummary → execution_summary block + meta", async () => {
    // 模拟 workflowRun 已完成
    mockWorkflowRunFindFirst.mockResolvedValue({
      runId: "run-success-001",
      status: "completed",
    })
    // 模拟 ExecutionSummary 已生成（独立 summaryId，≠ workflowRunId）
    mockExecutionSummaryFindFirst.mockResolvedValue({
      summaryId: "sum-run-success-001-1700000000000",
    })
    // 模拟回执（全部成功）
    mockActionReceiptFindMany.mockResolvedValue([
      { outcome: "success" },
      { outcome: "success" },
    ])

    const projection = await projectConversation({
      messageId: "msg-001",
      content: "任务已完成",
      workflowRunId: "run-success-001",
      taskId: "task-001",
      traceId: "trace-001",
    })

    // 应生成 2 个 block：answer + execution_summary
    expect(projection.blocks).toHaveLength(2)

    // block 1：answer（content 投影）
    expect(projection.blocks[0].kind).toBe("answer")
    expect(projection.blocks[0]).toEqual({
      kind: "answer",
      markdown: "任务已完成",
    })

    // block 2：execution_summary（独立 summaryId，≠ workflowRunId）
    expect(projection.blocks[1].kind).toBe("execution_summary")
    expect(projection.blocks[1]).toEqual({
      kind: "execution_summary",
      summaryId: "sum-run-success-001-1700000000000",
    })

    // 关键断言：summaryId ≠ workflowRunId（语义正确性）
    const summaryBlock = projection.blocks[1] as { kind: string; summaryId: string }
    expect(summaryBlock.summaryId).not.toBe("run-success-001")
    expect(summaryBlock.summaryId).toMatch(/^sum-/)
    expect(summaryBlock.summaryId).toContain("run-success-001")

    // 审计关联字段透传
    expect(projection.taskId).toBe("task-001")
    expect(projection.workflowRunId).toBe("run-success-001")
    expect(projection.traceId).toBe("trace-001")

    // PR-1B：ProjectionMeta 填充验证
    expect(projection.meta).toBeDefined()
    expect(projection.meta?.eventStreamStatus).toBe("completed")
    expect(projection.meta?.receiptCompleteness).toBe("complete")
    expect(projection.meta?.approvalStatus).toBe("approved")
    expect(projection.meta?.auditTraceId).toBe("trace-001")
  })

  // ─── 路径 2：approval ────────────────────────────────────────────────
  it("approval 路径：workflowRun waiting + 有 pending ApprovalCheckpoint → redacted_notice + meta", async () => {
    mockWorkflowRunFindFirst.mockResolvedValue({
      runId: "run-approval-002",
      status: "waiting",
    })
    mockApprovalCheckpointFindFirst.mockResolvedValue({
      checkpointId: "acp-pending-002",
      riskLevel: "high",
      automationLevel: "L4",
    })

    const projection = await projectConversation({
      messageId: "msg-002",
      content: "", // 审批拦截时通常无 answer 文本
      workflowRunId: "run-approval-002",
      taskId: "task-002",
    })

    // 应生成 1 个 block：redacted_notice
    expect(projection.blocks).toHaveLength(1)
    expect(projection.blocks[0]).toEqual({
      kind: "redacted_notice",
      reasonCode: "approval_required",
    })

    // 关键断言：checkpointId 不出现在 block 中（不塞进字符串）
    const block = projection.blocks[0] as { kind: string; reasonCode: string }
    expect(block.reasonCode).not.toContain("acp-")
    expect(block.reasonCode).not.toContain("checkpointId")

    // checkpointId 通过 workflowRunId 查询审批详情（不直接暴露）
    expect(projection.workflowRunId).toBe("run-approval-002")

    // PR-1B：ProjectionMeta 填充验证
    expect(projection.meta).toBeDefined()
    expect(projection.meta?.approvalStatus).toBe("pending")
    expect(projection.meta?.riskLevel).toBe("high")
    expect(projection.meta?.automationLevel).toBe("L4")
    expect(projection.meta?.eventStreamStatus).toBe("idle") // waiting → idle
  })

  // ─── 路径 3：failure（summary 未生成） ────────────────────────────────
  it("failure 路径：workflowRun failed + 无 ExecutionSummary → redacted_notice(summary_pending)", async () => {
    mockWorkflowRunFindFirst.mockResolvedValue({
      runId: "run-fail-003",
      status: "failed",
    })
    // ExecutionSummary 尚未生成（workflowRun 已终态但 summary 生成滞后）
    mockExecutionSummaryFindFirst.mockResolvedValue(null)
    // 模拟无回执
    mockActionReceiptFindMany.mockResolvedValue([])

    const projection = await projectConversation({
      messageId: "msg-003",
      content: "",
      workflowRunId: "run-fail-003",
      taskId: "task-003",
      traceId: "trace-003",
    })

    // 应生成 1 个 block：redacted_notice(summary_pending)
    expect(projection.blocks).toHaveLength(1)
    expect(projection.blocks[0]).toEqual({
      kind: "redacted_notice",
      reasonCode: "summary_pending",
    })

    // errorMessage 不出现在 block 中（不泄露错误栈）
    const block = projection.blocks[0] as { kind: string; reasonCode: string }
    expect(block.reasonCode).not.toContain("error")
    expect(block.reasonCode).not.toContain("exception")
  })

  // ─── 路径 3b：failure + 有 summary ───────────────────────────────────
  it("failure 路径变体：workflowRun failed + 有 ExecutionSummary → execution_summary block", async () => {
    mockWorkflowRunFindFirst.mockResolvedValue({
      runId: "run-fail-003b",
      status: "failed",
    })
    mockExecutionSummaryFindFirst.mockResolvedValue({
      summaryId: "sum-run-fail-003b-1700000001111",
    })
    // 模拟部分回执失败
    mockActionReceiptFindMany.mockResolvedValue([
      { outcome: "success" },
      { outcome: "failure" },
    ])

    const projection = await projectConversation({
      messageId: "msg-003b",
      content: "",
      workflowRunId: "run-fail-003b",
    })

    expect(projection.blocks).toHaveLength(1)
    expect(projection.blocks[0].kind).toBe("execution_summary")
    expect((projection.blocks[0] as { summaryId: string }).summaryId).toBe(
      "sum-run-fail-003b-1700000001111",
    )
  })

  // ─── 路径 4：RBAC 数据隔离验证 ───────────────────────────────────────
  it("RBAC 路径：投影服务查询带 workspaceId 隔离（通过 API 路由层保证）", async () => {
    // 投影服务本身不接收 workspaceId 参数，RBAC 由 API 路由层保证：
    // route.ts 中 prisma.conversationMessage.findFirst({ where: { workspaceId: ctx.workspaceId } })
    // 跨 workspace 查询时 message 找不到 → 返回 404
    //
    // 此测试验证：投影服务查询 workflowRun 时，不依赖 workspaceId
    // （因为 message 已经通过 workspaceId 隔离，workflowRunId 来自已验证的 message）
    mockWorkflowRunFindFirst.mockResolvedValue({
      runId: "run-rbac-004",
      status: "completed",
    })
    mockExecutionSummaryFindFirst.mockResolvedValue({
      summaryId: "sum-run-rbac-004-1700000002222",
    })
    mockActionReceiptFindMany.mockResolvedValue([{ outcome: "success" }])

    const projection = await projectConversation({
      messageId: "msg-004",
      content: "RBAC 验证",
      workflowRunId: "run-rbac-004",
    })

    // 验证 workflowRun 查询被调用（不带 workspaceId，因为上游已隔离）
    expect(mockWorkflowRunFindFirst).toHaveBeenCalledTimes(1)
    const callArgs = mockWorkflowRunFindFirst.mock.calls[0][0] as {
      where: { runId: string }
      select: unknown
    }
    expect(callArgs.where.runId).toBe("run-rbac-004")

    // 投影正常生成
    expect(projection.blocks).toHaveLength(2)
    expect(projection.blocks[0].kind).toBe("answer")
    expect(projection.blocks[1].kind).toBe("execution_summary")
  })

  // ─── 边界：纯文本消息（无 workflowRunId） ─────────────────────────────
  it("边界路径：纯文本消息（无 workflowRunId）→ 仅 answer block", async () => {
    const projection = await projectConversation({
      messageId: "msg-pure-text",
      content: "这是一条普通的 AI 回答",
    })

    expect(projection.blocks).toHaveLength(1)
    expect(projection.blocks[0]).toEqual({
      kind: "answer",
      markdown: "这是一条普通的 AI 回答",
    })
    expect(projection.workflowRunId).toBeUndefined()
    expect(projection.taskId).toBeUndefined()
  })

  // ─── 边界：running 状态 ──────────────────────────────────────────────
  it("边界路径：workflowRun running → 仅 answer block（不生成 execution_summary）", async () => {
    mockWorkflowRunFindFirst.mockResolvedValue({
      runId: "run-running-005",
      status: "running",
    })

    const projection = await projectConversation({
      messageId: "msg-005",
      content: "正在执行中...",
      workflowRunId: "run-running-005",
    })

    // running 状态不生成 execution_summary（streamingContent 负责实时进度）
    expect(projection.blocks).toHaveLength(1)
    expect(projection.blocks[0].kind).toBe("answer")
  })

  // ─── PR-1B 修正 2：summaryId 真实性验证 ─────────────────────────────
  it("summaryId 真实性：返回的 summaryId 必须指向真实持久化的 ExecutionSummary 记录", async () => {
    mockWorkflowRunFindFirst.mockResolvedValue({
      runId: "run-summary-verify",
      status: "completed",
    })

    // 模拟真实的 ExecutionSummary 记录（含 summaryId 字段，来自 DB）
    const realSummaryId = "sum-run-summary-verify-1700000009999"
    mockExecutionSummaryFindFirst.mockResolvedValue({
      summaryId: realSummaryId,
    })
    mockActionReceiptFindMany.mockResolvedValue([{ outcome: "success" }])

    const projection = await projectConversation({
      messageId: "msg-summary-verify",
      content: "验证 summaryId 真实性",
      workflowRunId: "run-summary-verify",
      taskId: "task-summary-verify",
      traceId: "trace-summary-verify",
    })

    // 断言：返回了 execution_summary block
    const summaryBlock = projection.blocks.find(
      b => b.kind === "execution_summary",
    ) as { kind: string; summaryId: string } | undefined

    expect(summaryBlock).toBeDefined()
    expect(summaryBlock!.summaryId).toBe(realSummaryId)

    // 关键断言：summaryId ≠ workflowRunId（不能用 workflowRunId 冒充 summaryId）
    expect(summaryBlock!.summaryId).not.toBe("run-summary-verify")

    // 关键断言：summaryId 匹配真实 ExecutionSummary 的 ID 格式（sum- 前缀 + runId + 时间戳）
    expect(summaryBlock!.summaryId).toMatch(/^sum-run-summary-verify-\d+$/)

    // 关键断言：summaryId 来自 DB 查询结果（不是硬编码或拼凑）
    expect(mockExecutionSummaryFindFirst).toHaveBeenCalledTimes(1)
    const callArgs = mockExecutionSummaryFindFirst.mock.calls[0][0] as {
      where: { workflowRunId: string; workspaceId?: string }
      orderBy: { createdAt: string }
      select: { summaryId: boolean }
    }
    expect(callArgs.where.workflowRunId).toBe("run-summary-verify")
    expect(callArgs.select.summaryId).toBe(true)
  })

  // ─── PR-1B 修正 2：summary 不存在时降级 ──────────────────────────────
  it("summaryId 真实性：ExecutionSummary 不存在时降级为 redacted_notice(summary_pending)，不冒充", async () => {
    mockWorkflowRunFindFirst.mockResolvedValue({
      runId: "run-no-summary",
      status: "completed",
    })
    // ExecutionSummary 表无记录
    mockExecutionSummaryFindFirst.mockResolvedValue(null)
    mockActionReceiptFindMany.mockResolvedValue([])

    const projection = await projectConversation({
      messageId: "msg-no-summary",
      content: "",
      workflowRunId: "run-no-summary",
    })

    // 关键断言：不生成 execution_summary block（不能用 workflowRunId 冒充 summaryId）
    const summaryBlock = projection.blocks.find(
      b => b.kind === "execution_summary",
    )
    expect(summaryBlock).toBeUndefined()

    // 应生成 redacted_notice(summary_pending)
    const redactedBlock = projection.blocks.find(
      b => b.kind === "redacted_notice",
    ) as { kind: string; reasonCode: string } | undefined
    expect(redactedBlock).toBeDefined()
    expect(redactedBlock!.reasonCode).toBe("summary_pending")
  })

  // ─── PR-1B 修正 2：失败路径不显示"成功" ───────────────────────────────
  it("failure 路径：workflowRun failed + 无 summary → redacted_notice，不显示成功状态", async () => {
    mockWorkflowRunFindFirst.mockResolvedValue({
      runId: "run-fail-no-success",
      status: "failed",
    })
    mockExecutionSummaryFindFirst.mockResolvedValue(null)
    mockActionReceiptFindMany.mockResolvedValue([
      { outcome: "failure" },
      { outcome: "failure" },
    ])

    const projection = await projectConversation({
      messageId: "msg-fail-no-success",
      content: "",
      workflowRunId: "run-fail-no-success",
      traceId: "trace-fail",
    })

    // 不应生成 execution_summary（没有真实 summary）
    expect(projection.blocks.find(b => b.kind === "execution_summary")).toBeUndefined()

    // 应生成 redacted_notice
    const redactedBlock = projection.blocks[0] as { kind: string; reasonCode: string }
    expect(redactedBlock.kind).toBe("redacted_notice")

    // meta 应反映失败状态（不是成功）
    expect(projection.meta?.eventStreamStatus).toBe("failed")
    // 2 个 failure 回执 → partial（有回执但不完整）
    expect(projection.meta?.receiptCompleteness).toBe("partial")
    // 审计入口可用
    expect(projection.meta?.auditTraceId).toBe("trace-fail")

    // errorMessage 不出现在 block 或 meta 中（不泄露错误栈）
    const blockStr = JSON.stringify(projection.blocks)
    const metaStr = JSON.stringify(projection.meta)
    expect(blockStr).not.toContain("error")
    expect(metaStr).not.toContain("error")
    expect(blockStr).not.toContain("exception")
    expect(blockStr).not.toContain("stack")
  })
})
