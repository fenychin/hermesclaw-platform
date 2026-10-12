import { describe, it, expect } from "vitest"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { dirname, resolve } from "node:path"
import { toCapabilityContractV1 } from "../../capability-contract"
import type { CapabilityRegistration } from "../../capability-registration"

const __dirname = dirname(fileURLToPath(import.meta.url))
const DIFF_REPORT_PATH = resolve(__dirname, "../../../../../../docs/n0/capability-registration-diff-report.md")

function makeLegacy(overrides: Partial<CapabilityRegistration> = {}): CapabilityRegistration {
  return {
    capabilityId: "cap_email",
    runtimeId: "runtime_1",
    displayName: "Email Connector",
    description: "发送邮件",
    version: "1.2.0",
    workspaceId: "workspace_1",
    name: "email",
    type: "connector",
    capabilityType: "connector",
    supportedActionTypes: ["send"],
    automationLevelCeiling: "L2",
    riskLevelCeiling: "medium",
    inputSchema: { to: "string" },
    outputSchema: { sent: "boolean" },
    tags: ["email", "outreach"],
    status: "active",
    healthStatus: "healthy",
    successCount: 10,
    failureCount: 2,
    avgLatencyMs: 120,
    lastHealthCheckAt: new Date("2026-08-01"),
    changelog: "v1.2.0",
    publishedAt: new Date("2026-08-01"),
    publishedBy: "admin",
    ...overrides,
  }
}

describe("toCapabilityContractV1 真实旧类型样本转换", () => {
  it("1:1 字段正确映射", () => {
    const { contract } = toCapabilityContractV1(makeLegacy())
    expect(contract.capabilityId).toBe("cap_email")
    expect(contract.contractVersion).toBe("1.2.0")
    expect(contract.displayName).toBe("Email Connector")
    expect(contract.description).toBe("发送邮件")
    expect(contract.discovery.intentTags).toEqual(["email", "outreach"])
  })

  it("status=active → lifecycle=active", () => {
    expect(toCapabilityContractV1(makeLegacy({ status: "active" })).contract.lifecycle).toBe("active")
  })

  it("status=draft → lifecycle=draft", () => {
    expect(toCapabilityContractV1(makeLegacy({ status: "draft" })).contract.lifecycle).toBe("draft")
  })

  it("status=deprecated → lifecycle=deprecated", () => {
    expect(toCapabilityContractV1(makeLegacy({ status: "deprecated" })).contract.lifecycle).toBe("deprecated")
  })

  it("status=yanked → lifecycle=revoked", () => {
    expect(toCapabilityContractV1(makeLegacy({ status: "yanked" })).contract.lifecycle).toBe("revoked")
  })

  it("status=available（无对应 lifecycle）→ 默认 draft", () => {
    expect(toCapabilityContractV1(makeLegacy({ status: "available" })).contract.lifecycle).toBe("draft")
  })
})

describe("unmappedFields 与 diff 报告表 B 一致", () => {
  const TABLE_B_FIELDS = [
    "name",
    "type",
    "capabilityType",
    "runtimeId",
    "workspaceId",
    "supportedActionTypes",
    "automationLevelCeiling",
    "riskLevelCeiling",
    "inputSchema",
    "outputSchema",
    "healthStatus",
    "successCount",
    "failureCount",
    "avgLatencyMs",
    "lastHealthCheckAt",
    "changelog",
    "publishedAt",
    "publishedBy",
  ]

  it("表 B 字段全部进入 unmappedFields（禁止静默丢弃）", () => {
    const { unmappedFields } = toCapabilityContractV1(makeLegacy())
    for (const f of TABLE_B_FIELDS) {
      expect(unmappedFields).toContain(f)
    }
  })

  it("已映射字段不出现在 unmappedFields", () => {
    const { unmappedFields } = toCapabilityContractV1(makeLegacy())
    expect(unmappedFields).not.toContain("capabilityId")
    expect(unmappedFields).not.toContain("version")
    expect(unmappedFields).not.toContain("displayName")
    expect(unmappedFields).not.toContain("description")
    expect(unmappedFields).not.toContain("tags")
    expect(unmappedFields).not.toContain("status")
  })

  it("未设置的字段不进入 unmappedFields", () => {
    const { unmappedFields } = toCapabilityContractV1(makeLegacy({ name: undefined, type: undefined, healthStatus: undefined }))
    expect(unmappedFields).not.toContain("name")
    expect(unmappedFields).not.toContain("type")
    expect(unmappedFields).not.toContain("healthStatus")
  })
})

describe("diff 报告结论非 CONFLICT 才允许 PASS", () => {
  const report = readFileSync(DIFF_REPORT_PATH, "utf-8")

  it("结论为 COMPATIBLE_WITH_ADAPTER", () => {
    expect(report).toContain("COMPATIBLE_WITH_ADAPTER")
  })

  it("结论行不含 CONFLICT（非兼容则本测试必须失败）", () => {
    // 报告 §7 结论以 **COMPATIBLE_WITH_ADAPTER** 单行给出
    const conclusionLine = report.split("\n").find((l) => l.trim() === "**COMPATIBLE_WITH_ADAPTER**")
    expect(conclusionLine).toBeDefined()
    expect(report).not.toContain("**CONFLICT**")
  })
})
