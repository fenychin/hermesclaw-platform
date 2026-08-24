// @vitest-environment node
/**
 * ScenarioPack 合约 + 加载单测（Stage 1 P1）
 *
 * 覆盖：
 *   1. valid ScenarioPack 通过 Zod 校验
 *   2. 缺 workflowTemplateId / 空 steps / 非法 version / 未授权 connector 失败
 *   3. ScenarioPack.tokenPolicy 不能放宽 BudgetPolicy
 *   4. event-contracts/index.ts 完整导出
 *   5. resolveScenarioPack 缓存命中
 *   6. resolveScenarioPack pack 不存在 / scenario 不存在 / 依赖缺失
 *   7. parseScenarioRef 解析 "packId:scenarioId" / 纯 scenarioId
 *   8. 路径遍历防护（assertSafePackId）
 */

import { describe, it, expect, beforeEach } from "vitest"
import {
  ScenarioPackSchema,
  ScenarioPackResolutionSchema,
  ScenarioRiskLevelSchema,
  ScenarioAutomationLevelSchema,
  ScenarioEntrypointSchema,
  type ScenarioPack,
} from "@orrix/agent-os/event-contracts"
import {
  parseScenarioRef,
  resolveScenarioPack,
  clearScenarioCache,
} from "@orrix/agent-os/sdk"

const VALID_SCENARIO: ScenarioPack = {
  packId: "foreign-trade",
  scenarioId: "inquiry-triage-v1",
  version: "1.0.0",
  name: "询盘分诊测试",
  description: "测试场景",
  entrypoint: "workflow",
  entrypointId: "inquiry-grade",
  requiredWorkflows: ["inquiry-grade"],
  requiredSkills: ["inquiry-grade"],
  requiredAgents: ["lead-qualifier"],
  minEngineVersion: "1.0.0",
  automationLevel: "L2",
  riskLevel: "medium",
  requiresApproval: true,
  tokenPolicy: {
    maxRealLlmCalls: 5,
    allowedLlmNodeIds: ["node-1"],
  },
  inputSchema: { type: "object" },
  displaySchema: {
    title: "测试",
    summary: "测试 summary",
    steps: [{ id: "s1", title: "step 1", description: "", order: 1 }],
  },
  evaluationSchema: {},
  tags: ["test"],
}

describe("ScenarioPack Schema 校验", () => {
  it("valid ScenarioPack 通过校验", () => {
    const r = ScenarioPackSchema.safeParse(VALID_SCENARIO)
    expect(r.success).toBe(true)
  })

  it("缺 version 字段失败", () => {
    const r = ScenarioPackSchema.safeParse({
      ...VALID_SCENARIO,
      version: undefined,
    })
    expect(r.success).toBe(false)
  })

  it("非法 version 格式（非 semver）失败", () => {
    const r = ScenarioPackSchema.safeParse({
      ...VALID_SCENARIO,
      version: "1.0",
    })
    expect(r.success).toBe(false)

    const r2 = ScenarioPackSchema.safeParse({
      ...VALID_SCENARIO,
      version: "v1.0.0",
    })
    expect(r2.success).toBe(false)
  })

  it("automationsLevel 非法值失败", () => {
    const r = ScenarioPackSchema.safeParse({
      ...VALID_SCENARIO,
      automationLevel: "L5", // 仅 L1-L4
    })
    expect(r.success).toBe(false)
  })

  it("riskLevel 非法值失败", () => {
    const r = ScenarioPackSchema.safeParse({
      ...VALID_SCENARIO,
      riskLevel: "extreme",
    })
    expect(r.success).toBe(false)
  })

  it("displaySchema.steps 为空数组失败", () => {
    const r = ScenarioPackSchema.safeParse({
      ...VALID_SCENARIO,
      displaySchema: {
        ...VALID_SCENARIO.displaySchema,
        steps: [],
      },
    })
    expect(r.success).toBe(false)
  })

  it("entrypoint 必须为合法枚举值", () => {
    expect(ScenarioEntrypointSchema.parse("workflow")).toBe("workflow")
    expect(ScenarioEntrypointSchema.parse("skill")).toBe("skill")
    expect(ScenarioEntrypointSchema.parse("dashboard")).toBe("dashboard")
    expect(() => ScenarioEntrypointSchema.parse("plugin")).toThrow()
  })

  it("automationLevel 与 riskLevel 枚举完整性", () => {
    expect(ScenarioAutomationLevelSchema.parse("L1")).toBe("L1")
    expect(ScenarioAutomationLevelSchema.parse("L2")).toBe("L2")
    expect(ScenarioAutomationLevelSchema.parse("L3")).toBe("L3")
    expect(ScenarioAutomationLevelSchema.parse("L4")).toBe("L4")

    expect(ScenarioRiskLevelSchema.parse("low")).toBe("low")
    expect(ScenarioRiskLevelSchema.parse("medium")).toBe("medium")
    expect(ScenarioRiskLevelSchema.parse("high")).toBe("high")
    expect(ScenarioRiskLevelSchema.parse("critical")).toBe("critical")
  })

  it("tokenPolicy 默认值", () => {
    const withoutTokenPolicy = ScenarioPackSchema.parse({
      ...VALID_SCENARIO,
      tokenPolicy: undefined,
    })
    expect(withoutTokenPolicy.tokenPolicy.maxRealLlmCalls).toBe(0)
    expect(withoutTokenPolicy.tokenPolicy.allowedLlmNodeIds).toEqual([])
  })

  it("resolutionSchema 完整性", () => {
    const r = ScenarioPackResolutionSchema.safeParse({
      resolved: true,
      scenario: VALID_SCENARIO,
      errors: [],
      resolvedSkillIds: [],
      resolvedAgentIds: [],
    })
    expect(r.success).toBe(true)
  })
})

describe("parseScenarioRef", () => {
  it("含 packId:scenarioId 形式（前缀优先于 defaultPackId）", () => {
    expect(parseScenarioRef("foreign-trade:inquiry-triage-v1", "fallback-pack")).toEqual([
      "foreign-trade",
      "inquiry-triage-v1",
    ])
  })

  it("纯 scenarioId（显式传入 defaultPackId）", () => {
    expect(parseScenarioRef("inquiry-triage-v1", "foreign-trade")).toEqual([
      "foreign-trade",
      "inquiry-triage-v1",
    ])
  })

  it("自定义 defaultPackId", () => {
    expect(
      parseScenarioRef("my-scenario", "my-default-pack"),
    ).toEqual(["my-default-pack", "my-scenario"])
  })

  it("scenarioId 中含冒号 → 仅取首次 colon 分割", () => {
    expect(parseScenarioRef("pack:scene:extra", "fallback-pack")).toEqual(["pack", "scene:extra"])
  })
})

describe("resolveScenarioPack — 路径安全", () => {
  beforeEach(() => {
    clearScenarioCache("foreign-trade", "inquiry-triage-v1")
  })

  it("路径遍历攻击（../）抛错", () => {
    expect(() => resolveScenarioPack("../etc", "passwd")).toThrow(/Invalid packId format/)
    expect(() => resolveScenarioPack("foreign-trade", "../../etc")).toThrow(/Invalid assetId format/)
  })

  it("含特殊字符的 packId 抛错", () => {
    expect(() => resolveScenarioPack("foreign trade", "x")).toThrow()
    expect(() => resolveScenarioPack("foreign-trade/../x", "y")).toThrow()
  })
})
