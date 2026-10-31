/**
 * B3.1 契约测试：Pack Runtime（操作白名单 / 强 schema 声明 / manifest 集成）
 */
import { describe, it, expect } from "vitest"
import {
  PACK_RUNTIME_CONTRACT_VERSION,
  PackOperationDeclarationSchema,
  PackSchemaDeclarationSchema,
} from "../pack-runtime"
import { IndustryManifestSchema, INDUSTRY_MANIFEST_VERSION } from "../industry-manifest"

describe("PACK_RUNTIME_CONTRACT_VERSION", () => {
  it("为合法 semver", () => {
    expect(PACK_RUNTIME_CONTRACT_VERSION).toMatch(/^\d+\.\d+\.\d+$/)
  })
})

describe("PackOperationDeclarationSchema", () => {
  it("合法操作声明通过并填充默认值", () => {
    const parsed = PackOperationDeclarationSchema.parse({
      operation: "inquiry.list",
    })
    expect(parsed.method).toBe("POST")
    expect(parsed.automationLevel).toBe("L1")
    expect(parsed.riskLevel).toBe("low")
    expect(parsed.description).toBe("")
  })

  it("允许 camelCase action（如 exchangeRate.list）", () => {
    expect(() =>
      PackOperationDeclarationSchema.parse({ operation: "exchangeRate.list" }),
    ).not.toThrow()
  })

  it("非法操作名被拒（无命名空间 / 大写开头 / 空格）", () => {
    for (const operation of ["list", "Inquiry.list", "inquiry list", "inquiry..list"]) {
      expect(() => PackOperationDeclarationSchema.parse({ operation })).toThrow()
    }
  })

  it("可声明 schema 引用与审计动作", () => {
    const parsed = PackOperationDeclarationSchema.parse({
      operation: "inquiry.create",
      method: "POST",
      description: "创建询盘",
      inputSchemaRef: "schema://orrix/ft/inquiry-create@1",
      automationLevel: "L2",
      riskLevel: "medium",
      auditAction: "pack.runtime.invoke",
    })
    expect(parsed.inputSchemaRef).toContain("inquiry-create")
    expect(parsed.riskLevel).toBe("medium")
  })
})

describe("PackSchemaDeclarationSchema", () => {
  it("合法表声明通过", () => {
    const parsed = PackSchemaDeclarationSchema.parse({
      table: "inquiries",
      columns: [
        { name: "workspaceId", type: "String" },
        { name: "priority", type: "String", required: false },
      ],
    })
    expect(parsed.columns).toHaveLength(2)
    expect(parsed.columns[0]?.required).toBe(true)
  })

  it("允许 BigInt / Decimal / Bytes 列类型（v1.1.0）", () => {
    const parsed = PackSchemaDeclarationSchema.parse({
      table: "analytics_metrics",
      columns: [
        { name: "workspaceId", type: "String" },
        { name: "views", type: "BigInt" },
        { name: "amount", type: "Decimal", required: false },
        { name: "checksum", type: "Bytes", required: false },
      ],
    })
    expect(parsed.columns[1]?.type).toBe("BigInt")
  })

  it("非法列类型被拒", () => {
    expect(() =>
      PackSchemaDeclarationSchema.parse({
        table: "inquiries",
        columns: [{ name: "workspaceId", type: "UUID" }],
      }),
    ).toThrow()
  })

  it("空列声明被拒", () => {
    expect(() =>
      PackSchemaDeclarationSchema.parse({ table: "inquiries", columns: [] }),
    ).toThrow()
  })
})

describe("IndustryManifest v1.4.0 — operations / schemaDeclarations", () => {
  const baseManifest = {
    packId: "demo-pack",
    name: "示例包",
    version: "1.0.0",
    industry: "demo",
    compatibleOsVersion: { min: "1.0.0", max: "2.0.0" },
    compatibleRuntimeApi: { min: "1.0.0", max: "2.0.0" },
    createdAt: "2026-10-21T00:00:00.000Z",
    updatedAt: "2026-10-21T00:00:00.000Z",
    version_field: INDUSTRY_MANIFEST_VERSION,
  }

  it("manifest 版本为 1.4.0", () => {
    expect(INDUSTRY_MANIFEST_VERSION).toBe("1.4.0")
  })

  it("未声明时缺省为空数组（非破坏性演进）", () => {
    const parsed = IndustryManifestSchema.parse(baseManifest)
    expect(parsed.operations).toEqual([])
    expect(parsed.schemaDeclarations).toEqual([])
  })

  it("可声明 operations 与 schemaDeclarations", () => {
    const parsed = IndustryManifestSchema.parse({
      ...baseManifest,
      operations: [
        { operation: "demo.ping", method: "GET", description: "健康检查" },
      ],
      schemaDeclarations: [
        { table: "demo_items", columns: [{ name: "workspaceId", type: "String" }] },
      ],
    })
    expect(parsed.operations).toHaveLength(1)
    expect(parsed.operations[0]?.operation).toBe("demo.ping")
    expect(parsed.schemaDeclarations[0]?.table).toBe("demo_items")
  })

  it("operation 不合法时 manifest 被拒", () => {
    expect(() =>
      IndustryManifestSchema.parse({
        ...baseManifest,
        operations: [{ operation: "Invalid Operation" }],
      }),
    ).toThrow()
  })
})
