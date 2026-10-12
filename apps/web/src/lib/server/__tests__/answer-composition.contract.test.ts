/**
 * Answer Composition Contract Tests
 *
 * HermesClaw V3 第 1 批 J 节「Contract Tests」
 *
 * 覆盖：
 * - AnswerViewModelSchema 接受合法 completed response
 * - EvidenceRef 对 action_receipt 缺 receiptId 必须拒绝
 * - EvidenceRef 对 execution_event 缺 eventId 必须拒绝
 * - model_inference 被标为 verified 必须拒绝
 * - AnswerTable row 长度不等于 columns 长度（由 evaluator 标记 format invalid）
 * - governance 字段缺失必须拒绝
 * - 补充：workspace_file 缺 uri/sourceHash 拒绝
 * - 补充：evidenceIds 引用不存在的 evidence 拒绝
 */
import { describe, it, expect } from "vitest"
import {
  AnswerViewModelSchema,
  EvidenceRefSchema,
  AnswerCandidateSchema,
  AnswerStreamEventSchema,
  ANSWER_COMPOSITION_VERSION,
  type AnswerViewModel,
  type EvidenceRef,
} from "@orrix/agent-os/event-contracts"
import { evaluateAnswerCandidate } from "@/lib/server/answer-quality-evaluator"

// ============================================================
// 测试数据构造辅助
// ============================================================

function makeValidGovernance() {
  return {
    automationLevel: "L1" as const,
    riskLevel: "low" as const,
    approvalStatus: "not_required" as const,
    eventStreamStatus: "completed" as const,
    receiptCompleteness: "not_applicable" as const,
    auditTraceId: "trace-test-001",
  }
}

function makeValidQuality() {
  return {
    structureScore: 0.9,
    readabilityScore: 0.85,
    evidenceCoverageScore: 0.8,
    formatValid: true,
    fallbackApplied: false,
    issues: [],
  }
}

function makeValidEvidence(overrides: Partial<EvidenceRef> = {}): EvidenceRef {
  return {
    evidenceId: "ev-test-001",
    kind: "model_inference",
    label: "模型推断证据",
    verification: "inference",
    createdAt: "2026-07-14T00:00:00.000Z",
    ...overrides,
  }
}

function makeValidAnswerViewModel(
  overrides: Partial<AnswerViewModel> = {},
): AnswerViewModel {
  return {
    version: ANSWER_COMPOSITION_VERSION,
    answerId: "ans-test-001",
    conversationId: "conv-test-001",
    messageId: "msg-test-001",
    status: "completed",
    executiveSummary: ["这是一个测试回答的结论。"],
    sections: [
      {
        sectionId: "sec-001",
        heading: "测试章节",
        bodyMarkdown: "这是测试章节的正文内容。",
        importance: "primary",
        collapsible: false,
        defaultExpanded: true,
        evidenceIds: [],
      },
    ],
    tables: [],
    evidence: [],
    unverifiedClaims: [],
    governance: makeValidGovernance(),
    quality: makeValidQuality(),
    createdAt: "2026-07-14T00:00:00.000Z",
    completedAt: "2026-07-14T00:00:01.000Z",
    ...overrides,
  }
}

// ============================================================
// Contract Tests
// ============================================================

describe("AnswerViewModelSchema Contract", () => {
  it("合法 completed response 应通过校验", () => {
    const vm = makeValidAnswerViewModel()
    const result = AnswerViewModelSchema.safeParse(vm)
    expect(result.success).toBe(true)
  })

  it("合法 partial response（含降级）应通过校验", () => {
    const vm = makeValidAnswerViewModel({
      status: "partial",
      quality: {
        ...makeValidQuality(),
        fallbackApplied: true,
        formatValid: true,
        issues: ["降级输出"],
      },
    })
    const result = AnswerViewModelSchema.safeParse(vm)
    expect(result.success).toBe(true)
  })

  it("合法 blocked response 应通过校验", () => {
    const vm = makeValidAnswerViewModel({
      status: "blocked",
      governance: {
        ...makeValidGovernance(),
        approvalStatus: "blocked",
        eventStreamStatus: "not_started",
      },
    })
    const result = AnswerViewModelSchema.safeParse(vm)
    expect(result.success).toBe(true)
  })

  it("governance 字段缺失必须拒绝", () => {
    const vm = makeValidAnswerViewModel()
    const { governance, ...withoutGovernance } = vm
    void governance
    const result = AnswerViewModelSchema.safeParse(withoutGovernance)
    expect(result.success).toBe(false)
  })

  it("governance.auditTraceId 缺失必须拒绝", () => {
    const vm = makeValidAnswerViewModel({
      governance: {
        ...makeValidGovernance(),
        auditTraceId: "",
      },
    })
    const result = AnswerViewModelSchema.safeParse(vm)
    expect(result.success).toBe(false)
  })

  it("version 不匹配必须拒绝", () => {
    const vm = makeValidAnswerViewModel({
      version: "0.9.0" as never,
    })
    const result = AnswerViewModelSchema.safeParse(vm)
    expect(result.success).toBe(false)
  })

  it("executiveSummary 超过 5 条必须拒绝", () => {
    const vm = makeValidAnswerViewModel({
      executiveSummary: [
        "结论1",
        "结论2",
        "结论3",
        "结论4",
        "结论5",
        "结论6",
      ],
    })
    const result = AnswerViewModelSchema.safeParse(vm)
    expect(result.success).toBe(false)
  })

  it("sections 超过 20 个必须拒绝", () => {
    const sections = Array.from({ length: 21 }, (_, i) => ({
      sectionId: `sec-${i}`,
      heading: `章节${i}`,
      bodyMarkdown: "内容",
      importance: "primary" as const,
      collapsible: false,
      defaultExpanded: true,
      evidenceIds: [],
    }))
    const vm = makeValidAnswerViewModel({ sections })
    const result = AnswerViewModelSchema.safeParse(vm)
    expect(result.success).toBe(false)
  })
})

describe("EvidenceRefSchema Contract", () => {
  it("action_receipt 缺 receiptId 必须拒绝", () => {
    const ev = makeValidEvidence({
      evidenceId: "ev-receipt-001",
      kind: "action_receipt",
      label: "执行回执",
      verification: "verified",
      // 缺 receiptId
    })
    const result = EvidenceRefSchema.safeParse(ev)
    expect(result.success).toBe(false)
  })

  it("action_receipt 携带 receiptId 应通过", () => {
    const ev = makeValidEvidence({
      evidenceId: "ev-receipt-002",
      kind: "action_receipt",
      label: "执行回执",
      verification: "verified",
      receiptId: "rct-001",
    })
    const result = EvidenceRefSchema.safeParse(ev)
    expect(result.success).toBe(true)
  })

  it("execution_event 缺 eventId 必须拒绝", () => {
    const ev = makeValidEvidence({
      evidenceId: "ev-event-001",
      kind: "execution_event",
      label: "执行事件",
      verification: "verified",
      // 缺 eventId
    })
    const result = EvidenceRefSchema.safeParse(ev)
    expect(result.success).toBe(false)
  })

  it("execution_event 携带 eventId 应通过", () => {
    const ev = makeValidEvidence({
      evidenceId: "ev-event-002",
      kind: "execution_event",
      label: "执行事件",
      verification: "verified",
      eventId: "evt-001",
    })
    const result = EvidenceRefSchema.safeParse(ev)
    expect(result.success).toBe(true)
  })

  it("model_inference 被标为 verified 必须拒绝", () => {
    const ev = makeValidEvidence({
      evidenceId: "ev-inference-001",
      kind: "model_inference",
      label: "模型推断",
      verification: "verified", // 非法
    })
    const result = EvidenceRefSchema.safeParse(ev)
    expect(result.success).toBe(false)
  })

  it("model_inference 标为 inference 应通过", () => {
    const ev = makeValidEvidence({
      evidenceId: "ev-inference-002",
      kind: "model_inference",
      label: "模型推断",
      verification: "inference",
    })
    const result = EvidenceRefSchema.safeParse(ev)
    expect(result.success).toBe(true)
  })

  it("model_inference 标为 unverified 应通过", () => {
    const ev = makeValidEvidence({
      evidenceId: "ev-inference-003",
      kind: "model_inference",
      label: "模型推断",
      verification: "unverified",
    })
    const result = EvidenceRefSchema.safeParse(ev)
    expect(result.success).toBe(true)
  })

  it("workspace_file 缺 uri 和 sourceHash 必须拒绝", () => {
    const ev = makeValidEvidence({
      evidenceId: "ev-file-001",
      kind: "workspace_file",
      label: "工作区文件",
      verification: "verified",
      // 缺 uri 和 sourceHash
    })
    const result = EvidenceRefSchema.safeParse(ev)
    expect(result.success).toBe(false)
  })

  it("workspace_file 携带 uri 应通过", () => {
    const ev = makeValidEvidence({
      evidenceId: "ev-file-002",
      kind: "workspace_file",
      label: "工作区文件",
      verification: "verified",
      uri: "file:///workspace/test.ts",
    })
    const result = EvidenceRefSchema.safeParse(ev)
    expect(result.success).toBe(true)
  })

  it("workspace_file 携带 sourceHash 应通过", () => {
    const ev = makeValidEvidence({
      evidenceId: "ev-file-003",
      kind: "workspace_file",
      label: "工作区文件",
      verification: "verified",
      sourceHash: "sha256:abc123",
    })
    const result = EvidenceRefSchema.safeParse(ev)
    expect(result.success).toBe(true)
  })
})

describe("AnswerViewModel evidenceIds 引用完整性", () => {
  it("section 引用不存在的 evidenceId 必须拒绝", () => {
    const vm = makeValidAnswerViewModel({
      sections: [
        {
          sectionId: "sec-001",
          heading: "章节",
          bodyMarkdown: "内容",
          importance: "primary",
          collapsible: false,
          defaultExpanded: true,
          evidenceIds: ["ev-nonexistent"],
        },
      ],
      evidence: [],
    })
    const result = AnswerViewModelSchema.safeParse(vm)
    expect(result.success).toBe(false)
  })

  it("section 引用存在的 evidenceId 应通过", () => {
    const ev = makeValidEvidence({ evidenceId: "ev-exist-001" })
    const vm = makeValidAnswerViewModel({
      sections: [
        {
          sectionId: "sec-001",
          heading: "章节",
          bodyMarkdown: "内容",
          importance: "primary",
          collapsible: false,
          defaultExpanded: true,
          evidenceIds: ["ev-exist-001"],
        },
      ],
      evidence: [ev],
    })
    const result = AnswerViewModelSchema.safeParse(vm)
    expect(result.success).toBe(true)
  })
})

describe("AnswerCandidateSchema Contract", () => {
  it("合法候选应通过校验", () => {
    const candidate = {
      executiveSummary: ["结论"],
      sections: [
        {
          heading: "章节",
          bodyMarkdown: "内容",
          importance: "primary",
        },
      ],
    }
    const result = AnswerCandidateSchema.safeParse(candidate)
    expect(result.success).toBe(true)
  })

  it("executiveSummary 为空数组必须拒绝", () => {
    const candidate = {
      executiveSummary: [],
      sections: [
        {
          heading: "章节",
          bodyMarkdown: "内容",
          importance: "primary",
        },
      ],
    }
    const result = AnswerCandidateSchema.safeParse(candidate)
    expect(result.success).toBe(false)
  })

  it("sections 为空数组必须拒绝", () => {
    const candidate = {
      executiveSummary: ["结论"],
      sections: [],
    }
    const result = AnswerCandidateSchema.safeParse(candidate)
    expect(result.success).toBe(false)
  })

  it("sections 超过 8 个必须拒绝", () => {
    const candidate = {
      executiveSummary: ["结论"],
      sections: Array.from({ length: 9 }, () => ({
        heading: "章节",
        bodyMarkdown: "内容",
        importance: "primary",
      })),
    }
    const result = AnswerCandidateSchema.safeParse(candidate)
    expect(result.success).toBe(false)
  })
})

describe("AnswerTable 行列一致性（由 evaluator 标记 format invalid）", () => {
  it("row 长度不等于 columns 长度时 evaluator 应标记 issue", () => {
    const candidate = {
      executiveSummary: ["结论"],
      sections: [
        {
          heading: "章节",
          bodyMarkdown: "内容",
          importance: "primary" as const,
        },
      ],
      tables: [
        {
          title: "测试表",
          columns: ["列1", "列2", "列3"],
          rows: [
            ["值1", "值2"], // 列数不匹配
            ["值1", "值2", "值3"],
          ],
        },
      ],
      unverifiedClaims: [],
    }
    const report = evaluateAnswerCandidate(candidate, [], "standard", false)
    expect(report.issues.some((i) => i.includes("不一致"))).toBe(true)
  })

  it("row 长度等于 columns 长度时 evaluator 不应标记列数 issue", () => {
    const candidate = {
      executiveSummary: ["结论"],
      sections: [
        {
          heading: "章节",
          bodyMarkdown: "内容",
          importance: "primary" as const,
        },
      ],
      tables: [
        {
          title: "测试表",
          columns: ["列1", "列2"],
          rows: [["值1", "值2"]],
        },
      ],
      unverifiedClaims: [],
    }
    const report = evaluateAnswerCandidate(candidate, [], "standard", false)
    expect(report.issues.some((i) => i.includes("不一致"))).toBe(false)
  })
})

// ============================================================
// AnswerStreamEventSchema Contract（第 2 批新增）
// ============================================================

describe("AnswerStreamEventSchema Contract（第 2 批）", () => {
  it("answer.cancelled 合法事件应通过校验", () => {
    const event = {
      type: "answer.cancelled",
      answerId: "ans-001",
      traceId: "trace-001",
      reason: "客户端断开",
    }
    const result = AnswerStreamEventSchema.safeParse(event)
    expect(result.success).toBe(true)
  })

  it("answer.cancelled 缺 answerId 必须拒绝", () => {
    const event = {
      type: "answer.cancelled",
      traceId: "trace-001",
      reason: "客户端断开",
    }
    const result = AnswerStreamEventSchema.safeParse(event)
    expect(result.success).toBe(false)
  })

  it("answer.cancelled 缺 traceId 必须拒绝", () => {
    const event = {
      type: "answer.cancelled",
      answerId: "ans-001",
      reason: "客户端断开",
    }
    const result = AnswerStreamEventSchema.safeParse(event)
    expect(result.success).toBe(false)
  })

  it("answer.cancelled reason 超过 500 字符必须拒绝", () => {
    const event = {
      type: "answer.cancelled",
      answerId: "ans-001",
      traceId: "trace-001",
      reason: "a".repeat(501),
    }
    const result = AnswerStreamEventSchema.safeParse(event)
    expect(result.success).toBe(false)
  })

  it("answer.cancelled 空字符串 answerId 必须拒绝", () => {
    const event = {
      type: "answer.cancelled",
      answerId: "",
      traceId: "trace-001",
      reason: "取消",
    }
    const result = AnswerStreamEventSchema.safeParse(event)
    expect(result.success).toBe(false)
  })

  it("未知事件类型必须拒绝", () => {
    const event = {
      type: "answer.unknown",
      data: {},
    }
    const result = AnswerStreamEventSchema.safeParse(event)
    expect(result.success).toBe(false)
  })

  it("answer.completed 合法事件应通过校验", () => {
    const event = {
      type: "answer.completed",
      answer: makeValidAnswerViewModel(),
    }
    const result = AnswerStreamEventSchema.safeParse(event)
    expect(result.success).toBe(true)
  })

  it("answer.failed 合法事件应通过校验", () => {
    const event = {
      type: "answer.failed",
      error: {
        code: "ANSWER_COMPOSITION_FAILED",
        message: "回答生成失败",
        retryable: true,
      },
    }
    const result = AnswerStreamEventSchema.safeParse(event)
    expect(result.success).toBe(true)
  })
})
