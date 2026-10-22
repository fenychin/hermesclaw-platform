// @vitest-environment node
import { describe, it, expect } from "vitest"
import { checkBrandCompliance } from "../brand-compliance"

const BRANDKIT_TERMS = {
  disallowedTerms: ["特效药", "根治", "cures cancer"],
  sensitiveClaims: ["FDA 认证", "medical grade"],
}

describe("checkBrandCompliance（品牌合规禁用词校验，P3/P4 校验链输入）", () => {
  it("路径一：中文禁用词命中 → blocked=true 且记录命中词", () => {
    const result = checkBrandCompliance("本品是根治脱发的特效药，七天见效", {
      disallowedTerms: ["特效药", "根治"],
      sensitiveClaims: [],
    })

    expect(result.blocked).toBe(true)
    expect(result.matched).toEqual(["特效药", "根治"])
    expect(result.matchedSensitiveClaims).toEqual([])
  })

  it("路径二：英文禁用词大小写不敏感命中 → blocked=true", () => {
    const result = checkBrandCompliance("This cream CURES CANCER overnight, buy now!", {
      disallowedTerms: ["cures cancer"],
      sensitiveClaims: [],
    })

    expect(result.blocked).toBe(true)
    expect(result.matched).toEqual(["cures cancer"])
  })

  it("路径三：合法文案无任何命中 → blocked=false，双数组为空", () => {
    const result = checkBrandCompliance("温和修护屏障，适合日常护理", {
      disallowedTerms: ["特效药", "根治"],
      sensitiveClaims: ["FDA 认证"],
    })

    expect(result.blocked).toBe(false)
    expect(result.matched).toEqual([])
    expect(result.matchedSensitiveClaims).toEqual([])
  })

  it("sensitiveClaims 命中 → blocked=true 且记录敏感主张", () => {
    const result = checkBrandCompliance("我们是 medical grade 设备厂商", {
      disallowedTerms: [],
      sensitiveClaims: ["medical grade"],
    })

    expect(result.blocked).toBe(true)
    expect(result.matched).toEqual([])
    expect(result.matchedSensitiveClaims).toEqual(["medical grade"])
  })

  it("disallowedTerms 与 sensitiveClaims 同时命中 → 双数组各自记录", () => {
    const result = checkBrandCompliance("特效药，而且我们拿到 FDA 认证", BRANDKIT_TERMS)

    expect(result.blocked).toBe(true)
    expect(result.matched).toEqual(["特效药"])
    expect(result.matchedSensitiveClaims).toEqual(["FDA 认证"])
  })

  it("BrandKit 未配置词库（Json 可空 null）→ 不抛错且放行", () => {
    const result = checkBrandCompliance("任意文案", {
      disallowedTerms: null,
      sensitiveClaims: null,
    })

    expect(result.blocked).toBe(false)
    expect(result.matched).toEqual([])
  })

  it("词库字段是非数组脏数据（字符串/对象）→ 忽略且放行", () => {
    expect(
      checkBrandCompliance("任意文案", { disallowedTerms: "特效药", sensitiveClaims: {} })
    ).toMatchObject({ blocked: false })
  })

  it("词库数组内空串与非字符串项被忽略，不产生误杀", () => {
    const result = checkBrandCompliance("温和修护屏障", {
      disallowedTerms: ["", 42, null, "  ", "特效药"] as unknown as string[],
      sensitiveClaims: [undefined] as unknown as string[],
    })

    expect(result.blocked).toBe(false)
    expect(result.matched).toEqual([])
  })

  it("术语两端的空白被裁剪后再匹配", () => {
    const result = checkBrandCompliance("这是特效药哦", {
      disallowedTerms: ["  特效药  "],
      sensitiveClaims: [],
    })

    expect(result.blocked).toBe(true)
    expect(result.matched).toEqual(["特效药"])
  })
})
