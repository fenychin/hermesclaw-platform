/**
 * Search Policy 单测（SEARCH-P2-#100 增量）
 *
 * 覆盖 frontendPrimary 对 riskLevel / enginePreference / requiresApproval 的差异化影响。
 */

import { describe, it, expect } from "vitest"
import { createSearchPolicy } from "../search-policy"
import type { SearchIntent } from "../search-intent-router"

const baseIntent = (overrides: Partial<SearchIntent> = {}): SearchIntent => ({
  type: "company_discovery",
  frontendPrimary: "search",
  query: "ACME Corp",
  entities: [],
  confidence: 0.8,
  ...overrides,
})

describe("createSearchPolicy —— frontendPrimary 差异化（SEARCH-P2-#100）", () => {
  it("frontendPrimary='search' 时 enginePreference 沿用 INTENT_ENGINE_MAP", () => {
    const policy = createSearchPolicy().evaluate(
      baseIntent({ type: "industry_research", frontendPrimary: "search" }),
    )
    expect(policy.enginePreference).toEqual(["general", "news", "academic"])
  })

  it("frontendPrimary='deep_research' 时 enginePreference 扩展为 4 路", () => {
    const policy = createSearchPolicy().evaluate(
      baseIntent({ type: "company_discovery", frontendPrimary: "deep_research" }),
    )
    expect(policy.enginePreference).toEqual([
      "general",
      "academic",
      "news",
      "social",
    ])
  })

  it("frontendPrimary='model_committee' 时 enginePreference 是 general + academic + news", () => {
    const policy = createSearchPolicy().evaluate(
      baseIntent({ type: "company_discovery", frontendPrimary: "model_committee" }),
    )
    expect(policy.enginePreference).toEqual(["general", "academic", "news"])
  })

  it("frontendPrimary='step_by_step' 时 enginePreference 仅 general", () => {
    const policy = createSearchPolicy().evaluate(
      baseIntent({ type: "company_discovery", frontendPrimary: "step_by_step" }),
    )
    expect(policy.enginePreference).toEqual(["general"])
  })

  it("frontendPrimary='model_committee' 在 L2 基础上升 1 档 → L3_high", () => {
    // company_discovery 基础风险是 L2_medium；model_committee 升 1 档 → L3_high
    const policy = createSearchPolicy().evaluate(
      baseIntent({ type: "company_discovery", frontendPrimary: "model_committee" }),
    )
    expect(policy.riskLevel).toBe("L3_high")
  })

  it("frontendPrimary='model_committee' 在 L1 基础上也升 1 档 → L2_medium", () => {
    // direct_url_fetch 基础风险是 L1_low；model_committee 升 1 档 → L2_medium
    const policy = createSearchPolicy().evaluate(
      baseIntent({ type: "direct_url_fetch", frontendPrimary: "model_committee" }),
    )
    expect(policy.riskLevel).toBe("L2_medium")
  })

  it("frontendPrimary='model_committee' 强制 requiresApproval=true", () => {
    const policy = createSearchPolicy().evaluate(
      baseIntent({ type: "direct_url_fetch", frontendPrimary: "model_committee" }),
    )
    expect(policy.requiresApproval).toBe(true)
  })

  it("frontendPrimary='search'/'deep_research'/'step_by_step' 不强制审批（low risk 场景）", () => {
    const policyA = createSearchPolicy().evaluate(
      baseIntent({ type: "direct_url_fetch", frontendPrimary: "search" }),
    )
    const policyB = createSearchPolicy().evaluate(
      baseIntent({ type: "direct_url_fetch", frontendPrimary: "deep_research" }),
    )
    const policyC = createSearchPolicy().evaluate(
      baseIntent({ type: "direct_url_fetch", frontendPrimary: "step_by_step" }),
    )
    expect(policyA.requiresApproval).toBe(false)
    expect(policyB.requiresApproval).toBe(false)
    expect(policyC.requiresApproval).toBe(false)
  })

  it("frontendPrimary='model_committee' + depth='deep' 时 riskLevel 不超过 L4_critical（封顶）", () => {
    // social_footprint_search 是 L3_high；bump auth → L3；depth=deep bump → L4；model_committee bump → 仍是 L4（封顶）
    const policy = createSearchPolicy().evaluate(
      baseIntent({
        type: "social_footprint_search",
        frontendPrimary: "model_committee",
        depth: "deep",
      }),
    )
    expect(policy.riskLevel).toBe("L4_critical")
  })
})
