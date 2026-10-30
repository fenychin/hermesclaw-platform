/**
 * B2 集成测试：装载器兼容性门禁双读（真实 foreign-trade 包）
 *
 * 验证：
 *   - 存量包（仅声明 compatibleHermesApi）在 B2 后仍可通过兼容门禁；
 *   - 检查结果同时暴露 osCompatible / compatibilitySource 等新字段；
 *   - OS API 版本落在声明区间外时拒绝。
 */
import { describe, it, expect } from "vitest"
import { loadIndustryManifest, validateIndustryPackCompatibility } from "../loader"

describe("validateIndustryPackCompatibility（B2 双读门禁）", () => {
  it("foreign-trade 包已声明 compatibleOsVersion → 使用新口径", () => {
    const manifest = loadIndustryManifest("foreign-trade")
    expect(manifest.compatibleOsVersion).toBeDefined()
    expect(manifest.compatibleHermesApi).toBeDefined()

    const result = validateIndustryPackCompatibility("foreign-trade", "1.0.0", "1.0.0")
    expect(result.passed).toBe(true)
    expect(result.osCompatible).toBe(true)
    expect(result.compatibilitySource).toBe("os")
    expect(result.osApiVersion).toBe("1.0.0")
    // 存量字段兼容：与 osCompatible 同值
    expect(result.hermesCompatible).toBe(true)
  })

  it("OS API 版本超出声明区间时失败并给出原因", () => {
    loadIndustryManifest("foreign-trade")
    const result = validateIndustryPackCompatibility("foreign-trade", "0.11.0", "1.0.0")
    expect(result.passed).toBe(false)
    expect(result.osCompatible).toBe(false)
    expect(result.failures.join("; ")).toContain("OS API")
  })
})
