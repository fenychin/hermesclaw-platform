// @vitest-environment node
/**
 * P1 数据闭环测试（2026-09-05，docs/invite-governance-closure-hardening.md）
 *
 * A1（账户用量聚合服务）与 A4（ModelUsageRecord 引用键）的关键要素防回归：
 *   1. 聚合按 binding → (userId, workspaceId) 归因；带 campaignId 时引用键优先、
 *      历史无引用键记录（campaignId=null）在 ws 沙箱内兜底归因；
 *   2. 预算快照按当前策略填充 quota/used/remaining，remaining 不为负，耗尽即 degraded；
 *   3. accounts / audit-logs 路由过 resolveCampaignReadScope 治理门禁（全局管理员 + TESTER ws）；
 *   4. 写侧「有值即写」：usageContext.campaignId/bindingId 透传至 ModelUsageRecord；
 *   5. Schema 迁移含可空列 + 索引（A4）。
 *
 * 单元测试走 mock prisma；路由/写侧/Schema 用源码级断言（与 governance-budget-p0.test.ts 同模式）。
 */

import { describe, it, expect, beforeEach, vi } from "vitest"
import * as fs from "fs"
import * as path from "path"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { WEB_ROOT } from "@/test/app-root"

// ---------------------------------------------------------------
// 第一部分：A1 聚合服务单元测试（mock prisma）
// ---------------------------------------------------------------

const mocks = vi.hoisted(() => ({
  modelUsageGroupBy: vi.fn(),
  modelUsageFindFirst: vi.fn(),
  auditLogCount: vi.fn(),
  auditLogFindFirst: vi.fn(),
  bindingFindMany: vi.fn(),
  policyFindUnique: vi.fn(),
  userFindMany: vi.fn(),
}))

vi.mock("@/lib/prisma", () => ({
  prisma: {
    modelUsageRecord: {
      groupBy: mocks.modelUsageGroupBy,
      findFirst: mocks.modelUsageFindFirst,
    },
    auditLog: {
      count: mocks.auditLogCount,
      findFirst: mocks.auditLogFindFirst,
    },
    testerWorkspaceBinding: {
      findMany: mocks.bindingFindMany,
    },
    budgetPolicy: {
      findUnique: mocks.policyFindUnique,
    },
    user: {
      findMany: mocks.userFindMany,
    },
  },
}))

import {
  getCampaignAccountUsages,
  governanceDayStart,
} from "@/lib/server/account-usage"

const TODAY_ROW = {
  model: "claude-sonnet-4",
  provider: "anthropic",
  _count: { _all: 3 },
  _sum: { inputTokens: 100, outputTokens: 200, totalTokens: 300, creditsUsed: 0.456 },
}
const TOTAL_ROW_GPT = {
  model: "gpt-5",
  provider: "openai",
  _count: { _all: 10 },
  _sum: { inputTokens: 300, outputTokens: 200, totalTokens: 500, creditsUsed: 1.111 },
}
const TOTAL_ROW_CLAUDE = {
  model: "claude-sonnet-4",
  provider: "anthropic",
  _count: { _all: 7 },
  _sum: { inputTokens: 400, outputTokens: 300, totalTokens: 700, creditsUsed: 0.9 },
}

function setupDefaults() {
  mocks.bindingFindMany.mockResolvedValue([
    {
      bindingId: "b-1",
      userId: "u-1",
      workspaceId: "ws-tester-1",
      tokenId: "t-1",
      role: "MEMBER",
      status: "ACTIVE",
      boundAt: new Date("2026-09-01T00:00:00Z"),
      token: { emailFingerprint: "fp-abc" },
    },
  ])
  mocks.policyFindUnique.mockResolvedValue({
    policyId: "bp-1",
    dailyTaskQuota: 100,
    dailyRealLlmCallQuota: 50,
    connectorCallQuota: 20,
  })
  mocks.userFindMany.mockResolvedValue([{ id: "u-1", status: "ACTIVE" }])
  mocks.modelUsageGroupBy.mockImplementation((args: { where: Record<string, unknown> }) =>
    args.where.createdAt ? [TODAY_ROW] : [TOTAL_ROW_GPT, TOTAL_ROW_CLAUDE],
  )
  mocks.modelUsageFindFirst.mockResolvedValue({ createdAt: new Date("2026-09-04T10:00:00Z") })
  mocks.auditLogCount.mockImplementation((args: { where: { action: unknown } }) => {
    const action = args.where.action
    if (action === AuditAction.BUDGET_EXHAUSTED) return 2
    if (action === AuditAction.BUDGET_CHECK_DEGRADED) return 1
    if (action === AuditAction.TASK_DISPATCH) return 5
    if (action === AuditAction.MODEL_ROUTE) return 8
    if (action === AuditAction.CONNECTOR_EXECUTE) return 3
    return 0
  })
  mocks.auditLogFindFirst.mockResolvedValue({ createdAt: new Date("2026-09-05T08:00:00Z") })
}

describe("getCampaignAccountUsages（A1 聚合服务）", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setupDefaults()
  })

  it("按 binding 归因聚合：归因作用域固定为 binding 的 (userId, workspaceId)", async () => {
    const [account] = await getCampaignAccountUsages({
      campaignId: "camp-1",
      campaignWorkspaceId: "ws-tester-1",
      currentPolicyId: "bp-1",
    })

    expect(account.userId).toBe("u-1")
    expect(account.workspaceId).toBe("ws-tester-1")
    expect(account.bindingId).toBe("b-1")
    expect(account.emailFingerprint).toBe("fp-abc")

    const groupByCalls = (mocks.modelUsageGroupBy.mock.calls as Array<
      [{ where: { userId?: string; workspaceId?: string } }]
    >).map(([args]) => args)
    for (const args of groupByCalls) {
      expect(args.where.userId).toBe("u-1")
      expect(args.where.workspaceId).toBe("ws-tester-1")
    }
  })

  it("引用过滤：带 campaignId 时按 [campaignId=X 或 null] 兜底归因（A4 渐进回填语义）", async () => {
    await getCampaignAccountUsages({
      campaignId: "camp-1",
      campaignWorkspaceId: "ws-tester-1",
      currentPolicyId: "bp-1",
    })

    const groupByCalls = (mocks.modelUsageGroupBy.mock.calls as Array<
      [{ where: { OR?: Array<Record<string, unknown>> } }]
    >).map(([args]) => args)
    for (const args of groupByCalls) {
      expect(args.where.OR).toEqual([{ campaignId: "camp-1" }, { campaignId: null }])
    }
  })

  it("按模型行按 totalTokens 降序，credits 保留两位小数，汇总口径正确", async () => {
    const [account] = await getCampaignAccountUsages({
      campaignId: "camp-1",
      campaignWorkspaceId: "ws-tester-1",
      currentPolicyId: "bp-1",
    })

    expect(account.usage.todayByModel).toHaveLength(1)
    expect(account.usage.todayByModel[0].creditsUsed).toBe(0.46)
    expect(account.usage.todayTotals).toEqual({
      calls: 3,
      totalTokens: 300,
      creditsUsed: 0.46,
    })

    expect(account.usage.totalByModel.map((r) => r.model)).toEqual([
      "claude-sonnet-4",
      "gpt-5",
    ])
    expect(account.usage.totalTotals).toEqual({
      calls: 17,
      totalTokens: 1200,
      creditsUsed: 2.01,
    })
    expect(account.usage.lastUsedAt).toBe(new Date("2026-09-04T10:00:00Z").toISOString())
  })

  it("预算快照按当前策略填充（used 为 ws 级统计口径，与预算用量 Tab 一致）", async () => {
    const [account] = await getCampaignAccountUsages({
      campaignId: "camp-1",
      campaignWorkspaceId: "ws-tester-1",
      currentPolicyId: "bp-1",
    })

    expect(account.budget).toEqual({
      policyId: "bp-1",
      quota: { task: 100, realLlmCall: 50, connectorCall: 20 },
      used: { task: 5, realLlmCall: 8, connectorCall: 3 },
      remaining: { task: 95, realLlmCall: 42, connectorCall: 17 },
      degraded: false,
    })

    const countActions = (mocks.auditLogCount.mock.calls as Array<
      [{ where: { action: unknown } }]
    >).map(([args]) => args.where.action)
    expect(countActions).toContain(AuditAction.TASK_DISPATCH)
    expect(countActions).toContain(AuditAction.MODEL_ROUTE)
    expect(countActions).toContain(AuditAction.CONNECTOR_EXECUTE)
  })

  it("配额耗尽：remaining 钳制为 0 且 degraded=true；used 超额同样不为负", async () => {
    mocks.policyFindUnique.mockResolvedValue({
      policyId: "bp-tight",
      dailyTaskQuota: 5,
      dailyRealLlmCallQuota: 8,
      connectorCallQuota: 1,
    })

    const [account] = await getCampaignAccountUsages({
      campaignId: "camp-1",
      campaignWorkspaceId: "ws-tester-1",
      currentPolicyId: "bp-tight",
    })

    expect(account.budget.remaining).toEqual({ task: 0, realLlmCall: 0, connectorCall: 0 })
    expect(account.budget.degraded).toBe(true)
  })

  it("告警来自 budgetGuard 事件当日计数（budget.exhausted / budget.check.degraded）", async () => {
    const [account] = await getCampaignAccountUsages({
      campaignId: "camp-1",
      campaignWorkspaceId: "ws-tester-1",
      currentPolicyId: "bp-1",
    })

    expect(account.alerts).toEqual({
      exhaustedToday: 2,
      degradedToday: 1,
      lastEventAt: new Date("2026-09-05T08:00:00Z").toISOString(),
    })
  })

  it("无生效策略 → budget 快照全 null，且不做 ws 级用量计数", async () => {
    mocks.policyFindUnique.mockResolvedValue(null)

    const [account] = await getCampaignAccountUsages({
      campaignId: "camp-1",
      campaignWorkspaceId: "ws-tester-1",
      currentPolicyId: "",
    })

    expect(account.budget).toEqual({
      policyId: null,
      quota: null,
      used: null,
      remaining: null,
      degraded: false,
    })

    const countActions = (mocks.auditLogCount.mock.calls as Array<
      [{ where: { action: unknown } }]
    >).map(([args]) => args.where.action)
    expect(countActions).not.toContain(AuditAction.TASK_DISPATCH)
  })

  it("无 binding → 返回空数组且不发起用量查询", async () => {
    mocks.bindingFindMany.mockResolvedValue([])

    const accounts = await getCampaignAccountUsages({
      campaignId: "camp-empty",
      campaignWorkspaceId: "ws-tester-1",
      currentPolicyId: "bp-1",
    })

    expect(accounts).toEqual([])
    expect(mocks.modelUsageGroupBy).not.toHaveBeenCalled()
  })
})

describe("governanceDayStart", () => {
  it("返回本地时区当日零点", () => {
    const now = new Date(2026, 8, 5, 15, 30, 45)
    const { dayStart } = governanceDayStart(now)
    expect(dayStart).toEqual(new Date(2026, 8, 5, 0, 0, 0, 0))
  })
})

// ---------------------------------------------------------------
// 第二部分：路由 / 写侧 / Schema 源码级契约断言
// ---------------------------------------------------------------

const REPO_ROOT = path.resolve(WEB_ROOT, "..", "..")
const ACCOUNTS_ROUTE = path.resolve(
  WEB_ROOT,
  "src/app/api/governance/invite-campaigns/[campaignId]/accounts/route.ts",
)
const AUDIT_ROUTE = path.resolve(
  WEB_ROOT,
  "src/app/api/governance/invite-campaigns/[campaignId]/audit-logs/route.ts",
)
const MODEL_USAGE = path.resolve(WEB_ROOT, "src/lib/server/model-usage.ts")
const LLM_PROVIDER = path.resolve(WEB_ROOT, "src/lib/server/llm-provider.ts")
const LLM_USAGE_CONTEXT = path.resolve(WEB_ROOT, "src/lib/server/llm-usage-context.ts")
const SCHEMA = path.resolve(REPO_ROOT, "prisma/schema.prisma")
const MIGRATION = path.resolve(
  REPO_ROOT,
  "prisma/migrations/0001_orrix_os_init/migration.sql",
)
const PAGE = path.resolve(
  WEB_ROOT,
  "src/app/(workspace)/invite-campaigns/[campaignId]/page-client.tsx",
)

function read(p: string): string {
  return fs.readFileSync(p, "utf-8")
}

describe("A1 accounts 路由（治理读取门禁）", () => {
  const route = read(ACCOUNTS_ROUTE)

  it("至少 ADMIN 角色门禁", () => {
    expect(route).toMatch(/"ADMIN"/)
  })

  it("跨租户读取过 resolveCampaignReadScope（not_found→404，forbidden→403）", () => {
    expect(route).toMatch(/resolveCampaignReadScope/)
    expect(route).toMatch(/CAMPAIGN_NOT_FOUND|CAMPAIGN_FORBIDDEN/)
    expect(route).toMatch(/scope\.reason === "not_found" \? 404 : 403/)
  })

  it("聚合基于 scope 解析出的目标 ws，而非调用方 ws", () => {
    expect(route).toMatch(/getCampaignAccountUsages/)
    expect(route).toMatch(/campaignWorkspaceId: scope\.value\.workspaceId/)
  })
})

describe("A1 audit-logs 路由（治理审计查询）", () => {
  const route = read(AUDIT_ROUTE)

  it("同一治理门禁 + 至少 ADMIN", () => {
    expect(route).toMatch(/resolveCampaignReadScope/)
    expect(route).toMatch(/"ADMIN"/)
  })

  it("按 action 前缀过滤治理事件且限定 scope ws", () => {
    expect(route).toMatch(/GOVERNANCE_ACTION_PREFIXES\.map/)
    expect(route).toMatch(/startsWith: prefix/)
    expect(route).toMatch(/workspaceId: scope\.value\.workspaceId/)
  })

  it("cursor 分页有界（单页上限，防拖库）", () => {
    expect(route).toMatch(/MAX_LIMIT = 100/)
    expect(route).toMatch(/cursor: \{ id: cursor \}, skip: 1/)
    expect(route).toMatch(/nextCursor/)
  })
})

describe("A4 写侧：usageContext 引用键透传至 ModelUsageRecord", () => {
  it("LlmUsageContext 声明 campaignId/bindingId 可选键", () => {
    const ctx = read(LLM_USAGE_CONTEXT)
    expect(ctx).toMatch(/campaignId\?: string/)
    expect(ctx).toMatch(/bindingId\?: string/)
  })

  it("recordModelUsage 有值即写 + 未传键时反查绑定补全（2026-10-25 A4 归因自动化）", () => {
    const source = read(MODEL_USAGE)
    // 数据行改用局部归因键（可能来自调用方显式传入，或按 (userId, workspaceId) 绑定反查补全）
    expect(source).toMatch(/\.\.\.\(campaignId \? \{ campaignId \} : \{\}\),/)
    expect(source).toMatch(/\.\.\.\(bindingId \? \{ bindingId \} : \{\}\),/)
    // 归因反查存在且失败不阻断落库（fire-and-forget 主链路）
    expect(source).toMatch(/resolveInviteAttribution/)
  })

  it("recordLlmUsage 从 AsyncLocalStorage 上下文透传引用键", () => {
    const source = read(LLM_PROVIDER)
    expect(source).toMatch(
      /\.\.\.\(usageContext\.campaignId \? \{ campaignId: usageContext\.campaignId \} : \{\}\),/,
    )
    expect(source).toMatch(
      /\.\.\.\(usageContext\.bindingId \? \{ bindingId: usageContext\.bindingId \} : \{\}\),/,
    )
  })
})

describe("A4 Schema 迁移", () => {
  it("ModelUsageRecord 含可空 campaignId/bindingId 列与索引", () => {
    const schema = read(SCHEMA)
    const start = schema.indexOf("model ModelUsageRecord")
    const block = schema.slice(start, schema.indexOf("}", start))
    expect(block).toMatch(/campaignId\s+String\?/)
    expect(block).toMatch(/bindingId\s+String\?/)
    expect(block).toMatch(/@@index\(\[campaignId\]\)/)
    expect(block).toMatch(/@@index\(\[bindingId\]\)/)
  })

  it("迁移 SQL 建可空列 + 索引（不回填不阻断）", () => {
    const sql = read(MIGRATION)
    // B4：迁移历史收敛为 0001_orrix_os_init 全量基线（CREATE TABLE 内建列），
    // 不再使用历史增量迁移的 ADD COLUMN 形式；断言列与索引存在且不回填即可。
    expect(sql).toMatch(/"campaignId" TEXT,/)
    expect(sql).toMatch(/"bindingId" TEXT,/)
    expect(sql).toMatch(/CREATE INDEX "ModelUsageRecord_campaignId_idx"/)
    expect(sql).toMatch(/CREATE INDEX "ModelUsageRecord_bindingId_idx"/)
    expect(sql).not.toMatch(/UPDATE "ModelUsageRecord"/)
  })
})

describe("前端账户用量 / 审计记录 Tab 接真数据", () => {
  const page = read(PAGE)

  it("账户用量 Tab 请求 A1 accounts 路由", () => {
    expect(page).toMatch(/value="accounts"/)
    expect(page).toMatch(/invite-campaigns\/\$\{campaignId\}\/accounts/)
  })

  it("审计记录 Tab 请求 audit-logs 路由（替换占位 stub）", () => {
    expect(page).toMatch(/invite-campaigns\/\$\{campaignId\}\/audit-logs\?limit=50/)
  })

  it("两个 Tab 均定时刷新（10s 轮询）", () => {
    expect(page).toMatch(/refetchInterval: 10000/)
  })
})
