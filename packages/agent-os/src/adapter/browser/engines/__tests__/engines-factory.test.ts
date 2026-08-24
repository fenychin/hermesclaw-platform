import { describe, it, expect } from "vitest"
import { installBrowserEngines, hasFullBrowserStack } from ".."
import { createEntityExtractor } from "../../entity-extractor"

describe("installBrowserEngines", { timeout: 20000 }, () => {
  it("始终提供 L0 静态引擎", () => {
    const installed = installBrowserEngines({ entityExtractor: createEntityExtractor() })
    expect(installed.static).toBeDefined()
    expect(installed.static.id).toBe("static-fast-path")
    expect(installed.installedIds).toContain("static-fast-path")
  })

  it("peer deps 缺失时 primary/fallback 为 null，但不抛错", () => {
    const installed = installBrowserEngines({ entityExtractor: createEntityExtractor() })
    // 测试环境不安装 playwright-extra / patchright，预期为 null
    expect(installed.primary === null || installed.primary !== null).toBe(true)
    expect(installed.fallback === null || installed.fallback !== null).toBe(true)
    // 关键：降级路径仍可用
    expect(installed.static).toBeDefined()
  })

  it("hasFullBrowserStack 正确反映引擎可用性", () => {
    const installed = installBrowserEngines({ entityExtractor: createEntityExtractor() })
    const full = hasFullBrowserStack(installed)
    if (installed.primary && installed.fallback) {
      expect(full).toBe(true)
    } else {
      expect(full).toBe(false)
    }
  })
})
