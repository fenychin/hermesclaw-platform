/**
 * mcp-bridge 单元测试（B.2 — M12 待办落地）
 *
 * 模式：与 capability-registry.test.ts 一致的 vi.mock 模块级替换
 *   - vi.mock("@/lib/prisma")  → 覆盖 registerCapability / resolveCapability /
 *                                unbridge 的所有 prisma 调用
 *   - vi.mock("@/lib/server/audit") → 审计隔离
 *   - vi.mock("@/lib/logger") → 日志隔离
 */

import { describe, it, expect, vi, beforeEach } from "vitest"
import {
  bridgeMcpToCapability,
  resolveMcpCapability,
  unbridgeMcpCapability,
} from "../mcp-bridge"
import { prisma } from "@/lib/prisma"

// ------------------------------
// mocks
// ------------------------------

const mockCVFindFirst = vi.fn()
const mockCVFindUnique = vi.fn()
const mockCVFindMany = vi.fn()
const mockCVCreate = vi.fn()
const mockCVUpdateMany = vi.fn()

vi.mock("@/lib/prisma", () => ({
  prisma: {
    skill: { findUnique: vi.fn() },
    connector: { findUnique: vi.fn() },
    workflow: { findUnique: vi.fn() },
    capabilityVersion: {
      findFirst: (...args: unknown[]) => mockCVFindFirst(...args),
      findUnique: (...args: unknown[]) => mockCVFindUnique(...args),
      findMany: (...args: unknown[]) => mockCVFindMany(...args),
      create: (...args: unknown[]) => mockCVCreate(...args),
      updateMany: (...args: unknown[]) => mockCVUpdateMany(...args),
    },
  },
}))

const mockWriteAuditLog = vi.fn()
vi.mock("@/lib/server/audit", () => ({
  writeAuditLog: (...args: unknown[]) => mockWriteAuditLog(...args),
}))

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}))

// CapabilityVersion 记录的完整形状（capability-registry 返回转换所需字段）
function makeCVRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "cv-1",
    capabilityId: "mcp:fs-server",
    capabilityType: "mcp",
    version: "1.0.0",
    workspaceId: "ws-1",
    displayName: "MCP Server: fs-server",
    description: "A 套 MCP Server 桥接到 CapabilityRegistry — transport=stdio",
    inputSchema: { type: "object" },
    outputSchema: { type: "object" },
    tags: JSON.stringify(["mcp", "stdio", "A-registry"]),
    status: "active",
    healthStatus: "unknown",
    successCount: 0,
    failureCount: 0,
    avgLatencyMs: 0,
    lastHealthCheckAt: null,
    changelog: "Bridge from OpenClaw MCP registry (A 套)",
    publishedAt: new Date("2026-09-10T00:00:00Z"),
    publishedBy: "system",
    deprecatedAt: null,
    deprecatedBy: null,
    deprecationReason: null,
    ...overrides,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  // registerCapability 的两次 findFirst 默认返回 null（不存在已注册版本）
  mockCVFindFirst.mockResolvedValue(null)
  mockWriteAuditLog.mockResolvedValue(undefined)
})

// ------------------------------
// bridgeMcpToCapability
// ------------------------------

describe("bridgeMcpToCapability", () => {
  it("应将 A 套 MCP Server 注册到 CapabilityRegistry（capabilityType=mcp）", async () => {
    const row = makeCVRow()
    mockCVCreate.mockResolvedValue(row)

    const result = await bridgeMcpToCapability({
      serverName: "fs-server",
      transport: "stdio",
      workspaceId: "ws-1",
      publishedBy: "admin@test",
    })

    expect(result.bridged).toBe(true)
    expect(result.capabilityId).toBe("mcp:fs-server")

    // mcp 类型在首版注册时不应触发 Skill/Connector/Workflow 关联表校验
    expect(prisma.skill.findUnique).not.toHaveBeenCalled()
    expect(prisma.connector.findUnique).not.toHaveBeenCalled()
    expect(prisma.workflow.findUnique).not.toHaveBeenCalled()

    // 注册写入参数
    expect(mockCVCreate).toHaveBeenCalledTimes(1)
    const data = mockCVCreate.mock.calls[0][0].data
    expect(data.capabilityId).toBe("mcp:fs-server")
    expect(data.capabilityType).toBe("mcp")
    expect(data.workspaceId).toBe("ws-1")
    expect(data.status).toBe("active")
    expect(JSON.parse(data.tags)).toEqual(["mcp", "stdio", "A-registry"])
    expect(data.inputSchema).toEqual({
      type: "object",
      properties: expect.objectContaining({ tool: expect.anything() }),
      required: ["tool"],
    })

    // 审计
    expect(mockWriteAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "capability.registered",
        targetId: "mcp:fs-server",
      }),
    )
  })

  it("幂等 — 已注册时返回 bridged=false 且不抛错", async () => {
    // 第一次 findFirst（capabilityId + version）命中已存在记录
    mockCVFindFirst.mockResolvedValueOnce(makeCVRow())

    const result = await bridgeMcpToCapability({
      serverName: "fs-server",
      transport: "stdio",
      workspaceId: "ws-1",
    })

    expect(result.bridged).toBe(false)
    expect(result.capabilityId).toBe("mcp:fs-server")
    expect(result.reason).toContain("幂等跳过")
    expect(mockCVCreate).not.toHaveBeenCalled()
  })

  it("失败不阻断 — 注册异常时返回 bridged=false + reason", async () => {
    mockCVCreate.mockRejectedValue(new Error("db connection lost"))

    const result = await bridgeMcpToCapability({
      serverName: "fs-server",
      transport: "sse",
      workspaceId: "ws-1",
    })

    expect(result.bridged).toBe(false)
    expect(result.reason).toBe("db connection lost")
  })
})

// ------------------------------
// resolveMcpCapability
// ------------------------------

describe("resolveMcpCapability", () => {
  it("应找到已注册的 MCP 能力（默认解析最高 active 版本）", async () => {
    mockCVFindMany.mockResolvedValue([
      makeCVRow({ version: "1.0.0" }),
      makeCVRow({ version: "1.1.0" }),
    ])

    const result = await resolveMcpCapability("fs-server", "ws-1")

    expect(result.found).toBe(true)
    expect(result.capabilityId).toBe("mcp:fs-server")
    expect(result.version).toBe("1.1.0")
  })

  it("未注册的 server 应返回 found=false", async () => {
    mockCVFindMany.mockResolvedValue([])

    const result = await resolveMcpCapability("no-such-server", "ws-1")

    expect(result.found).toBe(false)
    expect(result.reason).toContain("Capability not found")
  })
})

// ------------------------------
// unbridgeMcpCapability
// ------------------------------

describe("unbridgeMcpCapability", () => {
  it("应撤销所有 active 版本并写专属审计", async () => {
    mockCVFindMany.mockResolvedValue([{ version: "1.0.0" }, { version: "1.1.0" }])
    mockCVUpdateMany.mockResolvedValue({ count: 2 })

    const result = await unbridgeMcpCapability("fs-server", "ws-1", "admin@test")

    expect(result.unbridged).toBe(true)
    expect(result.capabilityId).toBe("mcp:fs-server")
    expect(result.revokedVersions).toEqual(["1.0.0", "1.1.0"])

    expect(mockCVUpdateMany).toHaveBeenCalledWith({
      where: { capabilityId: "mcp:fs-server", workspaceId: "ws-1", status: "active" },
      data: expect.objectContaining({
        status: "yanked",
        deprecatedBy: "admin@test",
      }),
    })

    expect(mockWriteAuditLog).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "mcp.server.unbridged",
        targetId: "mcp:fs-server",
        workspaceId: "ws-1",
      }),
    )
  })

  it("无 active 版本时幂等返回 unbridged=false", async () => {
    mockCVFindMany.mockResolvedValue([])

    const result = await unbridgeMcpCapability("fs-server", "ws-1")

    expect(result.unbridged).toBe(false)
    expect(result.revokedVersions).toEqual([])
    expect(result.reason).toContain("幂等跳过")
    expect(mockCVUpdateMany).not.toHaveBeenCalled()
  })

  it("撤销失败不抛错（DELETE 主链路已成功）", async () => {
    mockCVFindMany.mockRejectedValue(new Error("db down"))

    const result = await unbridgeMcpCapability("fs-server", "ws-1")

    expect(result.unbridged).toBe(false)
    expect(result.reason).toBe("db down")
  })
})
