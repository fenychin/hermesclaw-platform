/**
 * IndustryManifest 契约测试（CLAUDE.md §6.2-§6.3 行业包清单）。
 *
 * 测试范围：schema 校验 / 兼容性声明 / 迁移规则 / 目录完整性。
 */
import { describe, it, expect } from "vitest"
import {
  IndustryManifestSchema,
  MigrationRuleSchema,
  IndustryDirectorySchema,
  RuntimeModuleDeclarationSchema,
  INDUSTRY_MANIFEST_VERSION,
} from "../industry-manifest"

describe("MigrationRule", () => {
  const valid = {
    fromVersion: "1.0.0",
    toVersion: "2.0.0",
    description: "AgentPolicy 字段重构：canDo 从 string[] 改为 ActionDef[]",
    breaking: true,
    rollbackStrategy: "回滚至 1.0.0 并恢复旧 AgentPolicy 结构",
  }

  it("合法 payload 通过", () => {
    expect(() => MigrationRuleSchema.parse(valid)).not.toThrow()
  })

  it("breaking 缺省为 false", () => {
    const { breaking, ...rest } = valid
    expect(MigrationRuleSchema.parse(rest).breaking).toBe(false)
  })
})

describe("IndustryDirectory", () => {
  it("全部目录缺省为 false", () => {
    const parsed = IndustryDirectorySchema.parse({})
    expect(parsed.agents).toBe(false)
    expect(parsed.workflows).toBe(false)
    expect(parsed.skills).toBe(false)
    expect(parsed.knowledge).toBe(false)
    expect(parsed.connectors).toBe(false)
    expect(parsed.schemas).toBe(false)
    expect(parsed.dashboards).toBe(false)
    expect(parsed.evalRules).toBe(false)
  })
})

describe("IndustryManifest（行业包清单）", () => {
  const valid = {
    packId: "pack-foreign-trade",
    name: "外贸行业包",
    version: "1.0.0",
    industry: "foreign-trade",
    description: "外贸行业智能体配置：询盘处理、报价生成、客户跟进",
    author: "HermesClaw Team",
    compatibleHermesApi: { min: "1.0.0", max: "2.0.0" },
    compatibleRuntimeApi: { min: "1.0.0", max: "2.0.0" },
    dependencies: [],
    migrationRules: [],
    directories: {
      agents: true,
      workflows: true,
      skills: true,
      knowledge: true,
      connectors: true,
      schemas: true,
      dashboards: false,
      evalRules: true,
    },
    languages: ["zh-CN", "en-US"],
    status: "active" as const,
    createdAt: "2026-06-13T12:00:00.000Z",
    updatedAt: "2026-06-13T12:00:00.000Z",
    version_field: INDUSTRY_MANIFEST_VERSION,
  }

  it("合法 payload 通过", () => {
    expect(() => IndustryManifestSchema.parse(valid)).not.toThrow()
  })

  it("序列化 round-trip 一致", () => {
    const restored = IndustryManifestSchema.parse(JSON.parse(JSON.stringify(valid)))
    expect(restored.packId).toBe("pack-foreign-trade")
    expect(restored.compatibleHermesApi?.min).toBe("1.0.0")
    expect(restored.directories.agents).toBe(true)
    expect(restored.criticalActionTypes).toEqual([])
  })

  it("criticalActionTypes 可选且可声明", () => {
    const withCritical = IndustryManifestSchema.parse({
      ...valid,
      criticalActionTypes: ["trade.send-quotation", "trade.sign-contract"],
    })
    expect(withCritical.criticalActionTypes).toEqual([
      "trade.send-quotation",
      "trade.sign-contract",
    ])
  })

  it("缺必备字段被拒", () => {
    expect(() => IndustryManifestSchema.parse({})).toThrow()
    expect(() => IndustryManifestSchema.parse({ packId: "x" })).toThrow()
  })

  it("非法 status 被拒", () => {
    expect(() =>
      IndustryManifestSchema.parse({ ...valid, status: "deleted" }),
    ).toThrow()
  })

  it("缺省值生效", () => {
    const minimal = {
      packId: "pack-min",
      name: "最小包",
      version: "1.0.0",
      industry: "test",
      compatibleHermesApi: { min: "1.0.0", max: "1.0.0" },
      compatibleRuntimeApi: { min: "1.0.0", max: "1.0.0" },
      createdAt: "2026-06-13T12:00:00.000Z",
      updatedAt: "2026-06-13T12:00:00.000Z",
      version_field: INDUSTRY_MANIFEST_VERSION,
    }
    const parsed = IndustryManifestSchema.parse(minimal)
    expect(parsed.description).toBe("")
    expect(parsed.author).toBe("")
    expect(parsed.dependencies).toEqual([])
    expect(parsed.languages).toEqual(["zh-CN"])
    expect(parsed.status).toBe("draft")
    expect(parsed.criticalActionTypes).toEqual([])
  })

  it("不兼容的 API 版本区间格式被拒", () => {
    expect(() =>
      IndustryManifestSchema.parse({
        ...valid,
        compatibleHermesApi: "1.0.0", // 应为 { min, max } 对象
      }),
    ).toThrow()
  })

  it("只声明 compatibleOsVersion 可通过（v1.3.0 双读）", () => {
    const rest: Record<string, unknown> = { ...valid }
    delete rest.compatibleHermesApi
    const parsed = IndustryManifestSchema.parse({
      ...rest,
      compatibleOsVersion: { min: "1.0.0", max: "2.0.0" },
    })
    expect(parsed.compatibleOsVersion?.min).toBe("1.0.0")
    expect(parsed.compatibleHermesApi).toBeUndefined()
  })

  it("compatibleOsVersion 与兼容旧字段都缺失被拒（fail-closed）", () => {
    const rest: Record<string, unknown> = { ...valid }
    delete rest.compatibleHermesApi
    expect(() => IndustryManifestSchema.parse(rest)).toThrow()
  })

  it("compatibleOsVersion 格式非法被拒", () => {
    expect(() =>
      IndustryManifestSchema.parse({
        ...valid,
        compatibleOsVersion: "1.0.0",
      }),
    ).toThrow()
  })
})

describe("RuntimeModuleDeclaration（Phase 6 P6-4 src/ 运行时资产契约）", () => {
  const validDecl = {
    module: "handlers/inquiry-handler",
    kind: "handler",
    consumer: "/api/inquiries",
    description: "询盘列表/创建业务 handler",
  }

  it("合法声明通过", () => {
    expect(() => RuntimeModuleDeclarationSchema.parse(validDecl)).not.toThrow()
  })

  it("consumer/description 缺省为空字符串（向后兼容）", () => {
    const { consumer, description, ...rest } = validDecl
    const parsed = RuntimeModuleDeclarationSchema.parse(rest)
    expect(parsed.consumer).toBe("")
    expect(parsed.description).toBe("")
  })

  it("空 module 被拒", () => {
    expect(() =>
      RuntimeModuleDeclarationSchema.parse({ ...validDecl, module: "" }),
    ).toThrow()
  })

  it("非法 kind 被拒（仅允许 handler/growth/view-helper/policy/engine）", () => {
    expect(() =>
      RuntimeModuleDeclarationSchema.parse({ ...validDecl, kind: "route" }),
    ).toThrow()
  })

  it("全部合法 kind 均通过", () => {
    for (const kind of ["handler", "growth", "view-helper", "policy", "engine"]) {
      expect(() =>
        RuntimeModuleDeclarationSchema.parse({ ...validDecl, kind }),
      ).not.toThrow()
    }
  })
})

describe("IndustryManifest.runtimeModules（P6-4 契约字段）", () => {
  const valid = {
    packId: "pack-foreign-trade",
    name: "外贸行业包",
    version: "1.0.0",
    industry: "foreign-trade",
    description: "外贸行业智能体配置",
    author: "HermesClaw Team",
    compatibleHermesApi: { min: "1.0.0", max: "2.0.0" },
    compatibleRuntimeApi: { min: "1.0.0", max: "2.0.0" },
    dependencies: [],
    migrationRules: [],
    directories: {
      agents: true,
      workflows: true,
      skills: true,
      knowledge: true,
      connectors: true,
      schemas: true,
      dashboards: false,
      evalRules: true,
    },
    languages: ["zh-CN", "en-US"],
    status: "active" as const,
    createdAt: "2026-06-13T12:00:00.000Z",
    updatedAt: "2026-06-13T12:00:00.000Z",
    version_field: INDUSTRY_MANIFEST_VERSION,
  }

  it("未声明 runtimeModules 时缺省为 []（v1.1.0 非破坏性演进）", () => {
    const parsed = IndustryManifestSchema.parse(valid)
    expect(parsed.runtimeModules).toEqual([])
  })

  it("可声明多个运行时模块并 round-trip 保留", () => {
    const runtimeModules = [
      {
        module: "handlers/inquiry-handler",
        kind: "handler",
        consumer: "/api/inquiries",
        description: "询盘 handler",
      },
      {
        module: "growth-content",
        kind: "growth",
        consumer: "pack-modules.loadGrowthContent",
        description: "内容工厂纯逻辑",
      },
    ]
    const parsed = IndustryManifestSchema.parse({ ...valid, runtimeModules })
    expect(parsed.runtimeModules).toHaveLength(2)
    expect(parsed.runtimeModules[0].module).toBe("handlers/inquiry-handler")
    expect(parsed.runtimeModules[1].kind).toBe("growth")
  })

  it("模块声明缺 module 字段被拒", () => {
    expect(() =>
      IndustryManifestSchema.parse({
        ...valid,
        runtimeModules: [{ kind: "handler" }],
      }),
    ).toThrow()
  })

  it("模块声明非法 kind 被拒", () => {
    expect(() =>
      IndustryManifestSchema.parse({
        ...valid,
        runtimeModules: [
          { module: "handlers/x", kind: "unknown-kind" },
        ],
      }),
    ).toThrow()
  })
})
