// @vitest-environment node
/**
 * P0 修复契约门禁测试（2026-09-05，docs/invite-governance-closure-hardening.md）
 *
 * A2（跨租户预算读取）与 A3（邀约配额重绑）的关键安全/闭环要素防回归：
 *   1. usage 路由仅对全局管理员启用治理跨租户读取；
 *   2. budget-policies 路由带 campaignId 时必须全局管理员 + 作用域校验 + 原子重绑；
 *   3. 邀约详情页配额弹窗携带 campaignId（让调整真正落到该邀约所在 ws）。
 *
 * 采用源码级断言（与 admin-reset-password.test.ts 同模式）。
 */

import { describe, it, expect } from "vitest"
import * as fs from "fs"
import * as path from "path"
import { WEB_ROOT } from "@/test/app-root"

const USAGE_ROUTE = path.resolve(
  WEB_ROOT,
  "src/app/api/governance/budget-policies/[policyId]/usage/route.ts",
)
const POLICY_ROUTE = path.resolve(
  WEB_ROOT,
  "src/app/api/governance/budget-policies/route.ts",
)
const PAGE_PATH = path.resolve(
  WEB_ROOT,
  "src/app/(workspace)/invite-campaigns/[campaignId]/page-client.tsx",
)

function read(p: string): string {
  return fs.readFileSync(p, "utf-8")
}

describe("A2 跨租户预算读取（usage 路由）", () => {
  const route = read(USAGE_ROUTE)

  it("读取时把全局管理员角色转为 governance 治理模式参数", () => {
    expect(route).toMatch(/getBudgetUsage\(policyId, ctx\.workspaceId, \{ governance \}\)/)
    expect(route).toMatch(/\.role === "admin"/)
  })
})

describe("A3 邀约配额重绑（budget-policies 路由）", () => {
  const route = read(POLICY_ROUTE)

  it("解析可选 campaignId 并仅放行全局管理员", () => {
    expect(route).toMatch(/campaignId/)
    expect(route).toMatch(/RBAC_DENIED/)
    expect(route).toMatch(/全局管理员权限/)
  })

  it("对 campaign 做治理作用域校验（resolveCampaignBudgetTarget）", () => {
    expect(route).toMatch(/resolveCampaignBudgetTarget/)
    expect(route).toMatch(/CAMPAIGN_NOT_FOUND|CAMPAIGN_FORBIDDEN/)
  })

  it("事务内原子重绑 InviteCampaign.budgetPolicyId 且旧策略留档审计", () => {
    expect(route).toMatch(/inviteCampaign\.update/)
    expect(route).toMatch(/budgetPolicyId: policy\.policyId/)
    expect(route).toMatch(/previousPolicyId/)
  })
})

describe("邀约详情页配额弹窗携带 campaignId", () => {
  const page = read(PAGE_PATH)

  it("QuotaDialog 接收并发送 campaignId", () => {
    expect(page).toMatch(/campaignId=\{campaignId\}/)
    expect(page).toMatch(/campaignId,/)
  })

  it("弹窗明示生效对象为该邀约下全部账户", () => {
    expect(page).toMatch(/生效对象为该邀约下的全部账户/)
  })
})
