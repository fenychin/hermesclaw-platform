/**
 * ExecutionProposal 契约测试（AGENTS.md §4 ExecutionProposal Contract）。
 *
 * 测试范围：ExecutionProposalStep / ExecutionProposal / CreateRequest / DispatchRequest
 * 的 schema 校验，覆盖合法 payload、非法枚举、敏感信息脱敏、状态机约束、
 * dispatch 前置约束、不可逆步骤审批门控及 .strict() 多余字段拒绝。
 */
import { describe, it, expect } from "vitest"
import {
  ExecutionProposalSchema,
  ExecutionProposalStepSchema,
  ExecutionProposalCreateRequestSchema,
  ExecutionProposalDispatchRequestSchema,
  EXECUTION_PROPOSAL_VERSION,
} from "../execution-proposal"

// ─── 辅助函数 ──────────────────────────────────────────────────────────

function makeValidStep(overrides: Record<string, unknown> = {}) {
  return {
    stepId: "step-001",
    capabilityKey: "cap-send-email",
    capabilityType: "connector" as const,
    label: "发送邮件",
    description: "通过 SMTP 发送通知邮件",
    inputSummary: "收件人: user@example.com; 主题: 测试",
    expectedEvidenceKinds: ["execution_event"],
    isExternalAction: true,
    isIrreversible: false,
    compensationStrategy: "manual" as const,
    industryPackId: "foreign-trade",
    riskLevel: "medium" as const,
    ...overrides,
  }
}

function makeValidProposal(overrides: Record<string, unknown> = {}) {
  return {
    version: EXECUTION_PROPOSAL_VERSION,
    proposalId: "prop-001",
    answerId: "ans-001",
    conversationId: "conv-001",
    workspaceId: "ws-001",
    requestedBy: "user-001",
    title: "发送报价邮件",
    userIntentSummary: "用户希望发送报价邮件给客户",
    rationale: "基于回答中的执行候选，选择发送邮件动作",
    status: "approved" as const,
    automationLevel: "L2" as const,
    riskLevel: "medium" as const,
    requiresHumanApproval: false,
    approvalStatus: "not_required" as const,
    approvalCheckpointId: null,
    steps: [makeValidStep()],
    taskId: null,
    workflowRunId: null,
    workflowId: null,
    executionSummaryId: null,
    auditTraceId: "trace-001",
    idempotencyKey: "idem-001",
    policySnapshotVersion: "1.0.0",
    blockedReason: null,
    failureReason: null,
    rollbackReason: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    dispatchedAt: null,
    completedAt: null,
    ...overrides,
  }
}

// ─── ExecutionProposalStep ─────────────────────────────────────────────

describe("ExecutionProposalStep 校验", () => {
  it("合法 ExecutionProposalStep 通过校验", () => {
    expect(() => ExecutionProposalStepSchema.parse(makeValidStep())).not.toThrow()
  })

  it("非法 capabilityType 被拒绝", () => {
    expect(() =>
      ExecutionProposalStepSchema.parse(
        makeValidStep({ capabilityType: "invalid" }),
      ),
    ).toThrow()
  })

  it("inputSummary 包含 credential 被拒绝", () => {
    expect(() =>
      ExecutionProposalStepSchema.parse(
        makeValidStep({ inputSummary: "credential=abc123" }),
      ),
    ).toThrow()
  })

  it("inputSummary 包含 token= 被拒绝", () => {
    expect(() =>
      ExecutionProposalStepSchema.parse(
        makeValidStep({ inputSummary: "token=xyz" }),
      ),
    ).toThrow()
  })

  it("inputSummary 包含 api_key= 被拒绝", () => {
    expect(() =>
      ExecutionProposalStepSchema.parse(
        makeValidStep({ inputSummary: "api_key=secret" }),
      ),
    ).toThrow()
  })

  it("不可逆步骤 compensationStrategy=none 被拒绝", () => {
    expect(() =>
      ExecutionProposalStepSchema.parse(
        makeValidStep({ isIrreversible: true, compensationStrategy: "none" }),
      ),
    ).toThrow()
  })
})

// ─── ExecutionProposal ─────────────────────────────────────────────────

describe("ExecutionProposal 校验", () => {
  it("合法 ExecutionProposal 通过校验", () => {
    expect(() => ExecutionProposalSchema.parse(makeValidProposal())).not.toThrow()
  })

  it("dispatch 前状态 taskId 非 null 被拒绝", () => {
    expect(() =>
      ExecutionProposalSchema.parse(
        makeValidProposal({ status: "draft", taskId: "task-123" }),
      ),
    ).toThrow()
  })

  it("dispatch 前状态 workflowRunId 非 null 被拒绝", () => {
    expect(() =>
      ExecutionProposalSchema.parse(
        makeValidProposal({ status: "draft", workflowRunId: "run-123" }),
      ),
    ).toThrow()
  })

  it("blocked 状态无 blockedReason 被拒绝", () => {
    expect(() =>
      ExecutionProposalSchema.parse(
        makeValidProposal({ status: "blocked", blockedReason: null }),
      ),
    ).toThrow()
  })

  it("rollback_required 状态无 rollbackReason 被拒绝", () => {
    expect(() =>
      ExecutionProposalSchema.parse(
        makeValidProposal({ status: "rollback_required", rollbackReason: null }),
      ),
    ).toThrow()
  })

  it("failed 状态无 failureReason 被拒绝", () => {
    expect(() =>
      ExecutionProposalSchema.parse(
        makeValidProposal({ status: "failed", failureReason: null }),
      ),
    ).toThrow()
  })

  it("不可逆步骤 requiresHumanApproval=false 被拒绝", () => {
    expect(() =>
      ExecutionProposalSchema.parse(
        makeValidProposal({
          requiresHumanApproval: false,
          steps: [
            makeValidStep({ isIrreversible: true, compensationStrategy: "manual" }),
          ],
        }),
      ),
    ).toThrow()
  })

  it("completed 状态无 completedAt 被拒绝", () => {
    expect(() =>
      ExecutionProposalSchema.parse(
        makeValidProposal({ status: "completed", completedAt: null }),
      ),
    ).toThrow()
  })

  it("version 必须为 EXECUTION_PROPOSAL_VERSION", () => {
    expect(() =>
      ExecutionProposalSchema.parse(makeValidProposal({ version: "0.0.1" })),
    ).toThrow()
  })
})

// ─── ExecutionProposalCreateRequest ────────────────────────────────────

describe("ExecutionProposalCreateRequest 校验", () => {
  it("合法 CreateRequest 通过校验", () => {
    const valid = {
      answerId: "ans-001",
      conversationId: "conv-001",
      intent: {
        userIntentSummary: "用户希望发送报价邮件给客户",
        selectedActionIds: ["action-001", "action-002"],
      },
      clientRequestId: "req-001",
    }
    expect(() => ExecutionProposalCreateRequestSchema.parse(valid)).not.toThrow()
  })

  it("CreateRequest 缺少 selectedActionIds 被拒绝", () => {
    const invalid = {
      answerId: "ans-001",
      conversationId: "conv-001",
      intent: {
        userIntentSummary: "用户希望发送报价邮件给客户",
      },
      clientRequestId: "req-001",
    }
    expect(() => ExecutionProposalCreateRequestSchema.parse(invalid)).toThrow()
  })
})

// ─── ExecutionProposalDispatchRequest ──────────────────────────────────

describe("ExecutionProposalDispatchRequest 校验", () => {
  it("合法 DispatchRequest 通过校验", () => {
    const valid = {
      clientRequestId: "req-001",
    }
    expect(() =>
      ExecutionProposalDispatchRequestSchema.parse(valid),
    ).not.toThrow()
  })

  it("DispatchRequest 拒绝多余字段（connectorId）", () => {
    const invalid = {
      clientRequestId: "req-001",
      connectorId: "conn-001",
    }
    expect(() =>
      ExecutionProposalDispatchRequestSchema.parse(invalid),
    ).toThrow()
  })

  it("DispatchRequest 拒绝多余字段（url）", () => {
    const invalid = {
      clientRequestId: "req-001",
      url: "https://example.com/webhook",
    }
    expect(() =>
      ExecutionProposalDispatchRequestSchema.parse(invalid),
    ).toThrow()
  })
})
