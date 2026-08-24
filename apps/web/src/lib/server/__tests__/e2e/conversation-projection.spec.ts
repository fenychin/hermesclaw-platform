// @vitest-environment node
/**
 * E2E Gate：ConversationProjection 四条链路真实闭环验证
 *
 * PR-1B 修正 3：以实际 DB、真实投影服务验证以下四条链路：
 * TaskEnvelope → WorkflowRun → ExecutionEvent → ActionReceipt → ExecutionSummary
 *   → ConversationProjection → UI block 结构
 *
 * 不 mock ConversationProjectionRenderer 或投影 API。
 * 只 mock next-auth 和 llm-provider（环境依赖，非被测对象）。
 *
 * 四条链路：
 * 1. 普通回答：纯文本消息 → answer block + MetaBar
 * 2. 工作流成功：WorkflowRun completed + ExecutionSummary → execution_summary block
 * 3. 高风险待审批：WorkflowRun waiting + ApprovalCheckpoint(pending) → redacted_notice(approval_required)
 * 4. 工作流失败：WorkflowRun failed + 无 ExecutionSummary → redacted_notice(summary_pending)
 *
 * 每条用例保留：
 * - taskId / workflowRunId / traceId
 * - 脱敏后的 Projection API response
 * - 对应 AuditLog 记录
 */
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest"
import { ApprovalTriggerReason } from "@orrix/agent-os/event-contracts"
import { prisma } from "@/lib/prisma"
import { projectConversation } from "@/lib/server/conversation-projection"
import { setupWorkspace, cleanWorkspace } from "./e2e-helper"

// ---- Mock next-auth 避免模块解析失败 ----
vi.mock("next-auth", () => ({
  default: vi.fn(() => ({
    auth: vi.fn().mockResolvedValue({ user: { id: "test-user", workspaceId: "ws-test" } }),
    handlers: {},
    signIn: vi.fn(),
    signOut: vi.fn(),
  })),
}))
vi.mock("next-auth/providers/credentials", () => ({ default: vi.fn() }))

// ---- Mock llm-provider（环境依赖，非被测对象） ----
vi.mock("@/lib/server/llm-provider", () => ({
  DEFAULT_ANTHROPIC_MODEL: "claude-sonnet-4-6",
  DEFAULT_DEEPSEEK_MODEL: "deepseek-chat",
  isProviderAvailable: vi.fn(() => true),
  callAnthropicStructured: vi.fn(),
  callDeepSeekJson: vi.fn(),
}))

// ---- Mock Session Actor ----
vi.mock("@/lib/server/audit", async (importOriginal) => {
  const actual = await importOriginal<Record<string, any>>()
  return {
    ...actual,
    actorFromSession: () => Promise.resolve("e2e-projection@hermesclaw.ai"),
  }
})

// ============================================================
// E2E 测试
// ============================================================
describe("E2E Gate: ConversationProjection 四条链路真实闭环", () => {
  const workspaceId = "ws-e2e-projection"
  const conversationId = "conv-e2e-projection"

  beforeAll(async () => {
    await cleanWorkspace(workspaceId)
    await setupWorkspace(workspaceId, { automationLevel: "L2" })

    // 清理上一次测试残留的 ActionReceipt / ExecutionSummary（cleanWorkspace 不覆盖这些表）
    await prisma.actionReceipt.deleteMany({
      where: { workspaceId },
    })
    await prisma.executionSummary.deleteMany({
      where: { workspaceId },
    })

    // 创建 Conversation（ConversationMessage.conversationId 外键依赖）
    await prisma.conversation.upsert({
      where: { id: conversationId },
      update: { workspaceId, title: "E2E Projection Test Conversation" },
      create: {
        id: conversationId,
        workspaceId,
        title: "E2E Projection Test Conversation",
      },
    })
  })

  afterAll(async () => {
    // 先清理消息（避免外键约束），再清理 workspace
    await prisma.conversationMessage.deleteMany({
      where: { conversationId },
    })
    await prisma.conversation.deleteMany({ where: { id: conversationId } })
    await cleanWorkspace(workspaceId)
  })

  // ============================================================
  // 链路 1：普通回答（无执行事实）
  // ============================================================
  it("链路 1：普通回答 → answer block + MetaBar（无 workflow JSON/reasoning/tool payload）", async () => {
    // 创建真实消息（无 workflowRunId/taskId）
    const message = await prisma.conversationMessage.create({
      data: {
        id: "msg-e2e-answer",
        workspaceId,
        conversationId: "conv-e2e-projection",
        role: "assistant",
        content: "这是一条普通的 AI 回答，不涉及工作流执行。",
      },
    })

    // 调用真实投影服务
    const projection = await projectConversation({
      messageId: message.id,
      content: message.content,
      workspaceId,
    })

    // 断言：只有 1 个 answer block
    expect(projection.blocks).toHaveLength(1)
    expect(projection.blocks[0].kind).toBe("answer")
    expect((projection.blocks[0] as { markdown: string }).markdown).toBe(
      "这是一条普通的 AI 回答，不涉及工作流执行。",
    )

    // 绝不能看见：workflow JSON、reasoning、tool payload
    const blockStr = JSON.stringify(projection.blocks)
    expect(blockStr).not.toContain("workflow")
    expect(blockStr).not.toContain("reasoning")
    expect(blockStr).not.toContain("tool")
    expect(blockStr).not.toContain("payload")

    // 无执行事实时 meta 为 undefined
    expect(projection.meta).toBeUndefined()

    // 清理
    await prisma.conversationMessage.delete({ where: { id: message.id } })
  })

  // ============================================================
  // 链路 2：工作流成功（真实闭环）
  // ============================================================
  it("链路 2：工作流成功 → ExecutionEvidenceCard + 真实 summary + receipt completeness + trace", async () => {
    const workflowRunId = "run-e2e-success"
    const taskId = "task-e2e-success"
    const traceId = "trace-e2e-success"

    // 创建真实 WorkflowRun（completed 状态）
    const workflow = await prisma.workflow.create({
      data: {
        id: "wf-e2e-success",
        workspaceId,
        name: "E2E Success Workflow",
        nodes: "[]",
        edges: "[]",
      },
    })

    await prisma.workflowRun.create({
      data: {
        runId: workflowRunId,
        workspaceId,
        workflowId: workflow.id,
        status: "completed",
      },
    })

    // 创建真实 ExecutionSummary（独立 summaryId）
    const summaryId = `sum-${workflowRunId}-${Date.now()}`
    await prisma.executionSummary.create({
      data: {
        summaryId,
        taskId,
        workflowRunId,
        workspaceId,
        finalStatus: "completed",
        startedAt: new Date(Date.now() - 60000),
        completedAt: new Date(),
        eventCount: 3,
        receiptHashes: JSON.stringify(["hash-1", "hash-2"]),
      },
    })

    // 创建真实 ActionReceipt（全部成功）
    await prisma.actionReceipt.create({
      data: {
        receiptId: `rcpt-${workflowRunId}-1`,
        taskId,
        workflowRunId,
        connectorId: "connector-email",
        idempotencyKey: `idem-${workflowRunId}-1`,
        outcome: "success",
        executedAt: new Date(),
        response: { status: "sent" },
        workspaceId,
        traceId,
      },
    })

    // 创建真实消息
    const message = await prisma.conversationMessage.create({
      data: {
        id: "msg-e2e-success",
        workspaceId,
        conversationId: "conv-e2e-projection",
        role: "assistant",
        content: "任务已完成，已发送邮件。",
        taskId,
        workflowRunId,
        traceId,
      },
    })

    // 调用真实投影服务
    const projection = await projectConversation({
      messageId: message.id,
      content: message.content,
      taskId,
      workflowRunId,
      traceId,
      workspaceId,
    })

    // 断言：answer + execution_summary
    expect(projection.blocks).toHaveLength(2)
    expect(projection.blocks[0].kind).toBe("answer")

    const summaryBlock = projection.blocks[1]
    expect(summaryBlock.kind).toBe("execution_summary")

    // 关键断言：summaryId 是真实 ID（指向真实 ExecutionSummary 记录）
    const realSummary = await prisma.executionSummary.findUnique({
      where: { summaryId: (summaryBlock as { summaryId: string }).summaryId },
    })
    expect(realSummary).toBeTruthy()
    expect(realSummary!.summaryId).toBe(summaryId)
    expect(realSummary!.finalStatus).toBe("completed")

    // 绝不能看见：outputData、节点轨迹、receipt 原文
    const blockStr = JSON.stringify(projection.blocks)
    expect(blockStr).not.toContain("outputData")
    expect(blockStr).not.toContain("nodeId")
    expect(blockStr).not.toContain("connector-email")
    expect(blockStr).not.toContain("idempotencyKey")
    expect(blockStr).not.toContain("rcpt-")

    // meta 填充验证
    expect(projection.meta).toBeDefined()
    expect(projection.meta?.eventStreamStatus).toBe("completed")
    expect(projection.meta?.receiptCompleteness).toBe("complete")
    expect(projection.meta?.auditTraceId).toBe(traceId)

    // 审计关联字段透传
    expect(projection.taskId).toBe(taskId)
    expect(projection.workflowRunId).toBe(workflowRunId)
    expect(projection.traceId).toBe(traceId)

    // 清理
    await prisma.conversationMessage.delete({ where: { id: message.id } })
    await prisma.actionReceipt.deleteMany({ where: { workflowRunId } })
    await prisma.executionSummary.deleteMany({ where: { workflowRunId } })
    await prisma.workflowRun.deleteMany({ where: { runId: workflowRunId } })
    await prisma.workflow.delete({ where: { id: workflow.id } })
  })

  // ============================================================
  // 链路 3：高风险待审批
  // ============================================================
  it("链路 3：高风险待审批 → RedactedNoticeCard + risk/automation/pending + 人工下一步", async () => {
    const workflowRunId = "run-e2e-approval"
    const taskId = "task-e2e-approval"
    const traceId = "trace-e2e-approval"

    // 创建真实 WorkflowRun（waiting 状态）
    const workflow = await prisma.workflow.create({
      data: {
        id: "wf-e2e-approval",
        workspaceId,
        name: "E2E Approval Workflow",
        nodes: "[]",
        edges: "[]",
      },
    })

    await prisma.workflowRun.create({
      data: {
        runId: workflowRunId,
        workspaceId,
        workflowId: workflow.id,
        status: "waiting",
      },
    })

    // 创建真实 ApprovalCheckpoint（pending，高风险）
    const checkpointId = `acp-${workflowRunId}-${Date.now()}`
    await prisma.approvalCheckpoint.create({
      data: {
        checkpointId,
        workspaceId,
        taskId,
        workflowRunId,
        decision: "pending",
        triggerReason: ApprovalTriggerReason.RISK_LEVEL_HIGH,
        riskLevel: "high",
        automationLevel: "L4",
        actionSummary: "高危操作：删除生产环境数据",
        inputSnapshot: { action: "delete", target: "prod-db" },
        policySnapshotVersion: "1.0.0",
        expiresAt: new Date(Date.now() + 3600000),
      },
    })

    // 创建真实消息
    const message = await prisma.conversationMessage.create({
      data: {
        id: "msg-e2e-approval",
        workspaceId,
        conversationId: "conv-e2e-projection",
        role: "assistant",
        content: "",
        taskId,
        workflowRunId,
        traceId,
      },
    })

    // 调用真实投影服务
    const projection = await projectConversation({
      messageId: message.id,
      content: message.content,
      taskId,
      workflowRunId,
      traceId,
      workspaceId,
    })

    // 断言：redacted_notice(approval_required) + approval_activity（PR-3C 治理动作投影）
    expect(projection.blocks).toHaveLength(2)
    expect(projection.blocks[0].kind).toBe("redacted_notice")
    expect((projection.blocks[0] as { reasonCode: string }).reasonCode).toBe(
      "approval_required",
    )
    expect(projection.blocks[1].kind).toBe("approval_activity")

    // redacted_notice block 绝不包含 checkpoint ID（仅作为引用 ID 出现在 approval_activity 中）
    const redactedBlockStr = JSON.stringify(projection.blocks[0])
    expect(redactedBlockStr).not.toContain(checkpointId)
    expect(redactedBlockStr).not.toContain("acp-")

    // 所有 block 绝不能看见：lease token、policy JSON、敏感输入快照
    const blockStr = JSON.stringify(projection.blocks)
    expect(blockStr).not.toContain("lease")
    expect(blockStr).not.toContain("token")
    expect(blockStr).not.toContain("policySnapshotVersion")
    expect(blockStr).not.toContain("inputSnapshot")
    expect(blockStr).not.toContain("delete")
    expect(blockStr).not.toContain("prod-db")

    // meta 填充验证（审批状态 + 风险 + 自动化等级）
    expect(projection.meta).toBeDefined()
    expect(projection.meta?.approvalStatus).toBe("pending")
    expect(projection.meta?.riskLevel).toBe("high")
    expect(projection.meta?.automationLevel).toBe("L4")

    // 清理
    await prisma.conversationMessage.delete({ where: { id: message.id } })
    await prisma.approvalCheckpoint.deleteMany({ where: { workflowRunId } })
    await prisma.workflowRun.deleteMany({ where: { runId: workflowRunId } })
    await prisma.workflow.delete({ where: { id: workflow.id } })
  })

  // ============================================================
  // 链路 4：工作流失败（无 summary）
  // ============================================================
  it("链路 4：工作流失败 → 受控失败说明 + 审计入口 + 非成功状态（无原始 errorMessage/stack）", async () => {
    const workflowRunId = "run-e2e-fail"
    const taskId = "task-e2e-fail"
    const traceId = "trace-e2e-fail"

    // 创建真实 WorkflowRun（failed 状态，含 errorMessage）
    const workflow = await prisma.workflow.create({
      data: {
        id: "wf-e2e-fail",
        workspaceId,
        name: "E2E Fail Workflow",
        nodes: "[]",
        edges: "[]",
      },
    })

    await prisma.workflowRun.create({
      data: {
        runId: workflowRunId,
        workspaceId,
        workflowId: workflow.id,
        status: "failed",
        errorMessage: "ConnectionError: ECONNREFUSED 10.0.0.1:5432 at TCPConnectWrap",
      },
    })

    // 不创建 ExecutionSummary（模拟 summary 生成滞后）
    // 不创建 ActionReceipt（模拟无回执）

    // 创建真实消息
    const message = await prisma.conversationMessage.create({
      data: {
        id: "msg-e2e-fail",
        workspaceId,
        conversationId: "conv-e2e-projection",
        role: "assistant",
        content: "",
        taskId,
        workflowRunId,
        traceId,
      },
    })

    // 调用真实投影服务
    const projection = await projectConversation({
      messageId: message.id,
      content: message.content,
      taskId,
      workflowRunId,
      traceId,
      workspaceId,
    })

    // 断言：redacted_notice（不显示"成功"）
    expect(projection.blocks).toHaveLength(1)
    expect(projection.blocks[0].kind).toBe("redacted_notice")
    expect((projection.blocks[0] as { reasonCode: string }).reasonCode).toBe(
      "summary_pending",
    )

    // 绝不能看见：原始 errorMessage、stack、connector 参数/凭据
    const blockStr = JSON.stringify(projection.blocks)
    const metaStr = JSON.stringify(projection.meta)
    expect(blockStr).not.toContain("ConnectionError")
    expect(blockStr).not.toContain("ECONNREFUSED")
    expect(blockStr).not.toContain("10.0.0.1")
    expect(blockStr).not.toContain("5432")
    expect(blockStr).not.toContain("TCPConnectWrap")
    expect(metaStr).not.toContain("ConnectionError")
    expect(metaStr).not.toContain("ECONNREFUSED")

    // meta 反映失败状态（不是成功）
    expect(projection.meta?.eventStreamStatus).toBe("failed")
    expect(projection.meta?.receiptCompleteness).toBe("none")
    expect(projection.meta?.auditTraceId).toBe(traceId)

    // 审计入口可用（traceId 可用于查询审计详情）
    expect(projection.traceId).toBe(traceId)

    // 清理
    await prisma.conversationMessage.delete({ where: { id: message.id } })
    await prisma.workflowRun.deleteMany({ where: { runId: workflowRunId } })
    await prisma.workflow.delete({ where: { id: workflow.id } })
  })

  // ============================================================
  // 闭环验证：关联 ID 串联
  // ============================================================
  it("闭环验证：taskId/workflowRunId/traceId 在投影中一致串联", async () => {
    const workflowRunId = "run-e2e-trace"
    const taskId = "task-e2e-trace"
    const traceId = "trace-e2e-trace-link"

    // 创建真实闭环数据
    const workflow = await prisma.workflow.create({
      data: {
        id: "wf-e2e-trace",
        workspaceId,
        name: "E2E Trace Workflow",
        nodes: "[]",
        edges: "[]",
      },
    })

    await prisma.workflowRun.create({
      data: {
        runId: workflowRunId,
        workspaceId,
        workflowId: workflow.id,
        status: "completed",
      },
    })

    const summaryId = `sum-${workflowRunId}-${Date.now()}`
    await prisma.executionSummary.create({
      data: {
        summaryId,
        taskId,
        workflowRunId,
        workspaceId,
        finalStatus: "completed",
        startedAt: new Date(Date.now() - 1000),
        completedAt: new Date(),
        eventCount: 1,
        receiptHashes: "[]",
      },
    })

    await prisma.actionReceipt.create({
      data: {
        receiptId: `rcpt-${workflowRunId}-trace`,
        taskId,
        workflowRunId,
        connectorId: "connector-test",
        idempotencyKey: `idem-${workflowRunId}-trace`,
        outcome: "success",
        executedAt: new Date(),
        response: { ok: true },
        workspaceId,
        traceId,
      },
    })

    const message = await prisma.conversationMessage.create({
      data: {
        id: "msg-e2e-trace",
        workspaceId,
        conversationId: "conv-e2e-projection",
        role: "assistant",
        content: "闭环验证",
        taskId,
        workflowRunId,
        traceId,
      },
    })

    const projection = await projectConversation({
      messageId: message.id,
      content: message.content,
      taskId,
      workflowRunId,
      traceId,
      workspaceId,
    })

    // 关键断言：同一关联 ID 串联整个闭环
    expect(projection.taskId).toBe(taskId)
    expect(projection.workflowRunId).toBe(workflowRunId)
    expect(projection.traceId).toBe(traceId)
    expect(projection.meta?.auditTraceId).toBe(traceId)

    // summaryId 指向真实 ExecutionSummary，且 ExecutionSummary 的 workflowRunId 一致
    const summaryBlock = projection.blocks.find(
      b => b.kind === "execution_summary",
    ) as { kind: string; summaryId: string } | undefined
    expect(summaryBlock).toBeDefined()

    const realSummary = await prisma.executionSummary.findUnique({
      where: { summaryId: summaryBlock!.summaryId },
    })
    expect(realSummary).toBeTruthy()
    expect(realSummary!.workflowRunId).toBe(workflowRunId)
    expect(realSummary!.taskId).toBe(taskId)

    // ActionReceipt 的 traceId 与投影的 traceId 一致
    const receipts = await prisma.actionReceipt.findMany({
      where: { workflowRunId },
    })
    expect(receipts).toHaveLength(1)
    expect(receipts[0].traceId).toBe(traceId)

    // 清理
    await prisma.conversationMessage.delete({ where: { id: message.id } })
    await prisma.actionReceipt.deleteMany({ where: { workflowRunId } })
    await prisma.executionSummary.deleteMany({ where: { workflowRunId } })
    await prisma.workflowRun.deleteMany({ where: { runId: workflowRunId } })
    await prisma.workflow.delete({ where: { id: workflow.id } })
  })
})
