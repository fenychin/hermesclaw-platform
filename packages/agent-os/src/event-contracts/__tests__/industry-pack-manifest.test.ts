/**
 * IndustryPackManifest 契约测试 —— validateManifest
 *
 * 重点回归（2026-10-06）：纯资产模板包（asset-only pack）安装被
 * "capabilities must be a non-empty array" 阻断的修复 ——
 * capabilities 为空数组降为警告；缺失/非数组仍是错误。
 */
import { describe, it, expect } from "vitest"

import {
  MANIFEST_SCHEMA_VERSION,
  validateManifest,
} from "../industry-pack-manifest"

/** 构造一个最小合法 manifest（可按用例覆写字段） */
function baseManifest(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    manifestVersion: MANIFEST_SCHEMA_VERSION,
    packId: "test-pack",
    packName: "Test Pack",
    packVersion: "1.0.0",
    description: "test",
    author: "tester",
    license: "MIT",
    tags: ["test"],
    targetIndustry: "general",
    capabilities: [],
    dependencies: [],
    minHarnessCoreVersion: "1.0.0",
    changelog: "init",
    ...overrides,
  }
}

describe("validateManifest — capabilities 契约（2026-10-06 资产包放行）", () => {
  it("空数组 → 合法 + 警告（纯资产模板包）", () => {
    const r = validateManifest(baseManifest())
    expect(r.valid).toBe(true)
    expect(r.errors).toEqual([])
    expect(r.warnings.some((w) => w.includes("capabilities is an empty array"))).toBe(true)
  })

  it("缺失 capabilities → 仍然错误（结构性违规）", () => {
    const m = baseManifest()
    delete m.capabilities
    const r = validateManifest(m)
    expect(r.valid).toBe(false)
    expect(r.errors.some((e) => e.includes("capabilities must be an array"))).toBe(true)
  })

  it("capabilities 非数组（如 boolean，行业包 directories 误用形态）→ 错误", () => {
    const r = validateManifest(baseManifest({ capabilities: false }))
    expect(r.valid).toBe(false)
    expect(r.errors.some((e) => e.includes("capabilities must be an array"))).toBe(true)
  })

  it("非空 capabilities 且字段合法 → 合法且无 capabilities 警告", () => {
    const r = validateManifest(
      baseManifest({
        capabilities: [
          {
            id: "skill-demo",
            type: "skill",
            displayName: "Demo",
            description: "",
            version: "1.0.0",
            inputSchema: {},
            outputSchema: {},
            tags: [],
            changelog: "init",
          },
        ],
      }),
    )
    expect(r.valid).toBe(true)
    expect(r.warnings.some((w) => w.includes("capabilities"))).toBe(false)
  })

  it("非空 capabilities 的既有校验不被削弱：重复 id / 非法 type / 非法 semver 仍报错", () => {
    const r = validateManifest(
      baseManifest({
        capabilities: [
          { id: "dup", type: "skill", version: "1.0.0" },
          { id: "dup", type: "skill", version: "1.0.0" },
          { id: "bad-type", type: "template", version: "1.0.0" },
          { id: "bad-semver", type: "workflow", version: "not-semver" },
        ],
      }),
    )
    expect(r.valid).toBe(false)
    expect(r.errors.some((e) => e.includes("Duplicate capability id: dup"))).toBe(true)
    expect(r.errors.some((e) => e.includes("bad-type") && e.includes("type must be"))).toBe(true)
    expect(r.errors.some((e) => e.includes("bad-semver") && e.includes("semver"))).toBe(true)
  })
})
