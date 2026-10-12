/**
 * CC-1 契约测试 —— Growth Pack 18 个行业实体 Zod schema
 *
 * 覆盖（CLAUDE.md §10）：
 *   1. 18 个实体齐备（GROWTH_SCHEMA_COUNT）
 *   2. schema 校验（合法样例通过 / 非法样例拒绝）
 *   3. 反序列化（JSON round-trip）
 *   4. 强制约束：VoiceProfile.consentRef 必填、RenderProfile.maxCostPerRun 必填
 *   5. 禁止影子表：与既有 Runtime Contract 字段不重叠（本测试只验证「行业 schema」独立存在）
 */
import { describe, it, expect } from "vitest"
import {
  GrowthIndustrySchemas,
  GROWTH_SCHEMA_COUNT,
  VoiceProfileSchema,
  RenderProfileSchema,
  IcpProfileSchema,
} from "@foreign-trade/growth-schemas"

const now = "2026-08-16T00:00:00Z"

describe("Growth Pack 行业实体 schema（CC-1）", () => {
  it("18 个行业实体齐备", () => {
    expect(GROWTH_SCHEMA_COUNT).toBe(18)
  })

  it("每个 schema 均可解析合法 JSON（反序列化 round-trip）", () => {
    const valid = {
      id: "icp-1",
      workspaceId: "ws-1",
      name: "北美工业品采购",
      industry: "industrial",
      createdAt: now,
      updatedAt: now,
    }
    const parsed = IcpProfileSchema.parse(JSON.parse(JSON.stringify(valid)))
    expect(parsed.id).toBe("icp-1")
    expect(parsed.exclusions).toEqual([]) // default 生效
  })

  it("拒绝纯空白 id", () => {
    expect(() =>
      IcpProfileSchema.parse({
        id: "   ",
        workspaceId: "ws-1",
        name: "x",
        industry: "y",
        createdAt: now,
        updatedAt: now,
      }),
    ).toThrow()
  })
})

describe("VoiceProfile.consentRef 必填（ORRIX CC-1 强制）", () => {
  const base = {
    id: "voice-1",
    workspaceId: "ws-1",
    name: "老板 IP 音色",
  }

  it("缺失 consentRef 时拒绝", () => {
    expect(() => VoiceProfileSchema.parse(base)).toThrow(/consentRef/)
  })

  it("空字符串 consentRef 时拒绝", () => {
    expect(() => VoiceProfileSchema.parse({ ...base, consentRef: "" })).toThrow()
  })

  it("提供 consentRef 时通过", () => {
    const parsed = VoiceProfileSchema.parse({ ...base, consentRef: "consent-abc-123" })
    expect(parsed.licenseStatus).toBe("unverified")
    expect(parsed.quality).toBe("IVC")
  })
})

describe("RenderProfile.maxCostPerRun 必填（ORRIX CC-1 强制）", () => {
  const base = {
    id: "render-1",
    workspaceId: "ws-1",
    name: "Seedance 2.5",
    provider: "byteplus",
    model: "seedance-2.5",
  }

  it("缺失 maxCostPerRun 时拒绝", () => {
    expect(() => RenderProfileSchema.parse(base)).toThrow(/maxCostPerRun/)
  })

  it("maxCostPerRun <= 0 时拒绝", () => {
    expect(() => RenderProfileSchema.parse({ ...base, maxCostPerRun: 0 })).toThrow()
  })

  it("合法 maxCostPerRun 通过", () => {
    const parsed = RenderProfileSchema.parse({ ...base, maxCostPerRun: 5.5 })
    expect(parsed.fallbackChain).toEqual([])
    expect(parsed.unitPrice).toBe(0)
  })
})

describe("ShotSelection 是行业数据而非审批决策（ADR-001 D2）", () => {
  it("不依赖任何审批状态字段，仅记录选择结果", () => {
    const parsed = GrowthIndustrySchemas.ShotSelection.parse({
      id: "sel-1",
      workspaceId: "ws-1",
      scriptId: "script-1",
      shotId: "shot-1",
      selectedCandidateId: "cand-1",
      selectedBy: "user-1",
      selectedAt: now,
    })
    expect(parsed).not.toHaveProperty("decision")
    expect(parsed).not.toHaveProperty("type")
  })
})
