import { describe, it, expect } from "vitest"
import {
  assertLifecycleTransition,
  CapabilityContractError,
  CAPABILITY_LIFECYCLE,
  type CapabilityLifecycle,
} from "../../capability-contract"

describe("合法生命周期转换（全部通过）", () => {
  const legal: Array<[CapabilityLifecycle, CapabilityLifecycle]> = [
    ["draft", "shadow"],
    ["shadow", "canary"],
    ["canary", "active"],
    ["active", "deprecated"],
    ["deprecated", "revoked"],
    ["revoked", "draft"],
  ]

  it.each(legal.map(([f, t]) => [`${f} → ${t}`, f, t]))("%s", (_l, f, t) => {
    expect(() => assertLifecycleTransition(f, t)).not.toThrow()
  })

  it("任意态可达 revoked", () => {
    for (const from of ["draft", "shadow", "canary", "active", "deprecated"] as const) {
      expect(() => assertLifecycleTransition(from, "revoked")).not.toThrow()
    }
  })
})

describe("非法生命周期转换（全部拒绝）", () => {
  const illegal: Array<[CapabilityLifecycle, CapabilityLifecycle]> = [
    ["draft", "active"], // 跳级
    ["draft", "canary"], // 跳级
    ["draft", "deprecated"], // 跳级
    ["shadow", "active"], // 跳级
    ["canary", "deprecated"], // 跳级
    ["active", "canary"], // 倒退
    ["active", "shadow"], // 倒退
    ["active", "draft"], // 倒退
    ["deprecated", "active"], // 复活
    ["deprecated", "canary"], // 复活
    ["revoked", "active"], // 直恢复
    ["revoked", "canary"], // 直恢复
    ["revoked", "shadow"], // 直恢复
    ["revoked", "deprecated"], // 直恢复
  ]

  it.each(illegal.map(([f, t]) => [`${f} → ${t}`, f, t]))("%s", (_l, f, t) => {
    expect(() => assertLifecycleTransition(f, t)).toThrow(CapabilityContractError)
  })

  it("非法转换抛出 CapabilityContractError 且带 code", () => {
    try {
      assertLifecycleTransition("draft", "active")
      throw new Error("should have thrown")
    } catch (e) {
      expect(e).toBeInstanceOf(CapabilityContractError)
      expect((e as CapabilityContractError).code).toBe("LIFECYCLE_TRANSITION_INVALID")
    }
  })
})

describe("生命周期枚举完整性", () => {
  it("CAPABILITY_LIFECYCLE 含 6 个状态", () => {
    expect(CAPABILITY_LIFECYCLE).toEqual([
      "draft",
      "shadow",
      "canary",
      "active",
      "deprecated",
      "revoked",
    ])
  })
})
