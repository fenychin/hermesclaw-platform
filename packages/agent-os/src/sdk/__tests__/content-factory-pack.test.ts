/**
 * B3.2a 契约/装载测试：content-factory 官方包 manifest 与 schemaDeclarations
 */
import { describe, it, expect } from "vitest"
import { loadIndustryManifest, validateRuntimeModules } from "../loader"
import { checkPackOsCompatibility } from "../../event-contracts"

describe("content-factory 包（B3.2a 数据层）", () => {
  it("manifest 可解析且兼容口径为新字段", () => {
    const manifest = loadIndustryManifest("content-factory")
    expect(manifest.packId).toBe("content-factory")
    expect(manifest.compatibleOsVersion).toBeDefined()
    expect(checkPackOsCompatibility({ manifest }).source).toBe("os")
  })

  it("声明 35 张 workspace 级包强 schema 表（内容工厂工作区表 29 + outbound/growth 6）", () => {
    const manifest = loadIndustryManifest("content-factory")
    // IndustryPack 为平台级内容模板目录、CompassProposal 为诊断/Compass 底座能力，均保留底座，不进包 schema。
    expect(manifest.schemaDeclarations).toHaveLength(35)
    const tables = manifest.schemaDeclarations.map((d) => d.table)
    expect(tables).toContain("campaigns")
    expect(tables).toContain("brand_kits")
    expect(tables).toContain("prospects")
    expect(tables).toContain("outreach_drafts")
    // 每张 workspace 级表都必须有 workspaceId（租户隔离）
    for (const declaration of manifest.schemaDeclarations) {
      expect(
        declaration.columns.some((column) => column.name === "workspaceId"),
        `${declaration.table} 缺少 workspaceId`,
      ).toBe(true)
    }
  })

  it("B3.2b-2 声明 5 个 operations（3 只读 + 2 写入），runtimeModules 仍为空", () => {
    const manifest = loadIndustryManifest("content-factory")
    expect(manifest.operations.map((op) => op.operation).sort()).toEqual([
      "brief.list",
      "campaign.create",
      "campaign.list",
      "campaign.transition",
      "script.list",
    ])
    expect(manifest.runtimeModules).toEqual([])
    expect(validateRuntimeModules("content-factory", manifest)).toEqual([])
  })
})
