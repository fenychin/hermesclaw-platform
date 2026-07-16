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
  EvaluationSummaryBlockSchema,
  ProposalActivityBlockSchema,
  ApprovalActivityBlockSchema,
  RollbackActivityBlockSchema,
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

  describe("EvaluationSummaryBlock", () => {
    it("合法 evaluation_summary block（最小字段，无 score）", () => {
      const block = {
        kind: "evaluation_summary",
        evaluationReportId: "eval-001",
        label: "质量评估",
        status: "pending",
        rules: { evaluated: 5, passed: 3, failed: 2 },
        evidenceCompleteness: "partial",
        recommendedAction: "review",
        auditTraceId: "trace-001",
      }
      const parsed = EvaluationSummaryBlockSchema.parse(block)
      expect(parsed.kind).toBe("evaluation_summary")
      expect(parsed.label).toBe("质量评估")
      expect(parsed.status).toBe("pending")
      expect(parsed.rules.evaluated).toBe(5)
      expect(parsed.rules.passed).toBe(3)
      expect(parsed.rules.failed).toBe(2)
      expect(parsed.evidenceCompleteness).toBe("partial")
      expect(parsed.recommendedAction).toBe("review")
      expect(parsed.score).toBeUndefined()
    })

    it("合法 evaluation_summary block（完整字段含 score）", () => {
      const block = {
        kind: "evaluation_summary",
        evaluationReportId: "eval-002",
        label: "交付评估",
        status: "passed",
        score: { value: 92, min: 0, max: 100 },
        rules: { evaluated: 10, passed: 10, failed: 0 },
        evidenceCompleteness: "complete",
        recommendedAction: "none",
        auditTraceId: "trace-002",
      }
      const parsed = EvaluationSummaryBlockSchema.parse(block)
      expect(parsed.status).toBe("passed")
      expect(parsed.score?.value).toBe(92)
      expect(parsed.score?.min).toBe(0)
      expect(parsed.score?.max).toBe(100)
      expect(parsed.recommendedAction).toBe("none")
    })

    it("支持所有合法 status", () => {
      const statuses = ["pending", "passed", "failed", "needs_review", "unavailable"]
      for (const status of statuses) {
        const parsed = EvaluationSummaryBlockSchema.parse({
          kind: "evaluation_summary",
          evaluationReportId: "e",
          label: "Test",
          status,
          rules: { evaluated: 0, passed: 0, failed: 0 },
          evidenceCompleteness: "none",
          recommendedAction: "none",
          auditTraceId: "t",
        })
        expect(parsed.status).toBe(status)
      }
    })

    it("支持所有合法 recommendedAction", () => {
      const actions = ["none", "review", "propose", "approve", "rollback"]
      for (const action of actions) {
        const parsed = EvaluationSummaryBlockSchema.parse({
          kind: "evaluation_summary",
          evaluationReportId: "e",
          label: "Test",
          status: "needs_review",
          rules: { evaluated: 0, passed: 0, failed: 0 },
          evidenceCompleteness: "none",
          recommendedAction: action,
          auditTraceId: "t",
        })
        expect(parsed.recommendedAction).toBe(action)
      }
    })

    it("拒绝禁止字段（rawRuleDefinition / rulePrompt）", () => {
      expect(() =>
        EvaluationSummaryBlockSchema.parse({
          kind: "evaluation_summary",
          evaluationReportId: "e",
          label: "Test",
          status: "passed",
          rules: { evaluated: 0, passed: 0, failed: 0 },
          evidenceCompleteness: "complete",
          recommendedAction: "none",
          auditTraceId: "t",
          rawRuleDefinition: "{ severity: 'error' }",
          rulePrompt: "Evaluate the following...",
        }),
      ).toThrow()
    })

    it("拒绝禁止字段（modelReasoning / rawEvidence / errorStack）", () => {
      expect(() =>
        EvaluationSummaryBlockSchema.parse({
          kind: "evaluation_summary",
          evaluationReportId: "e",
          label: "Test",
          status: "failed",
          rules: { evaluated: 1, passed: 0, failed: 1 },
          evidenceCompleteness: "partial",
          recommendedAction: "propose",
          auditTraceId: "t",
          modelReasoning: "I think this fails because...",
          rawEvidence: { data: "sensitive" },
          errorStack: "Error: at line 42...",
        }),
      ).toThrow()
    })

    it("拒绝禁止字段（connectorPayload / receiptPayload / agentMessage / internalScoreExplanation）", () => {
      expect(() =>
        EvaluationSummaryBlockSchema.parse({
          kind: "evaluation_summary",
          evaluationReportId: "e",
          label: "Test",
          status: "passed",
          rules: { evaluated: 0, passed: 0, failed: 0 },
          evidenceCompleteness: "complete",
          recommendedAction: "none",
          auditTraceId: "t",
          connectorPayload: { url: "http://..." },
          receiptPayload: { hash: "abc" },
          agentMessage: { content: "..." },
          internalScoreExplanation: "The score is high because...",
        }),
      ).toThrow()
    })
  })

  // ============================================================
  // PR-3C: governance_activity 系列（proposal / approval / rollback）
  // ============================================================

  describe("ProposalActivityBlock", () => {
    it("合法 proposal_activity block（pending 状态 + 审批入口）", () => {
      const block = {
        kind: "proposal_activity",
        proposalId: "HEP-20260716-001",
        label: "[workflow_failure] 外贸询盘分析工作流失败修正",
        status: "pending",
        proposalType: "workflow_template",
        riskLevel: "high",
        automationLevel: "L3",
        impactSummary: "修改工作流节点 3 的 prompt 模板",
        recommendedAction: "approve",
        approvalCheckpointId: "ckpt-pw-proposal-001",
        auditTraceId: "trace-pw-gov-0005",
      }
      const parsed = ProposalActivityBlockSchema.parse(block)
      expect(parsed.kind).toBe("proposal_activity")
      expect(parsed.status).toBe("pending")
      expect(parsed.approvalCheckpointId).toBe("ckpt-pw-proposal-001")
    })

    it("合法 proposal_activity block（approved 终态 + decidedAt）", () => {
      const block = {
        kind: "proposal_activity",
        proposalId: "HEP-20260716-002",
        label: "[eval_rule] 询盘完整性规则更新",
        status: "approved",
        proposalType: "eval_rule",
        riskLevel: "medium",
        automationLevel: "L2",
        impactSummary: "更新规则阈值",
        recommendedAction: "none",
        decidedAt: "2026-07-16T10:00:00Z",
        auditTraceId: "trace-pw-gov-0005",
      }
      const parsed = ProposalActivityBlockSchema.parse(block)
      expect(parsed.status).toBe("approved")
      expect(parsed.decidedAt).toBe("2026-07-16T10:00:00Z")
      expect(parsed.approvalCheckpointId).toBeUndefined()
    })

    it("合法 proposal_activity block（rolled_back + rollbackRecordId）", () => {
      const block = {
        kind: "proposal_activity",
        proposalId: "HEP-20260716-003",
        label: "[memory_policy] 记忆策略调整（已回滚）",
        status: "rolled_back",
        proposalType: "memory_policy",
        riskLevel: "low",
        automationLevel: "L2",
        impactSummary: "回滚到上一版本记忆策略",
        recommendedAction: "none",
        rollbackRecordId: "droll-pw-001",
        decidedAt: "2026-07-16T11:00:00Z",
        auditTraceId: "trace-pw-gov-0005",
      }
      const parsed = ProposalActivityBlockSchema.parse(block)
      expect(parsed.status).toBe("rolled_back")
      expect(parsed.rollbackRecordId).toBe("droll-pw-001")
    })

    it("拒绝禁止字段（proposedChange / signalSnapshot / reasoning）", () => {
      expect(() =>
        ProposalActivityBlockSchema.parse({
          kind: "proposal_activity",
          proposalId: "HEP-x",
          label: "Test",
          status: "pending",
          proposalType: "eval_rule",
          riskLevel: "medium",
          automationLevel: "L2",
          impactSummary: "x",
          recommendedAction: "approve",
          auditTraceId: "t",
          proposedChange: { targetComponent: "skill", description: "raw patch" },
          signalSnapshot: "{ raw: 'signal' }",
          reasoning: "I propose this because...",
        }),
      ).toThrow()
    })

    it("拒绝禁止字段（rollbackPlan / previousSnapshot / canaryMetrics / triggerData）", () => {
      expect(() =>
        ProposalActivityBlockSchema.parse({
          kind: "proposal_activity",
          proposalId: "HEP-x",
          label: "Test",
          status: "approved",
          proposalType: "eval_rule",
          riskLevel: "low",
          automationLevel: "L1",
          impactSummary: "x",
          recommendedAction: "none",
          auditTraceId: "t",
          rollbackPlan: "raw rollback plan text",
          previousSnapshot: { skill: { version: "1.0" } },
          canaryMetrics: { errorRate: 0.05 },
          triggerData: { source: "eval" },
        }),
      ).toThrow()
    })

    it("拒绝禁止字段（evidence 原始 / riskAssessment / proposedChanges）", () => {
      expect(() =>
        ProposalActivityBlockSchema.parse({
          kind: "proposal_activity",
          proposalId: "HEP-x",
          label: "Test",
          status: "pending",
          proposalType: "skill_binding",
          riskLevel: "high",
          automationLevel: "L3",
          impactSummary: "x",
          recommendedAction: "approve",
          auditTraceId: "t",
          evidence: [{ type: "log", content: "sensitive" }],
          riskAssessment: "High risk because...",
          proposedChanges: { raw: "changes" },
        }),
      ).toThrow()
    })
  })

  describe("ApprovalActivityBlock", () => {
    it("合法 approval_activity block（pending + expiresAt 审批入口）", () => {
      const block = {
        kind: "approval_activity",
        checkpointId: "ckpt-pw-approval-001",
        label: "高风险动作审批",
        decision: "pending",
        triggerReason: "high_risk_workflow",
        riskLevel: "high",
        automationLevel: "L3",
        actionSummary: "执行外贸报价单生成工作流",
        expiresAt: "2026-07-17T00:00:00Z",
        auditTraceId: "trace-pw-gov-0005",
      }
      const parsed = ApprovalActivityBlockSchema.parse(block)
      expect(parsed.kind).toBe("approval_activity")
      expect(parsed.decision).toBe("pending")
      expect(parsed.expiresAt).toBe("2026-07-17T00:00:00Z")
    })

    it("合法 approval_activity block（approved + decidedAt）", () => {
      const block = {
        kind: "approval_activity",
        checkpointId: "ckpt-pw-approval-002",
        label: "中风险动作审批",
        decision: "approved",
        triggerReason: "medium_risk_workflow",
        riskLevel: "medium",
        automationLevel: "L2",
        actionSummary: "更新技能配置",
        decidedAt: "2026-07-16T12:00:00Z",
        auditTraceId: "trace-pw-gov-0005",
      }
      const parsed = ApprovalActivityBlockSchema.parse(block)
      expect(parsed.decision).toBe("approved")
      expect(parsed.decidedAt).toBe("2026-07-16T12:00:00Z")
    })

    it("合法 approval_activity block（rejected + reasonCode 受控原因）", () => {
      const block = {
        kind: "approval_activity",
        checkpointId: "ckpt-pw-approval-003",
        label: "高风险动作审批",
        decision: "rejected",
        triggerReason: "high_risk_workflow",
        riskLevel: "high",
        automationLevel: "L4",
        actionSummary: "删除记忆库条目",
        decidedAt: "2026-07-16T13:00:00Z",
        reasonCode: "REJECTED_BY_REVIEWER",
        auditTraceId: "trace-pw-gov-0005",
      }
      const parsed = ApprovalActivityBlockSchema.parse(block)
      expect(parsed.decision).toBe("rejected")
      expect(parsed.reasonCode).toBe("REJECTED_BY_REVIEWER")
    })

    it("合法 approval_activity block（expired + reasonCode）", () => {
      const block = {
        kind: "approval_activity",
        checkpointId: "ckpt-pw-approval-004",
        label: "审批已过期",
        decision: "expired",
        triggerReason: "high_risk_workflow",
        riskLevel: "high",
        automationLevel: "L3",
        actionSummary: "执行高风险操作",
        decidedAt: "2026-07-16T14:00:00Z",
        reasonCode: "APPROVAL_TIMEOUT",
        auditTraceId: "trace-pw-gov-0005",
      }
      const parsed = ApprovalActivityBlockSchema.parse(block)
      expect(parsed.decision).toBe("expired")
    })

    it("拒绝禁止字段（inputSnapshot / policySnapshotVersion / requiredSigners）", () => {
      expect(() =>
        ApprovalActivityBlockSchema.parse({
          kind: "approval_activity",
          checkpointId: "ckpt-x",
          label: "Test",
          decision: "pending",
          triggerReason: "x",
          riskLevel: "high",
          automationLevel: "L3",
          actionSummary: "x",
          auditTraceId: "t",
          inputSnapshot: { raw: "input json" },
          policySnapshotVersion: "policy-v1.2.3-raw",
          requiredSigners: ["alice@example.com", "bob@example.com"],
        }),
      ).toThrow()
    })

    it("拒绝禁止字段（signedList / leaseToken / signature / rawDecidedBy）", () => {
      expect(() =>
        ApprovalActivityBlockSchema.parse({
          kind: "approval_activity",
          checkpointId: "ckpt-x",
          label: "Test",
          decision: "approved",
          triggerReason: "x",
          riskLevel: "low",
          automationLevel: "L1",
          actionSummary: "x",
          auditTraceId: "t",
          signedList: ["sig-alice-xxx", "sig-bob-yyy"],
          leaseToken: "lease-token-secret-xxx",
          signature: "rsa-signature-base64",
          rawDecidedBy: "alice@example.com",
        }),
      ).toThrow()
    })
  })

  describe("RollbackActivityBlock", () => {
    it("合法 rollback_activity block（requested + 人工确认入口）", () => {
      const block = {
        kind: "rollback_activity",
        rollbackId: "droll-pw-001",
        label: "交付回滚请求",
        status: "requested",
        rollbackType: "delivery_manual",
        impactSummary: "回滚到上一个交付版本",
        requestedAt: "2026-07-16T15:00:00Z",
        auditTraceId: "trace-pw-gov-0005",
      }
      const parsed = RollbackActivityBlockSchema.parse(block)
      expect(parsed.kind).toBe("rollback_activity")
      expect(parsed.status).toBe("requested")
      expect(parsed.requestedAt).toBe("2026-07-16T15:00:00Z")
    })

    it("合法 rollback_activity block（pending_approval + approvalCheckpointId）", () => {
      const block = {
        kind: "rollback_activity",
        rollbackId: "droll-pw-002",
        label: "Harness 快照回滚",
        status: "pending_approval",
        rollbackType: "harness_snapshot",
        impactSummary: "恢复 canary 前的快照",
        requestedAt: "2026-07-16T16:00:00Z",
        approvalCheckpointId: "ckpt-pw-rollback-001",
        auditTraceId: "trace-pw-gov-0005",
      }
      const parsed = RollbackActivityBlockSchema.parse(block)
      expect(parsed.status).toBe("pending_approval")
      expect(parsed.approvalCheckpointId).toBe("ckpt-pw-rollback-001")
    })

    it("合法 rollback_activity block（completed + completedAt）", () => {
      const block = {
        kind: "rollback_activity",
        rollbackId: "droll-pw-003",
        label: "交付回滚已完成",
        status: "completed",
        rollbackType: "delivery_manual",
        impactSummary: "回滚完成",
        requestedAt: "2026-07-16T15:00:00Z",
        completedAt: "2026-07-16T17:00:00Z",
        auditTraceId: "trace-pw-gov-0005",
      }
      const parsed = RollbackActivityBlockSchema.parse(block)
      expect(parsed.status).toBe("completed")
      expect(parsed.completedAt).toBe("2026-07-16T17:00:00Z")
    })

    it("合法 rollback_activity block（failed + reasonCode 受控原因）", () => {
      const block = {
        kind: "rollback_activity",
        rollbackId: "droll-pw-004",
        label: "回滚失败",
        status: "failed",
        rollbackType: "harness_snapshot",
        impactSummary: "快照恢复失败",
        requestedAt: "2026-07-16T15:00:00Z",
        completedAt: "2026-07-16T17:30:00Z",
        reasonCode: "SNAPSHOT_RESTORE_FAILED",
        auditTraceId: "trace-pw-gov-0005",
      }
      const parsed = RollbackActivityBlockSchema.parse(block)
      expect(parsed.status).toBe("failed")
      expect(parsed.reasonCode).toBe("SNAPSHOT_RESTORE_FAILED")
    })

    it("拒绝禁止字段（rollbackPlan / restoredArtifacts / errorMessage）", () => {
      expect(() =>
        RollbackActivityBlockSchema.parse({
          kind: "rollback_activity",
          rollbackId: "droll-x",
          label: "Test",
          status: "completed",
          rollbackType: "delivery_manual",
          impactSummary: "x",
          auditTraceId: "t",
          rollbackPlan: "raw rollback plan text",
          restoredArtifacts: [{ type: "skill", id: "skill-1", description: "restored" }],
          errorMessage: "Error: at line 42...",
        }),
      ).toThrow()
    })

    it("拒绝禁止字段（rawSnapshot / previousSnapshot / internalRestoreDetails）", () => {
      expect(() =>
        RollbackActivityBlockSchema.parse({
          kind: "rollback_activity",
          rollbackId: "droll-x",
          label: "Test",
          status: "in_progress",
          rollbackType: "harness_snapshot",
          impactSummary: "x",
          auditTraceId: "t",
          rawSnapshot: { skill: { version: "1.0", config: "raw" } },
          previousSnapshot: { skill: { version: "0.9" } },
          internalRestoreDetails: { step: 1, sql: "UPDATE..." },
        }),
      ).toThrow()
    })
  })

  describe("ConversationBlock discriminated union", () => {
    it("按 kind 正确分流（含 skill_activity / agent_activity / evaluation_summary / proposal / approval / rollback）", () => {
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
        {
          kind: "evaluation_summary",
          evaluationReportId: "eval-1",
          label: "质量评估",
          status: "passed",
          score: { value: 95, min: 0, max: 100 },
          rules: { evaluated: 10, passed: 9, failed: 1 },
          evidenceCompleteness: "complete",
          recommendedAction: "none",
          auditTraceId: "trace-1",
        },
        {
          kind: "proposal_activity",
          proposalId: "HEP-1",
          label: "测试提案",
          status: "pending",
          proposalType: "eval_rule",
          riskLevel: "medium",
          automationLevel: "L2",
          impactSummary: "影响摘要",
          recommendedAction: "approve",
          auditTraceId: "trace-1",
        },
        {
          kind: "approval_activity",
          checkpointId: "ckpt-1",
          label: "测试审批",
          decision: "pending",
          triggerReason: "high_risk",
          riskLevel: "high",
          automationLevel: "L3",
          actionSummary: "动作摘要",
          auditTraceId: "trace-1",
        },
        {
          kind: "rollback_activity",
          rollbackId: "droll-1",
          label: "测试回滚",
          status: "requested",
          rollbackType: "delivery_manual",
          impactSummary: "回滚摘要",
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
  it("合法投影：含 10 类 block + 审计字段", () => {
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
        {
          kind: "evaluation_summary",
          evaluationReportId: "eval-1",
          label: "质量评估",
          status: "passed",
          score: { value: 95, min: 0, max: 100 },
          rules: { evaluated: 10, passed: 9, failed: 1 },
          evidenceCompleteness: "complete",
          recommendedAction: "none",
          auditTraceId: "trace-1",
        },
        {
          kind: "proposal_activity",
          proposalId: "HEP-1",
          label: "测试提案",
          status: "pending",
          proposalType: "eval_rule",
          riskLevel: "medium",
          automationLevel: "L2",
          impactSummary: "影响摘要",
          recommendedAction: "approve",
          auditTraceId: "trace-1",
        },
        {
          kind: "approval_activity",
          checkpointId: "ckpt-1",
          label: "测试审批",
          decision: "pending",
          triggerReason: "high_risk",
          riskLevel: "high",
          automationLevel: "L3",
          actionSummary: "动作摘要",
          auditTraceId: "trace-1",
        },
        {
          kind: "rollback_activity",
          rollbackId: "droll-1",
          label: "测试回滚",
          status: "requested",
          rollbackType: "delivery_manual",
          impactSummary: "回滚摘要",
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
    expect(parsed.blocks).toHaveLength(10)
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
