// @vitest-environment node
/**
 * 消耗计价单源单测（RMB 现金透明化）
 *
 * 覆盖：报价公式（目录价 × 汇率 × 1+20% 损耗）/ 未知模型回退 /
 * USD 基准回补换算 / 格式化 / env 覆盖（服务端）
 */
import { afterEach, describe, expect, it } from "vitest"

import {
  cnyFromUsdBase,
  DEFAULT_OVERHEAD_RATE,
  DEFAULT_USD_TO_CNY,
  formatCny,
  quoteStudioBilling,
  resolveOverheadRate,
  resolveUsdToCny,
} from "@/lib/studio-billing"

afterEach(() => {
  delete process.env.STUDIO_USD_TO_CNY
  delete process.env.STUDIO_OVERHEAD_RATE
})

describe("quoteStudioBilling（目录价 × 汇率 × 1+损耗）", () => {
  it("图像模型：flare 0.11 USD → ¥0.95/张（0.11×7.2×1.2）", () => {
    const quote = quoteStudioBilling({ modelId: "gpt-image-2-5-flare", count: 1 })
    expect(quote).not.toBeNull()
    expect(quote?.unitOfficialUsd).toBe(0.11)
    expect(quote?.fxRate).toBe(DEFAULT_USD_TO_CNY)
    expect(quote?.overheadRate).toBe(DEFAULT_OVERHEAD_RATE)
    expect(quote?.unitCny).toBeCloseTo(0.9504, 4)
    expect(quote?.totalCny).toBeCloseTo(0.9504, 4)
  })

  it("视频模型：seedance-2-5-edit 0.35 USD → ¥3.02/条；数量 3 小计", () => {
    const quote = quoteStudioBilling({ modelId: "seedance-2-5-edit", count: 3 })
    expect(quote?.unitCny).toBeCloseTo(0.35 * 7.2 * 1.2, 4)
    expect(quote?.count).toBe(3)
    expect(quote?.totalCny).toBeCloseTo(0.35 * 7.2 * 1.2 * 3, 4)
  })

  it("未知模型返回 null（调用方回退缺省模型价）", () => {
    expect(quoteStudioBilling({ modelId: "not-a-model", count: 1 })).toBeNull()
  })

  it("数量钳制 ≥1", () => {
    const quote = quoteStudioBilling({ modelId: "gpt-image-2", count: 0 })
    expect(quote?.count).toBe(1)
  })
})

describe("cnyFromUsdBase（历史 USD 基准回补）", () => {
  it("usd × 汇率 × 1+损耗", () => {
    expect(cnyFromUsdBase(1)).toBeCloseTo(7.2 * 1.2, 4)
    expect(cnyFromUsdBase(0.19)).toBeCloseTo(0.19 * 7.2 * 1.2, 4)
    expect(cnyFromUsdBase(0)).toBe(0)
  })
})

describe("env 覆盖（服务端口径）", () => {
  it("STUDIO_USD_TO_CNY / STUDIO_OVERHEAD_RATE 生效；非法值回落缺省", () => {
    process.env.STUDIO_USD_TO_CNY = "7.0"
    process.env.STUDIO_OVERHEAD_RATE = "0.3"
    expect(resolveUsdToCny()).toBe(7.0)
    expect(resolveOverheadRate()).toBe(0.3)
    expect(cnyFromUsdBase(1)).toBeCloseTo(7.0 * 1.3, 4)

    process.env.STUDIO_USD_TO_CNY = "abc"
    process.env.STUDIO_OVERHEAD_RATE = "-1"
    expect(resolveUsdToCny()).toBe(DEFAULT_USD_TO_CNY)
    expect(resolveOverheadRate()).toBe(DEFAULT_OVERHEAD_RATE)
  })

  it("损耗率 >1 钳制为 1", () => {
    process.env.STUDIO_OVERHEAD_RATE = "2"
    expect(resolveOverheadRate()).toBe(1)
  })
})

describe("formatCny", () => {
  it("¥ 两位小数；负数钳 0", () => {
    expect(formatCny(0.9504)).toBe("¥0.95")
    expect(formatCny(3.024)).toBe("¥3.02")
    expect(formatCny(-1)).toBe("¥0.00")
  })
})
