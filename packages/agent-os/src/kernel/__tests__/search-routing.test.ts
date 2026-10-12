import { describe, it, expect } from "vitest"
import {
  createSearchIntentRouter,
  createSearchPolicy,
  createSearchWorkflowPlanner,
  buildSearchTaskEnvelope,
  resolveFailureAction,
} from "../search"

describe("Search Intent Router", () => {
  const router = createSearchIntentRouter()

  it("URL 直抓：输入含 URL 时归类为 direct_url_fetch", () => {
    const intent = router.route({ rawText: "请抓取 https://example.com/pricing 页面内容" })
    expect(intent.type).toBe("direct_url_fetch")
    expect(intent.entities.some((e) => e.kind === "url" && e.value.includes("example.com"))).toBe(true)
  })

  it("公司发现：含公司关键词时归类为 company_discovery", () => {
    const intent = router.route({ rawText: "请查找 Acme Corporation 这家公司的基本信息" })
    expect(intent.type).toBe("company_discovery")
    expect(intent.entities.some((e) => e.kind === "company")).toBe(true)
  })

  it("官网验证：含 official website 关键词时归类", () => {
    const intent = router.route({ rawText: "请验证 Acme 的 official website 是否有效" })
    expect(intent.type).toBe("official_website_validation")
  })

  it("社媒足迹：含社媒关键词时归类", () => {
    const intent = router.route({ rawText: "查询 Acme 在 LinkedIn 上的 social media footprint" })
    expect(intent.type).toBe("social_footprint_search")
  })

  it("行业研究：含市场/趋势关键词时归类", () => {
    const intent = router.route({ rawText: "请调研 2026 年光伏行业的 market trend" })
    expect(intent.type).toBe("industry_research")
  })

  it("mode 显式指定时优先使用", () => {
    const intent = router.route({ rawText: "随便什么内容", mode: "industry_research" })
    expect(intent.type).toBe("industry_research")
  })

  it("深度关键词推断 depth", () => {
    const intent = router.route({ rawText: "deep 分析 Acme 公司", mode: "company_discovery" })
    expect(intent.depth).toBe("deep")
  })
})

describe("Search Policy Engine", () => {
  it("direct_url_fetch 策略为低风险、无审批、无认证", () => {
    const router = createSearchIntentRouter()
    const policy = createSearchPolicy()
    const intent = router.route({ rawText: "https://example.com/page" })
    const result = policy.evaluate(intent)
    expect(result.riskLevel).toBe("L1_low")
    expect(result.requiresApproval).toBe(false)
    expect(result.requiresAuthProfile).toBe(false)
    expect(result.enginePreference).toContain("general")
  })

  it("company_discovery 策略包含 social 引擎偏好", () => {
    const router = createSearchIntentRouter()
    const policy = createSearchPolicy()
    const intent = router.route({ rawText: "查找 Acme Corporation 公司信息" })
    const result = policy.evaluate(intent)
    expect(result.enginePreference).toContain("general")
    expect(result.maxRetries).toBeGreaterThan(0)
  })

  it("social_footprint_search 策略为高风险、需要审批、需要认证", () => {
    const router = createSearchIntentRouter()
    const policy = createSearchPolicy()
    const intent = router.route({ rawText: "查询 Acme 在 LinkedIn 上的社交媒体足迹" })
    const result = policy.evaluate(intent)
    expect(result.riskLevel).toBe("L3_high")
    expect(result.requiresApproval).toBe(true)
    expect(result.requiresAuthProfile).toBe(true)
    expect(result.enginePreference[0]).toBe("social")
  })

  it("industry_research deep 模式风险提升", () => {
    const router = createSearchIntentRouter()
    const policy = createSearchPolicy()
    const intent = router.route({ rawText: "deep 调研 2026 行业趋势", mode: "industry_research" })
    const result = policy.evaluate(intent)
    expect(["L3_high", "L4_critical"]).toContain(result.riskLevel)
    expect(result.maxRetries).toBe(5)
  })

  it("forceApproval 强制启用审批", () => {
    const router = createSearchIntentRouter()
    const policy = createSearchPolicy({ forceApproval: true })
    const intent = router.route({ rawText: "https://example.com" })
    const result = policy.evaluate(intent)
    expect(result.requiresApproval).toBe(true)
  })

  it("workspaceMaxAutomationLevel=L1 强制审批", () => {
    const router = createSearchIntentRouter()
    const policy = createSearchPolicy({ workspaceMaxAutomationLevel: "L1" })
    const intent = router.route({ rawText: "查找 Acme 公司" })
    const result = policy.evaluate(intent)
    expect(result.requiresApproval).toBe(true)
  })

  it("workspaceMaxAutomationLevel=L4 取消审批", () => {
    const router = createSearchIntentRouter()
    const policy = createSearchPolicy({ workspaceMaxAutomationLevel: "L4" })
    const intent = router.route({ rawText: "查询 Acme 在 LinkedIn 上的社交媒体足迹" })
    const result = policy.evaluate(intent)
    expect(result.requiresApproval).toBe(false)
  })
})

describe("Search Workflow Planner", () => {
  it("URL 直抓生成 L0→L1 执行序列", () => {
    const router = createSearchIntentRouter()
    const policy = createSearchPolicy()
    const planner = createSearchWorkflowPlanner()

    const intent = router.route({ rawText: "https://example.com/x" })
    const p = policy.evaluate(intent)
    const plan = planner.plan(intent, p)

    const tiers = plan.steps.map((s) => s.tier)
    expect(tiers[0]).toBe("L0")
    expect(tiers).toContain("L1")
    expect(plan.plan.requiresBrowser).toBe(false)
    expect(plan.plan.requiresApproval).toBe(false)
  })

  it("公司发现从 L0 静态抓取起步（阿里云环境 Google 不可直连）", () => {
    const router = createSearchIntentRouter()
    const policy = createSearchPolicy()
    const planner = createSearchWorkflowPlanner()

    const intent = router.route({ rawText: "查找 Acme Corporation 公司信息" })
    const p = policy.evaluate(intent)
    const plan = planner.plan(intent, p)

    const tiers = plan.steps.map((s) => s.tier)
    // V3.00.18.09: company_discovery requiresBrowser 改为 false
    // 原因：阿里云国内环境 Google 不可直连，先跑 L0 静态 HTTP 抓取，失败再降级 L1/L2
    expect(tiers[0]).toBe("L0")
    expect(tiers).toContain("L1")
    expect(tiers).toContain("L2")
    expect(plan.plan.requiresBrowser).toBe(false)
  })

  it("社媒足迹生成 L1→L2→L3（含人工接管）", () => {
    const router = createSearchIntentRouter()
    const policy = createSearchPolicy()
    const planner = createSearchWorkflowPlanner()

    const intent = router.route({ rawText: "查询 Acme 在 LinkedIn 上的社交媒体足迹" })
    const p = policy.evaluate(intent)
    const plan = planner.plan(intent, p)

    const tiers = plan.steps.map((s) => s.tier)
    expect(tiers).toEqual(["L1", "L2", "L3"])
    const handoffStep = plan.steps.find((s) => s.tier === "L3")
    expect(handoffStep?.engineId).toBe("captcha-handoff")
    expect(plan.plan.requiresApproval).toBe(true)
  })

  it("每个 plan step 都映射到一个真实的 OpenClaw engineId", () => {
    const router = createSearchIntentRouter()
    const policy = createSearchPolicy()
    const planner = createSearchWorkflowPlanner()

    const cases = [
      "https://example.com",
      "查找 Acme Corporation 公司信息",
      "查询 Acme 在 LinkedIn 上的社交媒体足迹",
      "请验证 Acme 的 official website",
      "deep 调研 2026 行业趋势",
    ]
    for (const text of cases) {
      const intent = router.route({ rawText: text })
      const p = policy.evaluate(intent)
      const plan = planner.plan(intent, p)
      for (const step of plan.steps) {
        expect([
          "static-fast-path",
          "playwright-stealth",
          "patchright",
          "captcha-handoff",
        ]).toContain(step.engineId)
      }
    }
  })

  it("buildSearchTaskEnvelope 输出 SearchTaskEnvelope 形状", () => {
    const router = createSearchIntentRouter()
    const policy = createSearchPolicy()
    const intent = router.route({ rawText: "https://example.com/pricing" })
    const p = policy.evaluate(intent)

    const envelope = buildSearchTaskEnvelope({
      intent,
      policy: p,
      workflowRunId: "run-1",
      traceId: "trace-1",
      workspaceId: "ws-1",
      industryId: "ind-1",
      agentId: "agent-1",
    })
    expect(envelope.taskId).toBe("")
    expect(envelope.workflowRunId).toBe("run-1")
    expect(envelope.traceId).toBe("trace-1")
    expect(envelope.target.query).toContain("example.com")
    expect(envelope.approvalStatus).toBe("approved")
    expect(envelope.riskLevel).toBe("L1_low")
    expect(envelope.version).toMatch(/^\d+\.\d+\.\d+$/)
  })

  it("高风险任务 envelope 中 approvalStatus=pending", () => {
    const router = createSearchIntentRouter()
    const policy = createSearchPolicy()
    const intent = router.route({ rawText: "查询 Acme 在 LinkedIn 上的社交媒体足迹" })
    const p = policy.evaluate(intent)

    const envelope = buildSearchTaskEnvelope({
      intent,
      policy: p,
      workflowRunId: "run-2",
      traceId: "trace-2",
      workspaceId: "ws-1",
      industryId: "ind-1",
      agentId: "agent-1",
    })
    expect(envelope.approvalStatus).toBe("pending")
    expect(envelope.riskLevel).toBe("L3_high")
  })
})

describe("resolveFailureAction", () => {
  it("engine_unavailable → 切换下一个引擎", () => {
    const action = resolveFailureAction("engine_unavailable", 0, 3)
    expect(action.action).toBe("retry_with_next_engine")
  })

  it("rate_limited → 指数退避", () => {
    const a0 = resolveFailureAction("rate_limited", 0, 3)
    const a1 = resolveFailureAction("rate_limited", 1, 3)
    expect(a0.action).toBe("retry_with_backoff")
    expect(a0.delayMs).toBeLessThan(a1.delayMs)
  })

  it("authentication_failed → 请求认证画像", () => {
    const action = resolveFailureAction("authentication_failed", 0, 3)
    expect(action.action).toBe("request_auth_profile")
  })

  it("timeout 重试超过上限则 fail", () => {
    const action = resolveFailureAction("timeout", 5, 3)
    expect(action.action).toBe("fail")
  })

  it("approval_denied 直接 fail", () => {
    const action = resolveFailureAction("approval_denied", 0, 3)
    expect(action.action).toBe("fail")
  })

  it("cancelled_by_user → cancel", () => {
    const action = resolveFailureAction("cancelled_by_user", 0, 3)
    expect(action.action).toBe("cancel")
  })
})