/**
 * B2 契约测试：OS 版本口径与行业包兼容性（双读）
 */
import { describe, it, expect } from "vitest"
import {
  OS_API_VERSION,
  OS_VERSION,
  OS_VERSION_CONTRACT_VERSION,
  PackOsCompatibilitySchema,
  checkPackOsCompatibility,
  compareSemver,
  isSemver,
  isVersionInRange,
  resolvePackOsRange,
} from "../os-version"

describe("OS 版本口径", () => {
  it("OS_API_VERSION 为合法 semver 且当前为 1.0.0", () => {
    expect(isSemver(OS_API_VERSION)).toBe(true)
    expect(OS_API_VERSION).toBe("1.0.0")
  })

  it("OS_VERSION / OS_VERSION_CONTRACT_VERSION 为合法 semver", () => {
    expect(isSemver(OS_VERSION)).toBe(true)
    expect(isSemver(OS_VERSION_CONTRACT_VERSION)).toBe(true)
  })
})

describe("compareSemver", () => {
  it("逐段比较 major/minor/patch", () => {
    expect(compareSemver("1.2.3", "1.2.3")).toBe(0)
    expect(compareSemver("2.0.0", "1.9.9")).toBe(1)
    expect(compareSemver("1.2.2", "1.2.3")).toBe(-1)
  })

  it("非法 semver 直接抛错（fail-closed）", () => {
    expect(() => compareSemver("1.2", "1.2.3")).toThrow()
    expect(() => compareSemver("1.2.3", "v1.2.3")).toThrow()
  })
})

describe("isVersionInRange", () => {
  const range = { min: "1.0.0", max: "2.0.0" }
  it("包含边界值", () => {
    expect(isVersionInRange("1.0.0", range)).toBe(true)
    expect(isVersionInRange("2.0.0", range)).toBe(true)
    expect(isVersionInRange("1.5.0", range)).toBe(true)
  })
  it("区间外返回 false", () => {
    expect(isVersionInRange("0.9.9", range)).toBe(false)
    expect(isVersionInRange("2.0.1", range)).toBe(false)
  })
})

describe("resolvePackOsRange（双读优先级）", () => {
  const osRange = { min: "1.0.0", max: "2.0.0" }
  const legacyRange = { min: "0.12.0", max: "4.0.0" }

  it("优先 compatibleOsVersion", () => {
    expect(
      resolvePackOsRange({
        compatibleOsVersion: osRange,
        compatibleHermesApi: legacyRange,
      }),
    ).toEqual({ range: osRange, source: "os" })
  })

  it("缺失新字段时回退 compatibleHermesApi", () => {
    expect(resolvePackOsRange({ compatibleHermesApi: legacyRange })).toEqual({
      range: legacyRange,
      source: "legacy",
    })
  })

  it("两者缺失返回 missing", () => {
    expect(resolvePackOsRange({})).toEqual({ range: null, source: "missing" })
  })
})

describe("checkPackOsCompatibility", () => {
  it("新字段命中 → 兼容", () => {
    const result = checkPackOsCompatibility({
      manifest: { compatibleOsVersion: { min: "1.0.0", max: "2.0.0" } },
    })
    expect(result.compatible).toBe(true)
    expect(result.source).toBe("os")
    expect(result.failures).toEqual([])
  })

  it("仅存量字段时回退并命中 → 兼容", () => {
    const result = checkPackOsCompatibility({
      manifest: { compatibleHermesApi: { min: "0.12.0", max: "4.0.0" } },
    })
    expect(result.compatible).toBe(true)
    expect(result.source).toBe("legacy")
  })

  it("区间不含当前 OS API 版本 → 不兼容并给出原因", () => {
    const result = checkPackOsCompatibility({
      manifest: { compatibleOsVersion: { min: "2.0.0", max: "3.0.0" } },
      currentOsApiVersion: "1.0.0",
    })
    expect(result.compatible).toBe(false)
    expect(result.failures[0]).toContain("OS API")
  })

  it("两者都缺失 → fail-closed 不兼容", () => {
    const result = checkPackOsCompatibility({ manifest: {} })
    expect(result.compatible).toBe(false)
    expect(result.source).toBe("missing")
    expect(result.range).toBeNull()
    expect(result.failures[0]).toContain("compatibleOsVersion")
  })
})

describe("PackOsCompatibilitySchema", () => {
  const osRange = { min: "1.0.0", max: "2.0.0" }
  const legacyRange = { min: "0.12.0", max: "4.0.0" }

  it("只声明新字段通过", () => {
    expect(() =>
      PackOsCompatibilitySchema.parse({ compatibleOsVersion: osRange }),
    ).not.toThrow()
  })

  it("只声明存量字段通过（双读兼容）", () => {
    expect(() =>
      PackOsCompatibilitySchema.parse({ compatibleHermesApi: legacyRange }),
    ).not.toThrow()
  })

  it("两者都不声明被拒", () => {
    expect(() => PackOsCompatibilitySchema.parse({})).toThrow()
  })

  it("非法区间格式被拒", () => {
    expect(() =>
      PackOsCompatibilitySchema.parse({ compatibleOsVersion: "1.0.0" }),
    ).toThrow()
  })
})
