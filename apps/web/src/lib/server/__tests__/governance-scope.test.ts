// @vitest-environment node
/**
 * governance-scope（治理作用域解析）单元测试
 *
 * 2026-09-05 P0（docs/invite-governance-closure-hardening.md A2/A3）：
 * 审批型邀约的 Campaign/BudgetPolicy 位于被邀人 TESTER workspace，治理跨租户
 * 读取与配额重绑必须满足：
 *   1. 对象属调用方 workspace → 允许（普通 OWNER/ADMIN 语义不变）
 *   2. 对象跨租户且调用方为全局管理员、目标 ws kind=TESTER → 允许
 *   3. 目标 ws kind=STANDARD（任意组织数据）→ 禁止，防止治理通道被用作越权读取
 *   4. 对象不存在 → not_found
 */

import { describe, it, expect, beforeEach, vi } from "vitest"

const mockStore = vi.hoisted(() => ({
  policies: new Map<string, { policyId: string; workspaceId: string }>(),
  workspaces: new Map<string, { id: string; kind: "TESTER" | "STANDARD" }>(),
  campaigns: new Map<
    string,
    { campaignId: string; workspaceId: string; budgetPolicyId: string }
  >(),
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    budgetPolicy: {
      findUnique: vi.fn((args: { where: { policyId: string } }) =>
        mockStore.policies.get(args.where.policyId) ?? null,
      ),
    },
    workspace: {
      findUnique: vi.fn((args: { where: { id: string } }) =>
        mockStore.workspaces.get(args.where.id) ?? null,
      ),
    },
    inviteCampaign: {
      findUnique: vi.fn((args: { where: { campaignId: string } }) =>
        mockStore.campaigns.get(args.where.campaignId) ?? null,
      ),
    },
  },
}))

import {
  resolvePolicyUsageReadScope,
  resolveCampaignBudgetTarget,
  resolveCampaignReadScope,
} from "@/lib/server/governance-scope"

describe("resolvePolicyUsageReadScope", () => {
  beforeEach(() => {
    mockStore.policies.clear()
    mockStore.workspaces.clear()
    mockStore.campaigns.clear()
  })

  it("policy 属于调用方 workspace → 允许（计数目标 = policy 所在 ws）", async () => {
    mockStore.policies.set("bp-own", { policyId: "bp-own", workspaceId: "ws-admin" })
    const d = await resolvePolicyUsageReadScope({
      policyId: "bp-own",
      callerWorkspaceId: "ws-admin",
      callerGlobalAdmin: false,
    })
    expect(d.authorized).toBe(true)
    if (d.authorized) expect(d.value.countWorkspaceId).toBe("ws-admin")
  })

  it("policy 跨租户且调用方非全局管理员 → 禁止", async () => {
    mockStore.policies.set("bp-tester", { policyId: "bp-tester", workspaceId: "ws-tester-1" })
    mockStore.workspaces.set("ws-tester-1", { id: "ws-tester-1", kind: "TESTER" })
    const d = await resolvePolicyUsageReadScope({
      policyId: "bp-tester",
      callerWorkspaceId: "ws-admin",
      callerGlobalAdmin: false,
    })
    expect(d.authorized).toBe(false)
  })

  it("policy 跨租户 + 全局管理员 + 目标 ws TESTER → 允许", async () => {
    mockStore.policies.set("bp-tester", { policyId: "bp-tester", workspaceId: "ws-tester-1" })
    mockStore.workspaces.set("ws-tester-1", { id: "ws-tester-1", kind: "TESTER" })
    const d = await resolvePolicyUsageReadScope({
      policyId: "bp-tester",
      callerWorkspaceId: "ws-admin",
      callerGlobalAdmin: true,
    })
    expect(d.authorized).toBe(true)
    if (d.authorized) {
      expect(d.value.countWorkspaceId).toBe("ws-tester-1")
      expect(d.value.kind).toBe("TESTER")
    }
  })

  it("policy 跨租户 + 全局管理员 + 目标 ws STANDARD → 禁止（防治理通道越权读组织数据）", async () => {
    mockStore.policies.set("bp-org", { policyId: "bp-org", workspaceId: "ws-other-org" })
    mockStore.workspaces.set("ws-other-org", { id: "ws-other-org", kind: "STANDARD" })
    const d = await resolvePolicyUsageReadScope({
      policyId: "bp-org",
      callerWorkspaceId: "ws-admin",
      callerGlobalAdmin: true,
    })
    expect(d.authorized).toBe(false)
  })

  it("policy 不存在 → not_found", async () => {
    const d = await resolvePolicyUsageReadScope({
      policyId: "bp-missing",
      callerWorkspaceId: "ws-admin",
      callerGlobalAdmin: true,
    })
    expect(d).toEqual({ authorized: false, reason: "not_found" })
  })
})

describe("resolveCampaignBudgetTarget", () => {
  beforeEach(() => {
    mockStore.policies.clear()
    mockStore.workspaces.clear()
    mockStore.campaigns.clear()
  })

  const camp = (id: string, ws: string, oldPolicy: string) =>
    mockStore.campaigns.set(id, { campaignId: id, workspaceId: ws, budgetPolicyId: oldPolicy })

  it("campaign 属调用方 workspace → 允许（OWNER 调整本 ws 邀约）", async () => {
    camp("camp-own", "ws-admin", "bp-old")
    const d = await resolveCampaignBudgetTarget({
      campaignId: "camp-own",
      callerWorkspaceId: "ws-admin",
      callerGlobalAdmin: false,
    })
    expect(d.authorized).toBe(true)
    if (d.authorized) {
      expect(d.value.workspaceId).toBe("ws-admin")
      expect(d.value.budgetPolicyId).toBe("bp-old")
    }
  })

  it("campaign 跨租户 + 非全局管理员 → 禁止", async () => {
    camp("camp-tester", "ws-tester-1", "bp-tester")
    mockStore.workspaces.set("ws-tester-1", { id: "ws-tester-1", kind: "TESTER" })
    const d = await resolveCampaignBudgetTarget({
      campaignId: "camp-tester",
      callerWorkspaceId: "ws-admin",
      callerGlobalAdmin: false,
    })
    expect(d.authorized).toBe(false)
  })

  it("campaign 跨租户 + 全局管理员 + TESTER ws → 允许（审批型邀约配额调整）", async () => {
    camp("camp-tester", "ws-tester-1", "bp-tester")
    mockStore.workspaces.set("ws-tester-1", { id: "ws-tester-1", kind: "TESTER" })
    const d = await resolveCampaignBudgetTarget({
      campaignId: "camp-tester",
      callerWorkspaceId: "ws-admin",
      callerGlobalAdmin: true,
    })
    expect(d.authorized).toBe(true)
    if (d.authorized) {
      expect(d.value.workspaceId).toBe("ws-tester-1")
      expect(d.value.budgetPolicyId).toBe("bp-tester")
    }
  })

  it("campaign 跨租户 + 全局管理员 + STANDARD ws → 禁止", async () => {
    camp("camp-other", "ws-other-org", "bp-other")
    mockStore.workspaces.set("ws-other-org", { id: "ws-other-org", kind: "STANDARD" })
    const d = await resolveCampaignBudgetTarget({
      campaignId: "camp-other",
      callerWorkspaceId: "ws-admin",
      callerGlobalAdmin: true,
    })
    expect(d.authorized).toBe(false)
  })

  it("campaign 不存在 → not_found", async () => {
    const d = await resolveCampaignBudgetTarget({
      campaignId: "camp-missing",
      callerWorkspaceId: "ws-admin",
      callerGlobalAdmin: true,
    })
    expect(d).toEqual({ authorized: false, reason: "not_found" })
  })
})

describe("resolveCampaignReadScope（P1 A1 账户聚合读取）", () => {
  beforeEach(() => {
    mockStore.policies.clear()
    mockStore.workspaces.clear()
    mockStore.campaigns.clear()
  })

  const camp = (id: string, ws: string) =>
    mockStore.campaigns.set(id, { campaignId: id, workspaceId: ws, budgetPolicyId: "bp-x" })

  it("campaign 属调用方 workspace → 允许（聚合目标 = campaign 所在 ws）", async () => {
    camp("camp-own", "ws-admin")
    const d = await resolveCampaignReadScope({
      campaignId: "camp-own",
      callerWorkspaceId: "ws-admin",
      callerGlobalAdmin: false,
    })
    expect(d.authorized).toBe(true)
    if (d.authorized) {
      expect(d.value.workspaceId).toBe("ws-admin")
      expect(d.value.campaignId).toBe("camp-own")
    }
  })

  it("campaign 跨租户 + 非全局管理员 → 禁止", async () => {
    camp("camp-tester", "ws-tester-1")
    mockStore.workspaces.set("ws-tester-1", { id: "ws-tester-1", kind: "TESTER" })
    const d = await resolveCampaignReadScope({
      campaignId: "camp-tester",
      callerWorkspaceId: "ws-admin",
      callerGlobalAdmin: false,
    })
    expect(d.authorized).toBe(false)
  })

  it("campaign 跨租户 + 全局管理员 + TESTER ws → 允许（P1 账户用量/审计读取主路径）", async () => {
    camp("camp-tester", "ws-tester-1")
    mockStore.workspaces.set("ws-tester-1", { id: "ws-tester-1", kind: "TESTER" })
    const d = await resolveCampaignReadScope({
      campaignId: "camp-tester",
      callerWorkspaceId: "ws-admin",
      callerGlobalAdmin: true,
    })
    expect(d.authorized).toBe(true)
    if (d.authorized) {
      expect(d.value.workspaceId).toBe("ws-tester-1")
      expect(d.value.kind).toBe("TESTER")
    }
  })

  it("campaign 跨租户 + 全局管理员 + STANDARD ws → 禁止（防治理通道越权读组织数据）", async () => {
    camp("camp-org", "ws-other-org")
    mockStore.workspaces.set("ws-other-org", { id: "ws-other-org", kind: "STANDARD" })
    const d = await resolveCampaignReadScope({
      campaignId: "camp-org",
      callerWorkspaceId: "ws-admin",
      callerGlobalAdmin: true,
    })
    expect(d.authorized).toBe(false)
  })

  it("campaign 不存在 → not_found", async () => {
    const d = await resolveCampaignReadScope({
      campaignId: "camp-missing",
      callerWorkspaceId: "ws-admin",
      callerGlobalAdmin: true,
    })
    expect(d).toEqual({ authorized: false, reason: "not_found" })
  })
})
