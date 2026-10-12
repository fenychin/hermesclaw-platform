import { describe, it, expect } from "vitest"
import { loadIndustryManifest, validateRuntimeModules } from "../loader"
import type { RuntimeModuleDeclaration } from "../../event-contracts"

/**
 * Phase 6 P6-4：src/ 运行时模块契约校验测试
 *
 * 能力缝约定：@<packId>/<module> → industry-packs/<packId>/src/<module>.ts。
 * foreign-trade 包 manifest 已声明 6 个运行时模块（真实文件），作为正样本；
 * 负样本用手工构造的 manifest 验证缺失/非法路径的 fail-fast 行为。
 */
describe("validateRuntimeModules（P6-4 能力缝契约校验）", () => {
  it("foreign-trade 真实 manifest 声明的 6 个运行时模块全部存在 → 契约满足", () => {
    const manifest = loadIndustryManifest("foreign-trade")

    expect(manifest.runtimeModules).toHaveLength(6)

    const errors = validateRuntimeModules("foreign-trade", manifest)
    expect(errors).toEqual([])
  })

  it("声明的模块文件缺失 → 返回缺失错误（含 consumer 与路径）", () => {
    const manifest = {
      runtimeModules: [
        {
          module: "handlers/not-exist-handler",
          kind: "handler",
          consumer: "/api/demo",
          description: "不存在的模块",
        } as RuntimeModuleDeclaration,
      ],
    }

    const errors = validateRuntimeModules("foreign-trade", manifest)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain("handlers/not-exist-handler")
    expect(errors[0]).toContain("/api/demo")
    expect(errors[0]).toContain("src/handlers/not-exist-handler.ts")
  })

  it("模块路径含 ..（路径穿越攻击）→ 返回路径非法错误，不触碰文件系统", () => {
    const manifest = {
      runtimeModules: [
        {
          module: "../../etc/passwd",
          kind: "handler",
          consumer: "",
          description: "",
        } as RuntimeModuleDeclaration,
      ],
    }

    const errors = validateRuntimeModules("foreign-trade", manifest)
    expect(errors).toHaveLength(1)
    expect(errors[0]).toContain("路径非法")
  })

  it("未声明 runtimeModules（既有包向后兼容）→ 恒为空数组", () => {
    expect(validateRuntimeModules("foreign-trade", {})).toEqual([])
  })

  it("packId 非法（路径穿越）→ 抛出 packId 格式错误", () => {
    expect(() => validateRuntimeModules("../evil", {})).toThrow(/Invalid packId format/)
  })
})
