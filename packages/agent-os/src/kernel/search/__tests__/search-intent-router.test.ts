/**
 * Search Intent Router 单测（SEARCH-P2-#100 增量）
 *
 * 覆盖 frontendPrimary 字段从 RouteSearchInput 透传到 SearchIntent 的契约。
 */

import { describe, it, expect } from "vitest"
import { createSearchIntentRouter } from "../search-intent-router"

describe("createSearchIntentRouter —— frontendPrimary 透传（SEARCH-P2-#100）", () => {
  it("未传 frontendPrimary 时默认 'search'", () => {
    const router = createSearchIntentRouter()
    const intent = router.route({ rawText: "ACME 公司" })
    expect(intent.frontendPrimary).toBe("search")
    // 既有行为不变：URL/keyword 兜底
    expect(intent.type).toBe("company_discovery")
  })

  it("传 frontendPrimary='deep_research' 时落到 SearchIntent.frontendPrimary", () => {
    const router = createSearchIntentRouter()
    const intent = router.route({ rawText: "ACME 公司", frontendPrimary: "deep_research" })
    expect(intent.frontendPrimary).toBe("deep_research")
  })

  it("传 frontendPrimary='model_committee' 时落到 SearchIntent.frontendPrimary（即使显式 mode 也透传）", () => {
    const router = createSearchIntentRouter()
    const intent = router.route({
      rawText: "ACME 调研",
      mode: "industry_research",
      frontendPrimary: "model_committee",
    })
    expect(intent.frontendPrimary).toBe("model_committee")
    expect(intent.type).toBe("industry_research")
  })

  it("传 frontendPrimary='step_by_step' 时落到 SearchIntent.frontendPrimary（URL 直抓路径）", () => {
    const router = createSearchIntentRouter()
    const intent = router.route({
      rawText: "https://example.com",
      frontendPrimary: "step_by_step",
    })
    expect(intent.frontendPrimary).toBe("step_by_step")
    expect(intent.type).toBe("direct_url_fetch")
  })

  it("4 个 frontendPrimary 全部能透传", () => {
    const router = createSearchIntentRouter()
    const cases = ["search", "deep_research", "model_committee", "step_by_step"] as const
    for (const p of cases) {
      const intent = router.route({ rawText: "x", frontendPrimary: p })
      expect(intent.frontendPrimary).toBe(p)
    }
  })
})
