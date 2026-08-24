// @vitest-environment jsdom
/**
 * ExecutionProposal 共享工具函数测试
 *
 * HermesClaw V3 第 4 批-4.3 新增。
 * 覆盖规范 N1（Component Tests）+ N5（Security Tests）。
 *
 * 合同约束：
 * - 状态文案严格映射，禁止自创（approved 不得显示"已执行"，queued 不得显示"已完成"）
 * - cancelled 不得显示"已撤销"
 * - 颜色不是唯一状态表达方式（文案必须可用）
 * - sanitizeEventPayload 必须递归移除 authorization/cookie/token/secret/password/apiKey/credential
 */
import { describe, it, expect } from "vitest"
import {
  getProposalStatusLabel,
  getProposalStatusTone,
  getReceiptCompletenessLabel,
  getReceiptCompletenessTone,
  getRiskLevelLabel,
  getRiskLevelTone,
  getAutomationLevelLabel,
  getApprovalStatusLabel,
  getApprovalStatusTone,
  isAlertStatus,
  isLiveStatus,
  truncateProposalId,
  sanitizeEventPayload,
} from "../execution-proposal-utils"
import type {
  ExecutionProposalStatus,
  ExecutionProposalProjection,
} from "@orrix/agent-os/event-contracts"

// ─── 辅助函数：构造合法 ExecutionProposalProjection ─────────────────

function makeProposal(
  overrides: Partial<ExecutionProposalProjection> = {},
): ExecutionProposalProjection {
  return {
    proposalId: "prop-test-001",
    title: "测试执行提案",
    status: "draft",
    automationLevel: "L1",
    riskLevel: "low",
    approvalStatus: "not_required",
    requiresHumanApproval: false,
    receiptCompleteness: "not_applicable",
    updatedAt: "2026-07-14T00:00:00+08:00",
    ...overrides,
  }
}

describe("execution-proposal-utils — 严格状态文案", () => {
  it("getProposalStatusLabel 返回所有 14 个状态的严格文案", () => {
    const cases: Array<[ExecutionProposalStatus, string]> = [
      ["draft", "待确认的执行计划，未执行"],
      ["blocked", "已阻断，未执行"],
      ["approval_required", "等待人工审批，未执行"],
      ["approved", "已获批准，等待受控发起"],
      ["queued", "已进入执行队列"],
      ["dispatching", "ORRIX Core 正在提交执行请求"],
      ["running", "ORRIX Edge 正在执行"],
      ["partial", "部分完成，需查看失败与回执"],
      ["completed", "已完成，已附执行摘要"],
      ["failed", "执行失败，可能已有部分副作用"],
      ["cancelled", "已取消，不保证已撤销既有副作用"],
      ["rollback_required", "需要受控回滚"],
      ["rolled_back", "回滚已完成，必须有真实 summary"],
      ["status_pending_confirmation", "执行状态待确认"],
    ]

    expect(cases).toHaveLength(14)

    for (const [status, expected] of cases) {
      expect(getProposalStatusLabel(status)).toBe(expected)
    }
  })

  it("approved 不显示「已执行」", () => {
    const label = getProposalStatusLabel("approved")
    expect(label).not.toContain("已执行")
    expect(label).toContain("已获批准")
  })

  it("queued 不显示「已完成」", () => {
    const label = getProposalStatusLabel("queued")
    expect(label).not.toContain("已完成")
    expect(label).toContain("已进入执行队列")
  })

  it("cancelled 不显示「已撤销」", () => {
    const label = getProposalStatusLabel("cancelled")
    // cancelled 不得作为整体状态文案显示为「已撤销」（误导：暗示已撤销既有副作用）
    expect(label).not.toBe("已撤销")
    expect(label).toContain("已取消")
  })

  it("partial 不使用成功状态文案", () => {
    const label = getProposalStatusLabel("partial")
    expect(label).not.toContain("已完成")
    expect(label).not.toContain("成功")
    expect(label).toContain("部分完成")
  })

  it("未知状态降级为「执行状态待确认」", () => {
    expect(getProposalStatusLabel("unknown" as ExecutionProposalStatus)).toBe(
      "执行状态待确认",
    )
  })
})

describe("execution-proposal-utils — tone 映射", () => {
  it("getProposalStatusTone 返回正确 tone", () => {
    const cases: Array<[ExecutionProposalStatus, string]> = [
      ["completed", "success"],
      ["rolled_back", "success"],
      ["partial", "warning"],
      ["approval_required", "warning"],
      ["queued", "warning"],
      ["dispatching", "warning"],
      ["running", "warning"],
      ["status_pending_confirmation", "warning"],
      ["failed", "danger"],
      ["blocked", "danger"],
      ["rollback_required", "danger"],
      ["cancelled", "danger"],
      ["draft", "neutral"],
      ["approved", "neutral"],
    ]

    expect(cases).toHaveLength(14)

    for (const [status, expected] of cases) {
      expect(getProposalStatusTone(status)).toBe(expected)
    }
  })

  it("未知状态 tone 降级为 warning", () => {
    expect(getProposalStatusTone("unknown" as ExecutionProposalStatus)).toBe(
      "warning",
    )
  })
})

describe("execution-proposal-utils — alert/live 标记", () => {
  it("blocked/failed/rollback_required 使用 role=alert", () => {
    expect(isAlertStatus("blocked")).toBe(true)
    expect(isAlertStatus("failed")).toBe(true)
    expect(isAlertStatus("rollback_required")).toBe(true)
  })

  it("其他状态不使用 role=alert", () => {
    expect(isAlertStatus("draft")).toBe(false)
    expect(isAlertStatus("completed")).toBe(false)
    expect(isAlertStatus("running")).toBe(false)
    expect(isAlertStatus("cancelled")).toBe(false)
  })

  it("running/dispatching/queued/status_pending_confirmation 使用 aria-live=polite", () => {
    expect(isLiveStatus("running")).toBe(true)
    expect(isLiveStatus("dispatching")).toBe(true)
    expect(isLiveStatus("queued")).toBe(true)
    expect(isLiveStatus("status_pending_confirmation")).toBe(true)
  })

  it("其他状态不使用 aria-live", () => {
    expect(isLiveStatus("draft")).toBe(false)
    expect(isLiveStatus("completed")).toBe(false)
    expect(isLiveStatus("failed")).toBe(false)
  })
})

describe("execution-proposal-utils — 回执完整度文案", () => {
  it("getReceiptCompletenessLabel 返回正确文案", () => {
    expect(getReceiptCompletenessLabel("complete")).toBe("回执完整")
    expect(getReceiptCompletenessLabel("partial")).toBe("回执部分完整")
    expect(getReceiptCompletenessLabel("none")).toBe("回执缺失")
    expect(getReceiptCompletenessLabel("not_applicable")).toBe("回执不适用")
    expect(getReceiptCompletenessLabel("pending_confirmation")).toBe("回执待确认")
  })

  it("receiptCompleteness=none 不显示「回执完整」", () => {
    const label = getReceiptCompletenessLabel("none")
    expect(label).not.toContain("回执完整")
  })

  it("receiptCompleteness=partial 不显示「回执完整」", () => {
    const label = getReceiptCompletenessLabel("partial")
    expect(label).not.toContain("回执完整")
  })

  it("receiptCompleteness=not_applicable 不显示「100% 完整」", () => {
    const label = getReceiptCompletenessLabel("not_applicable")
    expect(label).not.toContain("100%")
  })

  it("getReceiptCompletenessTone 返回正确 tone", () => {
    expect(getReceiptCompletenessTone("complete")).toBe("success")
    expect(getReceiptCompletenessTone("partial")).toBe("warning")
    expect(getReceiptCompletenessTone("pending_confirmation")).toBe("warning")
    expect(getReceiptCompletenessTone("none")).toBe("danger")
    expect(getReceiptCompletenessTone("not_applicable")).toBe("neutral")
  })
})

describe("execution-proposal-utils — 风险等级文案", () => {
  it("getRiskLevelLabel 返回正确文案", () => {
    expect(getRiskLevelLabel("low")).toBe("低风险")
    expect(getRiskLevelLabel("medium")).toBe("中风险")
    expect(getRiskLevelLabel("high")).toBe("高风险")
    expect(getRiskLevelLabel("critical")).toBe("严重风险")
  })

  it("getRiskLevelTone 返回正确 tone", () => {
    expect(getRiskLevelTone("low")).toBe("success")
    expect(getRiskLevelTone("medium")).toBe("warning")
    expect(getRiskLevelTone("high")).toBe("danger")
    expect(getRiskLevelTone("critical")).toBe("danger")
  })
})

describe("execution-proposal-utils — 自动化等级文案", () => {
  it("getAutomationLevelLabel 返回正确文案", () => {
    expect(getAutomationLevelLabel("L1")).toBe("L1 · 自动执行")
    expect(getAutomationLevelLabel("L2")).toBe("L2 · 自动执行（含记录）")
    expect(getAutomationLevelLabel("L3")).toBe("L3 · 需人工审批")
    expect(getAutomationLevelLabel("L4")).toBe("L4 · 需人工执行")
  })
})

describe("execution-proposal-utils — 审批状态文案", () => {
  it("getApprovalStatusLabel 返回正确文案", () => {
    expect(getApprovalStatusLabel("not_required")).toBe("无需审批")
    expect(getApprovalStatusLabel("pending")).toBe("等待人工审批")
    expect(getApprovalStatusLabel("approved")).toBe("已获批准")
    expect(getApprovalStatusLabel("rejected")).toBe("已拒绝")
    expect(getApprovalStatusLabel("expired")).toBe("审批已过期")
    expect(getApprovalStatusLabel("blocked")).toBe("未执行，已阻断")
  })

  it("getApprovalStatusTone 返回正确 tone", () => {
    expect(getApprovalStatusTone("not_required")).toBe("success")
    expect(getApprovalStatusTone("approved")).toBe("success")
    expect(getApprovalStatusTone("pending")).toBe("warning")
    expect(getApprovalStatusTone("rejected")).toBe("danger")
    expect(getApprovalStatusTone("expired")).toBe("danger")
    expect(getApprovalStatusTone("blocked")).toBe("danger")
  })
})

describe("execution-proposal-utils — ID 截断", () => {
  it("truncateProposalId 长 ID 截断为 prefix…suffix", () => {
    const id = "prop-abcdef1234567890-xyz"
    const truncated = truncateProposalId(id, 8, 4)
    expect(truncated).toBe("prop-abc…-xyz")
  })

  it("truncateProposalId 短 ID 原样返回", () => {
    const id = "prop-001"
    expect(truncateProposalId(id)).toBe(id)
  })

  it("truncateProposalId 空 ID 原样返回", () => {
    expect(truncateProposalId("")).toBe("")
  })
})

// ─── N5: Security Tests — sanitizeEventPayload ────────────────────

describe("execution-proposal-utils — N5 sanitizeEventPayload 脱敏", () => {
  it("移除 authorization 字段", () => {
    const payload = { authorization: "Bearer abc123", other: "ok" }
    const sanitized = sanitizeEventPayload(payload) as Record<string, unknown>
    expect(sanitized.authorization).toBe("[REDACTED]")
    expect(sanitized.other).toBe("ok")
  })

  it("移除 cookie 字段", () => {
    const payload = { cookie: "session=xyz", other: "ok" }
    const sanitized = sanitizeEventPayload(payload) as Record<string, unknown>
    expect(sanitized.cookie).toBe("[REDACTED]")
  })

  it("移除 token 字段", () => {
    const payload = { token: "abc123", other: "ok" }
    const sanitized = sanitizeEventPayload(payload) as Record<string, unknown>
    expect(sanitized.token).toBe("[REDACTED]")
  })

  it("移除 secret 字段", () => {
    const payload = { secret: "abc123", other: "ok" }
    const sanitized = sanitizeEventPayload(payload) as Record<string, unknown>
    expect(sanitized.secret).toBe("[REDACTED]")
  })

  it("移除 password 字段", () => {
    const payload = { password: "p@ssw0rd", other: "ok" }
    const sanitized = sanitizeEventPayload(payload) as Record<string, unknown>
    expect(sanitized.password).toBe("[REDACTED]")
  })

  it("移除 apiKey 字段", () => {
    const payload = { apiKey: "key-abc123", other: "ok" }
    const sanitized = sanitizeEventPayload(payload) as Record<string, unknown>
    expect(sanitized.apiKey).toBe("[REDACTED]")
  })

  it("移除 api_key 字段（snake_case）", () => {
    const payload = { api_key: "key-abc123", other: "ok" }
    const sanitized = sanitizeEventPayload(payload) as Record<string, unknown>
    expect(sanitized.api_key).toBe("[REDACTED]")
  })

  it("移除 credential 字段", () => {
    const payload = { credential: "user:pass", other: "ok" }
    const sanitized = sanitizeEventPayload(payload) as Record<string, unknown>
    expect(sanitized.credential).toBe("[REDACTED]")
  })

  it("大小写不敏感匹配敏感键", () => {
    const payload = {
      Authorization: "Bearer ABC",
      TOKEN: "xyz",
      apiKey: "k",
      Cookie: "c",
    }
    const sanitized = sanitizeEventPayload(payload) as Record<string, unknown>
    expect(sanitized.Authorization).toBe("[REDACTED]")
    expect(sanitized.TOKEN).toBe("[REDACTED]")
    expect(sanitized.apiKey).toBe("[REDACTED]")
    expect(sanitized.Cookie).toBe("[REDACTED]")
  })

  it("递归脱敏嵌套对象", () => {
    const payload = {
      outer: {
        authorization: "Bearer nested",
        safe: "ok",
        inner: {
          token: "deep-token",
        },
      },
    }
    const sanitized = sanitizeEventPayload(payload) as Record<string, unknown>
    const outer = sanitized.outer as Record<string, unknown>
    expect(outer.authorization).toBe("[REDACTED]")
    expect(outer.safe).toBe("ok")
    const inner = outer.inner as Record<string, unknown>
    expect(inner.token).toBe("[REDACTED]")
  })

  it("递归脱敏数组中的对象", () => {
    const payload = [
      { authorization: "Bearer 1" },
      { token: "t2" },
      { safe: "ok" },
    ]
    const sanitized = sanitizeEventPayload(payload) as Array<
      Record<string, unknown>
    >
    expect(sanitized[0].authorization).toBe("[REDACTED]")
    expect(sanitized[1].token).toBe("[REDACTED]")
    expect(sanitized[2].safe).toBe("ok")
  })

  it("不修改入参（返回深拷贝）", () => {
    const payload = { authorization: "Bearer original", other: "ok" }
    const sanitized = sanitizeEventPayload(payload) as Record<string, unknown>
    expect(payload.authorization).toBe("Bearer original")
    expect(sanitized.authorization).toBe("[REDACTED]")
  })

  it("null/undefined 原样返回", () => {
    expect(sanitizeEventPayload(null)).toBeNull()
    expect(sanitizeEventPayload(undefined)).toBeUndefined()
  })

  it("原始值（字符串/数字/布尔）原样返回", () => {
    expect(sanitizeEventPayload("hello")).toBe("hello")
    expect(sanitizeEventPayload(42)).toBe(42)
    expect(sanitizeEventPayload(true)).toBe(true)
  })

  it("非敏感字段保持原值", () => {
    const payload = {
      proposalId: "prop-001",
      title: "测试提案",
      steps: 3,
      riskLevel: "low",
    }
    const sanitized = sanitizeEventPayload(payload) as Record<string, unknown>
    expect(sanitized.proposalId).toBe("prop-001")
    expect(sanitized.title).toBe("测试提案")
    expect(sanitized.steps).toBe(3)
    expect(sanitized.riskLevel).toBe("low")
  })
})

describe("execution-proposal-utils — makeProposal 辅助函数", () => {
  it("makeProposal 默认生成合法 projection", () => {
    const proposal = makeProposal()
    expect(proposal.proposalId).toBe("prop-test-001")
    expect(proposal.status).toBe("draft")
    expect(proposal.automationLevel).toBe("L1")
    expect(proposal.riskLevel).toBe("low")
    expect(proposal.approvalStatus).toBe("not_required")
    expect(proposal.requiresHumanApproval).toBe(false)
    expect(proposal.receiptCompleteness).toBe("not_applicable")
  })

  it("makeProposal 支持覆盖字段", () => {
    const proposal = makeProposal({ status: "completed" })
    expect(proposal.status).toBe("completed")
    expect(proposal.proposalId).toBe("prop-test-001")
  })
})
