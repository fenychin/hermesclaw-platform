/**
 * Invite Governance Contract Tests — Stage 1 P0
 *
 * 覆盖：
 *  - 5 个对象 schema parse 成功
 *  - 3 个 input schema parse 成功
 *  - WorkspaceKind / CampaignStatus / TokenStatus / OutboxStatus / BindingStatus enum 校验
 *  - normalizeEmail 工具函数
 *  - 11 个新增 AuditAction 常量唯一性 + 字面量值正确
 *  - 治理常量（threshold + approval type）
 *  - 关键安全边界：RedeemInviteTokenRequestSchema 仅允许 token 字段
 */

import { describe, it, expect } from "vitest"
import {
  WorkspaceKindSchema,
  InviteCampaignStatusSchema,
  InviteTokenStatusSchema,
  OnboardingOutboxStatusSchema,
  TesterBindingStatusSchema,
  BudgetKindSchema,
  TesterRoleSchema,
  BudgetPolicySchema,
  InviteCampaignSchema,
  InviteTokenSchema,
  TesterWorkspaceBindingSchema,
  InviteOnboardingOutboxSchema,
  CreateBudgetPolicyRequestSchema,
  CreateInviteCampaignRequestSchema,
  RedeemInviteTokenRequestSchema,
  RedeemInviteTokenResponseSchema,
  CreateInviteCampaignResponseSchema,
  normalizeEmail,
  emailFingerprintPrefix,
} from "../invite"
import {
  INVITE_CAMPAIGN_OWNER_APPROVAL_EMAIL_THRESHOLD,
  INVITE_CAMPAIGN_CREATE_APPROVAL_TYPE,
  OUTBOX_DISPATCHING_LEASE_TIMEOUT_MS,
  OUTBOX_RETRY_BACKOFF_MS,
  OUTBOX_MAX_ATTEMPTS,
  OUTBOX_CRON_BATCH_LIMIT,
  ONBOARDING_RUN_TERMINAL_TIMEOUT_MS,
} from "../governance-constants"
import { AuditAction } from "../audit-action"

const sha256Hex = (s: string): string => {
  // 测试用伪 sha256（不依赖 crypto；真实环境由 server 端计算）
  let h = 0
  for (let i = 0; i < s.length; i++) {
    h = (h * 31 + s.charCodeAt(i)) >>> 0
  }
  return h.toString(16).padStart(64, "0")
}

describe("WorkspaceKind enum", () => {
  it("accepts STANDARD and TESTER", () => {
    expect(WorkspaceKindSchema.parse("STANDARD")).toBe("STANDARD")
    expect(WorkspaceKindSchema.parse("TESTER")).toBe("TESTER")
  })
  it("rejects lowercase", () => {
    expect(() => WorkspaceKindSchema.parse("standard")).toThrow()
    expect(() => WorkspaceKindSchema.parse("tester")).toThrow()
  })
})

describe("Status enums (state machine)", () => {
  it("InviteCampaignStatus: 6 states", () => {
    const valid = [
      "DRAFT",
      "PENDING_APPROVAL",
      "ACTIVE",
      "REJECTED",
      "EXPIRED",
      "CLOSED",
    ]
    valid.forEach((v) => expect(InviteCampaignStatusSchema.parse(v)).toBe(v))
    expect(() => InviteCampaignStatusSchema.parse("INVALID")).toThrow()
  })
  it("InviteTokenStatus: 4 states", () => {
    const valid = ["ISSUED", "REDEEMED", "EXPIRED", "REVOKED"]
    valid.forEach((v) => expect(InviteTokenStatusSchema.parse(v)).toBe(v))
    expect(() => InviteTokenStatusSchema.parse("USED")).toThrow()
  })
  it("OnboardingOutboxStatus: 5 states (含 DISPATCHING 抢占态)", () => {
    const valid = [
      "PENDING",
      "DISPATCHING",
      "DISPATCHED",
      "COMPLETED",
      "FAILED",
    ]
    valid.forEach((v) => expect(OnboardingOutboxStatusSchema.parse(v)).toBe(v))
    expect(() => OnboardingOutboxStatusSchema.parse("RUNNING")).toThrow()
  })
  it("TesterBindingStatus: 2 states", () => {
    expect(TesterBindingStatusSchema.parse("ACTIVE")).toBe("ACTIVE")
    expect(TesterBindingStatusSchema.parse("REVOKED")).toBe("REVOKED")
    expect(() => TesterBindingStatusSchema.parse("PENDING")).toThrow()
  })
  it("BudgetKind: 3 kinds", () => {
    const valid = ["task", "real_llm_call", "connector_call"]
    valid.forEach((v) => expect(BudgetKindSchema.parse(v)).toBe(v))
    expect(() => BudgetKindSchema.parse("llm")).toThrow()
  })
  it("TesterRole: 4 roles (无 TRIAL)", () => {
    const valid = ["VIEWER", "MEMBER", "ADMIN", "OWNER"]
    valid.forEach((v) => expect(TesterRoleSchema.parse(v)).toBe(v))
    expect(() => TesterRoleSchema.parse("TRIAL")).toThrow()
  })
})

describe("normalizeEmail", () => {
  it("trim + toLowerCase", () => {
    expect(normalizeEmail("  Foo@Bar.COM ")).toBe("foo@bar.com")
    expect(normalizeEmail("ALICE@EXAMPLE.COM")).toBe("alice@example.com")
  })
  it("idempotent", () => {
    const a = normalizeEmail("Test@X.com")
    const b = normalizeEmail(a)
    expect(a).toBe(b)
  })
})

describe("emailFingerprintPrefix", () => {
  it("returns sha256: prefix", () => {
    expect(emailFingerprintPrefix()).toBe("sha256:")
  })
})

describe("BudgetPolicySchema", () => {
  const valid = {
    policyId: "bp-1",
    workspaceId: "ws-admin",
    dailyTaskQuota: 50,
    dailyRealLlmCallQuota: 10,
    connectorCallQuota: 20,
    llmNodeWhitelist: [],
    isDefault: true,
    createdBy: "u-1",
    createdAt: "2026-07-10T00:00:00Z",
  }
  it("parses a valid record", () => {
    const r = BudgetPolicySchema.parse(valid)
    expect(r.policyId).toBe("bp-1")
    expect(r.isDefault).toBe(true)
  })
  it("rejects negative quota", () => {
    expect(() => BudgetPolicySchema.parse({ ...valid, dailyTaskQuota: -1 })).toThrow()
  })
  it("isDefault defaults to false", () => {
    const { isDefault, ...rest } = valid
    const r = BudgetPolicySchema.parse(rest)
    expect(r.isDefault).toBe(false)
  })
})

describe("InviteCampaignSchema", () => {
  const valid = {
    campaignId: "ic-1",
    workspaceId: "ws-admin",
    name: "v3.44-p0",
    targetScenarioIds: ["onboarding-greeting"],
    budgetPolicyId: "bp-1",
    workspaceTemplateId: null,
    emailRecipients: ["a@x.com"],
    expiresAt: "2026-08-01T00:00:00Z",
    createdBy: "u-1",
    status: "ACTIVE" as const,
    createdAt: "2026-07-10T00:00:00Z",
  }
  it("parses a valid record", () => {
    expect(() => InviteCampaignSchema.parse(valid)).not.toThrow()
  })
  it("rejects empty targetScenarioIds", () => {
    expect(() =>
      InviteCampaignSchema.parse({ ...valid, targetScenarioIds: [] }),
    ).toThrow()
  })
  it("rejects empty name", () => {
    expect(() => InviteCampaignSchema.parse({ ...valid, name: "" })).toThrow()
  })
  it("rejects invalid email", () => {
    expect(() =>
      InviteCampaignSchema.parse({
        ...valid,
        emailRecipients: ["not-email"],
      }),
    ).toThrow()
  })
})

describe("InviteTokenSchema", () => {
  const valid = {
    tokenId: "it-1",
    campaignId: "ic-1",
    email: "foo@bar.com",
    emailFingerprint: sha256Hex("foo@bar.com"),
    tokenHash: sha256Hex("raw-token-value"),
    expiresAt: "2026-08-01T00:00:00Z",
    singleUse: true,
    status: "ISSUED" as const,
    redeemedAt: null,
    redeemedByUserId: null,
    revokedAt: null,
    createdAt: "2026-07-10T00:00:00Z",
  }
  it("parses a valid record", () => {
    expect(() => InviteTokenSchema.parse(valid)).not.toThrow()
  })
  it("emailFingerprint min length 64", () => {
    expect(() =>
      InviteTokenSchema.parse({ ...valid, emailFingerprint: "abc" }),
    ).toThrow()
  })
  it("tokenHash min length 64", () => {
    expect(() =>
      InviteTokenSchema.parse({ ...valid, tokenHash: "abc" }),
    ).toThrow()
  })
})

describe("TesterWorkspaceBindingSchema", () => {
  const valid = {
    bindingId: "b-1",
    userId: "u-1",
    workspaceId: "ws-tester-1",
    campaignId: "ic-1",
    role: "MEMBER" as const,
    status: "ACTIVE" as const,
    boundAt: "2026-07-10T00:00:00Z",
    revokedAt: null,
  }
  it("parses default role MEMBER", () => {
    const { role, ...rest } = valid
    const r = TesterWorkspaceBindingSchema.parse(rest)
    expect(r.role).toBe("MEMBER")
  })
  it("role must be one of VIEWER/MEMBER/ADMIN/OWNER", () => {
    expect(() =>
      TesterWorkspaceBindingSchema.parse({ ...valid, role: "TRIAL" }),
    ).toThrow()
  })
})

describe("InviteOnboardingOutboxSchema", () => {
  const valid = {
    outboxId: "ob-1",
    workspaceId: "ws-tester-1",
    userId: "u-1",
    campaignId: "ic-1",
    tokenId: "it-1",
    taskId: "task-1",
    workflowRunId: null,
    status: "PENDING" as const,
    attemptCount: 0,
    claimedAt: null,
    claimedBy: null,
    dispatchedAt: null,
    completedAt: null,
    nextRetryAt: null,
    failureReason: null,
    createdAt: "2026-07-10T00:00:00Z",
  }
  it("parses initial PENDING state", () => {
    expect(() => InviteOnboardingOutboxSchema.parse(valid)).not.toThrow()
  })
  it("attemptCount defaults to 0", () => {
    const { attemptCount, ...rest } = valid
    const r = InviteOnboardingOutboxSchema.parse(rest)
    expect(r.attemptCount).toBe(0)
  })
  it("workflowRunId nullable until dispatch", () => {
    const r = InviteOnboardingOutboxSchema.parse({
      ...valid,
      workflowRunId: "run-1",
      status: "DISPATCHED",
    })
    expect(r.workflowRunId).toBe("run-1")
    expect(r.status).toBe("DISPATCHED")
  })
})

describe("Input action schemas", () => {
  describe("CreateBudgetPolicyRequestSchema", () => {
    it("accepts minimal valid", () => {
      expect(() =>
        CreateBudgetPolicyRequestSchema.parse({
          dailyTaskQuota: 0,
          dailyRealLlmCallQuota: 0,
          connectorCallQuota: 0,
        }),
      ).not.toThrow()
    })
    it("isDefault defaults false", () => {
      const r = CreateBudgetPolicyRequestSchema.parse({
        dailyTaskQuota: 1,
        dailyRealLlmCallQuota: 1,
        connectorCallQuota: 1,
      })
      expect(r.isDefault).toBe(false)
    })
    it("rejects negative quota", () => {
      expect(() =>
        CreateBudgetPolicyRequestSchema.parse({
          dailyTaskQuota: -1,
          dailyRealLlmCallQuota: 0,
          connectorCallQuota: 0,
        }),
      ).toThrow()
    })
  })

  describe("CreateInviteCampaignRequestSchema", () => {
    it("accepts valid with emailRecipients default []", () => {
      const r = CreateInviteCampaignRequestSchema.parse({
        name: "x",
        targetScenarioIds: ["a"],
        budgetPolicyId: "bp-1",
        expiresAt: "2026-08-01T00:00:00Z",
      })
      expect(r.emailRecipients).toEqual([])
    })
    it("rejects name too long", () => {
      expect(() =>
        CreateInviteCampaignRequestSchema.parse({
          name: "x".repeat(121),
          targetScenarioIds: ["a"],
          budgetPolicyId: "bp-1",
          expiresAt: "2026-08-01T00:00:00Z",
        }),
      ).toThrow()
    })
  })

  describe("RedeemInviteTokenRequestSchema (security critical, .strict mode)", () => {
    it("accepts { token } only", () => {
      expect(() =>
        RedeemInviteTokenRequestSchema.parse({ token: "raw-token-1234567890" }),
      ).not.toThrow()
    })
    it("rejects empty token", () => {
      expect(() =>
        RedeemInviteTokenRequestSchema.parse({ token: "" }),
      ).toThrow()
    })
    it("rejects too-short token", () => {
      expect(() =>
        RedeemInviteTokenRequestSchema.parse({ token: "short" }),
      ).toThrow()
    })
    it(".strict() 拒绝额外字段（email / userId / workspaceId）", () => {
      // .strict() 强制：任何 { token, email, ... } 多字段请求会被 ZodError 拒绝
      // 与默认 .object() 的 strip 行为不同
      expect(() =>
        RedeemInviteTokenRequestSchema.parse({
          token: "raw-token-1234567890",
          email: "evil@x.com",
        }),
      ).toThrow()
      expect(() =>
        RedeemInviteTokenRequestSchema.parse({
          token: "raw-token-1234567890",
          userId: "evil-id",
          workspaceId: "evil-ws",
        }),
      ).toThrow()
    })
  })
})

describe("Response schemas", () => {
  it("RedeemInviteTokenResponseSchema", () => {
    expect(() =>
      RedeemInviteTokenResponseSchema.parse({
        workspaceId: "ws-1",
        bindingId: "b-1",
        onboardingTaskId: "task-1",
        role: "MEMBER",
      }),
    ).not.toThrow()
  })
  it("CreateInviteCampaignResponseSchema: low-risk path", () => {
    expect(() =>
      CreateInviteCampaignResponseSchema.parse({
        campaignId: "ic-1",
        status: "ACTIVE",
        inviteTokens: [
          {
            tokenId: "it-1",
            emailFingerprint: sha256Hex("foo@bar.com"),
            redeemUrl: "http://x/invite/redeem?token=abc",
          },
        ],
      }),
    ).not.toThrow()
  })
  it("CreateInviteCampaignResponseSchema: high-risk path", () => {
    expect(() =>
      CreateInviteCampaignResponseSchema.parse({
        campaignId: "ic-1",
        status: "PENDING_APPROVAL",
        approvalCheckpointId: "acp-1",
        inviteTokens: [],
        tokenDeliveryStatus: "TOKEN_DELIVERY_NOT_AVAILABLE_IN_P0",
      }),
    ).not.toThrow()
  })
})

describe("Governance constants", () => {
  it("INVITE_CAMPAIGN_OWNER_APPROVAL_EMAIL_THRESHOLD = 10", () => {
    expect(INVITE_CAMPAIGN_OWNER_APPROVAL_EMAIL_THRESHOLD).toBe(10)
  })
  it("INVITE_CAMPAIGN_CREATE_APPROVAL_TYPE 稳定字符串", () => {
    expect(INVITE_CAMPAIGN_CREATE_APPROVAL_TYPE).toBe("invite.campaign.create")
  })
  it("Outbox 常量合理范围", () => {
    expect(OUTBOX_DISPATCHING_LEASE_TIMEOUT_MS).toBe(60_000)
    expect(OUTBOX_RETRY_BACKOFF_MS).toBe(30_000)
    expect(OUTBOX_MAX_ATTEMPTS).toBe(3)
    expect(OUTBOX_CRON_BATCH_LIMIT).toBe(10)
    expect(ONBOARDING_RUN_TERMINAL_TIMEOUT_MS).toBe(300_000)
  })
})

describe("11 个新增 AuditAction 常量", () => {
  const newActions = [
    AuditAction.BUDGET_POLICY_CREATE,
    AuditAction.INVITE_CAMPAIGN_CREATE,
    AuditAction.INVITE_CAMPAIGN_ACTIVATE,
    AuditAction.INVITE_CAMPAIGN_CLOSE,
    AuditAction.INVITE_TOKEN_ISSUE,
    AuditAction.INVITE_TOKEN_REDEEM,
    AuditAction.INVITE_TOKEN_REVOKE,
    AuditAction.INVITE_TOKEN_EXPIRED,
    AuditAction.TESTER_WORKSPACE_CREATE,
    AuditAction.TESTER_BINDING_CREATE,
    AuditAction.BUDGET_CHECK_DEGRADED,
  ]
  it("数量 = 11", () => {
    expect(newActions.length).toBe(11)
  })
  it("字面量值正确", () => {
    expect(AuditAction.BUDGET_POLICY_CREATE).toBe("budget.policy.create")
    expect(AuditAction.INVITE_CAMPAIGN_CREATE).toBe("invite.campaign.create")
    expect(AuditAction.INVITE_CAMPAIGN_ACTIVATE).toBe("invite.campaign.activate")
    expect(AuditAction.INVITE_CAMPAIGN_CLOSE).toBe("invite.campaign.close")
    expect(AuditAction.INVITE_TOKEN_ISSUE).toBe("invite.token.issue")
    expect(AuditAction.INVITE_TOKEN_REDEEM).toBe("invite.token.redeem")
    expect(AuditAction.INVITE_TOKEN_REVOKE).toBe("invite.token.revoke")
    expect(AuditAction.INVITE_TOKEN_EXPIRED).toBe("invite.token.expired")
    expect(AuditAction.TESTER_WORKSPACE_CREATE).toBe("tester.workspace.create")
    expect(AuditAction.TESTER_BINDING_CREATE).toBe("tester.binding.create")
    expect(AuditAction.BUDGET_CHECK_DEGRADED).toBe("budget.check.degraded")
  })
  it("所有字面量值唯一", () => {
    const values = newActions.map((a) => a as string)
    expect(new Set(values).size).toBe(values.length)
  })
  it("INVITE_CAMPAIGN_CREATE_APPROVAL_TYPE === AuditAction.INVITE_CAMPAIGN_CREATE 字面量", () => {
    // approval checkpoint inputSnapshot.type 与 audit action 字面量保持一致
    expect(INVITE_CAMPAIGN_CREATE_APPROVAL_TYPE).toBe(AuditAction.INVITE_CAMPAIGN_CREATE)
  })
})