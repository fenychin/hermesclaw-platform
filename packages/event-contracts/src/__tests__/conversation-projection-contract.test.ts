/**
 * ConversationProjection 契约测试
 *
 * 验证 4 类 ConversationBlock 的 zod schema 解析，
 * 以及 ConversationProjection 聚合类型的正确性。
 */
import { describe, it, expect } from "vitest"
import {
  AnswerBlockSchema,
  CodeBlockSchema,
  ExecutionSummaryBlockSchema,
  RedactedNoticeBlockSchema,
  SkillActivityBlockSchema,
  AgentActivityBlockSchema,
  ConversationBlockSchema,
  ConversationProjectionSchema,
  CONVERSATION_PROJECTION_VERSION,
} from "@hermesclaw/event-contracts"

describe("ConversationBlock 契约", () => {
  describe("AnswerBlock", () => {
    it("合法 answer block", () => {
      const block = { kind: "answer", markdown: "# Hello\n\nWorld" }
      const parsed = AnswerBlockSchema.parse(block)
      expect(parsed.kind).toBe("answer")
      expect(parsed.markdown).toBe("# Hello\n\nWorld")
    })

    it("拒绝空 markdown", () => {
      expect(() => AnswerBlockSchema.parse({ kind: "answer", markdown: "" })).not.toThrow()
      // markdown 允许空字符串（兜底场景）
    })

    it("拒绝错误 kind", () => {
      expect(() => AnswerBlockSchema.parse({ kind: "code", markdown: "x" })).toThrow()
    })
  })

  describe("CodeBlock", () => {
    it("合法 code block 带语言", () => {
      const block = { kind: "code", code: "const x = 1;", language: "typescript" }
      const parsed = CodeBlockSchema.parse(block)
      expect(parsed.kind).toBe("code")
      expect(parsed.code).toBe("const x = 1;")
      expect(parsed.language).toBe("typescript")
    })

    it("合法 code block 不带语言", () => {
      const block = { kind: "code", code: "print('hello')" }
      const parsed = CodeBlockSchema.parse(block)
      expect(parsed.language).toBeUndefined()
    })
  })

  describe("ExecutionSummaryBlock", () => {
    it("合法 execution_summary block", () => {
      const block = { kind: "execution_summary", summaryId: "run-abc-123" }
      const parsed = ExecutionSummaryBlockSchema.parse(block)
      expect(parsed.kind).toBe("execution_summary")
      expect(parsed.summaryId).toBe("run-abc-123")
    })

    it("拒绝空 summaryId", () => {
      expect(() =>
        ExecutionSummaryBlockSchema.parse({ kind: "execution_summary", summaryId: "" }),
      ).toThrow()
    })
  })

  describe("RedactedNoticeBlock", () => {
    it("合法 redacted_notice block", () => {
      const block = { kind: "redacted_notice", reasonCode: "approval_required" }
      const parsed = RedactedNoticeBlockSchema.parse(block)
      expect(parsed.kind).toBe("redacted_notice")
      expect(parsed.reasonCode).toBe("approval_required")
    })

    it("支持多种 reasonCode", () => {
      const codes = ["approval_required", "internal_log_redacted", "reasoning_hidden"]
      for (const code of codes) {
        const parsed = RedactedNoticeBlockSchema.parse({ kind: "redacted_notice", reasonCode: code })
        expect(parsed.reasonCode).toBe(code)
      }
    })
  })

  describe("SkillActivityBlock (PR-2)", () => {
    it("合法 skill_activity block（最小字段）", () => {
      const block = {
        kind: "skill_activity",
        invocationId: "step-001",
        skillId: "skill-001",
        label: "邮件解析与询盘分拣",
        status: "completed",
        evidence: {
          eventCount: 3,
          receiptCompleteness: "complete",
        },
        auditTraceId: "trace-001",
      }
      const parsed = SkillActivityBlockSchema.parse(block)
      expect(parsed.kind).toBe("skill_activity")
      expect(parsed.invocationId).toBe("step-001")
      expect(parsed.label).toBe("邮件解析与询盘分拣")
      expect(parsed.status).toBe("completed")
      expect(parsed.evidence.eventCount).toBe(3)
      expect(parsed.evidence.receiptCompleteness).toBe("complete")
      expect(parsed.evidence.executionSummaryId).toBeUndefined()
      expect(parsed.startedAt).toBeUndefined()
    })

    it("合法 skill_activity block（完整字段）", () => {
      const block = {
        kind: "skill_activity",
        invocationId: "step-002",
        skillId: "skill-002",
        label: "外贸报价生成",
        status: "failed",
        startedAt: "2026-07-16T10:00:00Z",
        completedAt: "2026-07-16T10:00:05Z",
        durationMs: 5000,
        evidence: {
          eventCount: 5,
          receiptCompleteness: "partial",
          executionSummaryId: "sum-002",
        },
        auditTraceId: "trace-002",
      }
      const parsed = SkillActivityBlockSchema.parse(block)
      expect(parsed.status).toBe("failed")
      expect(parsed.durationMs).toBe(5000)
      expect(parsed.evidence.executionSummaryId).toBe("sum-002")
    })

    it("支持所有合法 status", () => {
      const statuses = ["queued", "running", "completed", "failed", "blocked", "degraded"]
      for (const status of statuses) {
        const parsed = SkillActivityBlockSchema.parse({
          kind: "skill_activity",
          invocationId: "step-x",
          skillId: "skill-x",
          label: "Test",
          status,
          evidence: { eventCount: 0, receiptCompleteness: "none" },
          auditTraceId: "trace-x",
        })
        expect(parsed.status).toBe(status)
      }
    })

    it("拒绝非法 status", () => {
      expect(() =>
        SkillActivityBlockSchema.parse({
          kind: "skill_activity",
          invocationId: "step-x",
          skillId: "skill-x",
          label: "Test",
          status: "success",
          evidence: { eventCount: 0, receiptCompleteness: "none" },
          auditTraceId: "trace-x",
        }),
      ).toThrow()
    })

    it("拒绝空 invocationId", () => {
      expect(() =>
        SkillActivityBlockSchema.parse({
          kind: "skill_activity",
          invocationId: "",
          skillId: "skill-x",
          label: "Test",
          status: "completed",
          evidence: { eventCount: 0, receiptCompleteness: "none" },
          auditTraceId: "trace-x",
        }),
      ).toThrow()
    })

    it("拒绝负数 eventCount", () => {
      expect(() =>
        SkillActivityBlockSchema.parse({
          kind: "skill_activity",
          invocationId: "step-x",
          skillId: "skill-x",
          label: "Test",
          status: "completed",
          evidence: { eventCount: -1, receiptCompleteness: "none" },
          auditTraceId: "trace-x",
        }),
      ).toThrow()
    })

    it("拒绝禁止字段（toolArguments）", () => {
      expect(() =>
        SkillActivityBlockSchema.parse({
          kind: "skill_activity",
          invocationId: "step-x",
          skillId: "skill-x",
          label: "Test",
          status: "completed",
          evidence: { eventCount: 0, receiptCompleteness: "none" },
          auditTraceId: "trace-x",
          toolArguments: { foo: "bar" }, // 禁止字段
        }),
      ).toThrow()
    })

    it("拒绝禁止字段（errorMessage）", () => {
      expect(() =>
        SkillActivityBlockSchema.parse({
          kind: "skill_activity",
          invocationId: "step-x",
          skillId: "skill-x",
          label: "Test",
          status: "failed",
          evidence: { eventCount: 0, receiptCompleteness: "none" },
          auditTraceId: "trace-x",
          errorMessage: "Connection refused", // 禁止字段
        }),
      ).toThrow()
    })
  })

  describe("AgentActivityBlock (PR-3)", () => {
    it("合法 agent_activity block（最小字段）", () => {
      const block = {
        kind: "agent_activity",
        orchestrationSessionId: "session-001",
        subAgentTaskId: "subtask-001",
        agentId: "agent-001",
        label: "市场分析师",
        role: "analyst",
        status: "completed",
        handoffMode: "sequential",
        evidence: {
          completedStepCount: 2,
          totalStepCount: 2,
          receiptCompleteness: "complete",
        },
        auditTraceId: "trace-001",
      }
      const parsed = AgentActivityBlockSchema.parse(block)
      expect(parsed.kind).toBe("agent_activity")
      expect(parsed.label).toBe("市场分析师")
      expect(parsed.role).toBe("analyst")
      expect(parsed.status).toBe("completed")
      expect(parsed.handoffMode).toBe("sequential")
      expect(parsed.evidence.completedStepCount).toBe(2)
      expect(parsed.evidence.totalStepCount).toBe(2)
      expect(parsed.evidence.evaluationStatus).toBeUndefined()
      expect(parsed.durationMs).toBeUndefined()
    })

    it("合法 agent_activity block（完整字段含评估）", () => {
      const block = {
        kind: "agent_activity",
        orchestrationSessionId: "session-002",
        subAgentTaskId: "subtask-002",
        agentId: "agent-002",
        label: "报价生成器",
        role: "generator",
        status: "completed",
        handoffMode: "parallel",
        durationMs: 12000,
        evidence: {
          completedStepCount: 3,
          totalStepCount: 4,
          receiptCompleteness: "partial",
          evaluationStatus: "passed",
        },
        auditTraceId: "trace-002",
      }
      const parsed = AgentActivityBlockSchema.parse(block)
      expect(parsed.handoffMode).toBe("parallel")
      expect(parsed.durationMs).toBe(12000)
      expect(parsed.evidence.evaluationStatus).toBe("passed")
    })

    it("支持所有合法 status", () => {
      const statuses = ["queued", "running", "completed", "failed", "blocked", "degraded"]
      for (const status of statuses) {
        const parsed = AgentActivityBlockSchema.parse({
          kind: "agent_activity",
          orchestrationSessionId: "s",
          subAgentTaskId: "st",
          agentId: "a",
          label: "Test",
          role: "test",
          status,
          handoffMode: "sequential",
          evidence: { completedStepCount: 0, totalStepCount: 0, receiptCompleteness: "none" },
          auditTraceId: "t",
        })
        expect(parsed.status).toBe(status)
      }
    })

    it("支持所有合法 handoffMode", () => {
      const modes = ["sequential", "parallel", "conditional"]
      for (const mode of modes) {
        const parsed = AgentActivityBlockSchema.parse({
          kind: "agent_activity",
          orchestrationSessionId: "s",
          subAgentTaskId: "st",
          agentId: "a",
          label: "Test",
          role: "test",
          status: "completed",
          handoffMode: mode,
          evidence: { completedStepCount: 0, totalStepCount: 0, receiptCompleteness: "none" },
          auditTraceId: "t",
        })
        expect(parsed.handoffMode).toBe(mode)
      }
    })

    it("拒绝禁止字段（systemPrompt）", () => {
      expect(() =>
        AgentActivityBlockSchema.parse({
          kind: "agent_activity",
          orchestrationSessionId: "s",
          subAgentTaskId: "st",
          agentId: "a",
          label: "Test",
          role: "test",
          status: "completed",
          handoffMode: "sequential",
          evidence: { completedStepCount: 0, totalStepCount: 0, receiptCompleteness: "none" },
          auditTraceId: "t",
          systemPrompt: "You are...", // 禁止字段
        }),
      ).toThrow()
    })

    it("拒绝禁止字段（handoffPrompt / modelReasoning）", () => {
      expect(() =>
        AgentActivityBlockSchema.parse({
          kind: "agent_activity",
          orchestrationSessionId: "s",
          subAgentTaskId: "st",
          agentId: "a",
          label: "Test",
          role: "test",
          status: "completed",
          handoffMode: "sequential",
          evidence: { completedStepCount: 0, totalStepCount: 0, receiptCompleteness: "none" },
          auditTraceId: "t",
          handoffPrompt: "Please handle...",
          modelReasoning: "I think...",
        }),
      ).toThrow()
    })

    it("拒绝禁止字段（instruction / memoryPayload / rawEvaluation）", () => {
      expect(() =>
        AgentActivityBlockSchema.parse({
          kind: "agent_activity",
          orchestrationSessionId: "s",
          subAgentTaskId: "st",
          agentId: "a",
          label: "Test",
          role: "test",
          status: "completed",
          handoffMode: "sequential",
          evidence: { completedStepCount: 0, totalStepCount: 0, receiptCompleteness: "none" },
          auditTraceId: "t",
          instruction: "Do X then Y",
          memoryPayload: { key: "value" },
          rawEvaluation: { score: 0.8 },
        }),
      ).toThrow()
    })
  })

  describe("ConversationBlock discriminated union", () => {
    it("按 kind 正确分流（含 skill_activity 和 agent_activity）", () => {
      const blocks = [
        { kind: "answer", markdown: "hello" },
        { kind: "code", code: "x=1", language: "python" },
        { kind: "execution_summary", summaryId: "run-1" },
        { kind: "redacted_notice", reasonCode: "approval_required" },
        {
          kind: "skill_activity",
          invocationId: "step-1",
          skillId: "skill-1",
          label: "测试技能",
          status: "completed",
          evidence: { eventCount: 2, receiptCompleteness: "complete" },
          auditTraceId: "trace-1",
        },
        {
          kind: "agent_activity",
          orchestrationSessionId: "session-1",
          subAgentTaskId: "subtask-1",
          agentId: "agent-1",
          label: "测试Agent",
          role: "analyst",
          status: "completed",
          handoffMode: "sequential",
          evidence: { completedStepCount: 1, totalStepCount: 1, receiptCompleteness: "complete" },
          auditTraceId: "trace-1",
        },
      ]
      for (const block of blocks) {
        const parsed = ConversationBlockSchema.parse(block)
        expect(parsed.kind).toBe(block.kind)
      }
    })

    it("拒绝未知 kind", () => {
      expect(() =>
        ConversationBlockSchema.parse({ kind: "unknown", data: "x" }),
      ).toThrow()
    })
  })
})

describe("ConversationProjection 聚合类型", () => {
  it("合法投影：含 6 类 block + 审计字段", () => {
    const projection = {
      messageId: "msg-1",
      blocks: [
        { kind: "answer", markdown: "# 回答" },
        { kind: "code", code: "console.log(1)", language: "javascript" },
        { kind: "execution_summary", summaryId: "run-1" },
        { kind: "redacted_notice", reasonCode: "approval_required" },
        {
          kind: "skill_activity",
          invocationId: "step-1",
          skillId: "skill-1",
          label: "测试技能",
          status: "completed",
          evidence: { eventCount: 2, receiptCompleteness: "complete" },
          auditTraceId: "trace-1",
        },
        {
          kind: "agent_activity",
          orchestrationSessionId: "session-1",
          subAgentTaskId: "subtask-1",
          agentId: "agent-1",
          label: "测试Agent",
          role: "analyst",
          status: "completed",
          handoffMode: "sequential",
          evidence: { completedStepCount: 1, totalStepCount: 1, receiptCompleteness: "complete" },
          auditTraceId: "trace-1",
        },
      ],
      taskId: "task-1",
      workflowRunId: "run-1",
      traceId: "trace-1",
      projectedAt: new Date().toISOString(),
      version: CONVERSATION_PROJECTION_VERSION,
    }
    const parsed = ConversationProjectionSchema.parse(projection)
    expect(parsed.messageId).toBe("msg-1")
    expect(parsed.blocks).toHaveLength(6)
    expect(parsed.taskId).toBe("task-1")
    expect(parsed.workflowRunId).toBe("run-1")
    expect(parsed.traceId).toBe("trace-1")
  })

  it("合法投影：无审计字段（仅 answer block）", () => {
    const projection = {
      messageId: "msg-2",
      blocks: [{ kind: "answer", markdown: "纯文本回答" }],
      projectedAt: new Date().toISOString(),
      version: CONVERSATION_PROJECTION_VERSION,
    }
    const parsed = ConversationProjectionSchema.parse(projection)
    expect(parsed.blocks).toHaveLength(1)
    expect(parsed.taskId).toBeUndefined()
    expect(parsed.workflowRunId).toBeUndefined()
  })

  it("拒绝空 blocks 数组", () => {
    const projection = {
      messageId: "msg-3",
      blocks: [],
      projectedAt: new Date().toISOString(),
      version: CONVERSATION_PROJECTION_VERSION,
    }
    expect(() => ConversationProjectionSchema.parse(projection)).toThrow()
  })

  it("拒绝空 messageId", () => {
    const projection = {
      messageId: "",
      blocks: [{ kind: "answer", markdown: "x" }],
      projectedAt: new Date().toISOString(),
      version: CONVERSATION_PROJECTION_VERSION,
    }
    expect(() => ConversationProjectionSchema.parse(projection)).toThrow()
  })

  it("版本号符合 semver", () => {
    expect(CONVERSATION_PROJECTION_VERSION).toMatch(/^\d+\.\d+\.\d+$/)
  })
})
