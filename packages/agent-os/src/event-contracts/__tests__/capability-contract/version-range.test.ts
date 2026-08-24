import { describe, it, expect } from "vitest"
import { satisfiesContractRange } from "../../capability-contract"

describe("satisfiesContractRange 匹配（≥5）", () => {
  it("^ 主版本内命中", () => {
    expect(satisfiesContractRange("1.2.3", "^1.0.0")).toBe(true)
    expect(satisfiesContractRange("1.9.9", "^1.0.0")).toBe(true)
    expect(satisfiesContractRange("1.0.0", "^1.0.0")).toBe(true)
  })

  it("~ 次版本内命中", () => {
    expect(satisfiesContractRange("1.2.3", "~1.2.0")).toBe(true)
    expect(satisfiesContractRange("1.2.9", "~1.2.0")).toBe(true)
  })

  it("精确命中", () => {
    expect(satisfiesContractRange("1.2.3", "1.2.3")).toBe(true)
  })

  it("区间命中", () => {
    expect(satisfiesContractRange("1.5.0", ">=1.0.0 <2.0.0")).toBe(true)
    expect(satisfiesContractRange("1.0.0", ">=1.0.0 <2.0.0")).toBe(true)
    expect(satisfiesContractRange("1.99.0", ">=1.0.0 <2.0.0")).toBe(true)
  })
})

describe("satisfiesContractRange 不匹配（≥5）", () => {
  it("^ 跨主版本不命中", () => {
    expect(satisfiesContractRange("2.0.0", "^1.0.0")).toBe(false)
    expect(satisfiesContractRange("0.9.0", "^1.0.0")).toBe(false)
  })

  it("~ 跨次版本不命中", () => {
    expect(satisfiesContractRange("1.3.0", "~1.2.0")).toBe(false)
    expect(satisfiesContractRange("2.2.0", "~1.2.0")).toBe(false)
  })

  it("精确不命中", () => {
    expect(satisfiesContractRange("1.2.4", "1.2.3")).toBe(false)
  })

  it("区间不命中", () => {
    expect(satisfiesContractRange("2.0.0", ">=1.0.0 <2.0.0")).toBe(false)
    expect(satisfiesContractRange("0.9.0", ">=1.0.0 <2.0.0")).toBe(false)
  })
})

describe("satisfiesContractRange 边界（≥5）", () => {
  it("^ 边界：主版本下限", () => {
    expect(satisfiesContractRange("1.0.0", "^1.0.0")).toBe(true)
  })

  it("~ 边界：次版本下限", () => {
    expect(satisfiesContractRange("1.2.0", "~1.2.0")).toBe(true)
  })

  it("区间边界：gte 下界含等号", () => {
    expect(satisfiesContractRange("1.0.0", ">=1.0.0 <2.0.0")).toBe(true)
  })

  it("区间边界：lt 上界不含等号", () => {
    expect(satisfiesContractRange("2.0.0", ">=1.0.0 <2.0.0")).toBe(false)
  })

  it("精确边界", () => {
    expect(satisfiesContractRange("1.2.3", "1.2.3")).toBe(true)
    expect(satisfiesContractRange("1.2.3", "1.2.4")).toBe(false)
  })

  it("非法 version 返回 false", () => {
    expect(satisfiesContractRange("not-a-version", "^1.0.0")).toBe(false)
  })

  it("空 range 返回 false", () => {
    expect(satisfiesContractRange("1.2.3", "   ")).toBe(false)
  })
})
