import { describe, it, expect } from "vitest"
import { getIntegrationHealth } from "../integration-health-service"

function makeDb(overrides: Partial<{
  connectorByStatus: unknown[]
  connectorByHealth: unknown[]
  skillBySource: unknown[]
  skillByStatus: unknown[]
  mcpChecks: unknown[]
  externalSkills: number
}> = {}) {
  return {
    connector: {
      groupBy: async (args: unknown) =>
        JSON.stringify(args).includes("status") && !JSON.stringify(args).includes("health")
          ? (overrides.connectorByStatus ?? [])
          : (overrides.connectorByHealth ?? []),
      count: async () => 0,
    },
    skill: {
      groupBy: async (args: unknown) =>
        JSON.stringify(args).includes("source")
          ? (overrides.skillBySource ?? [])
          : (overrides.skillByStatus ?? []),
      count: async () => overrides.externalSkills ?? 0,
    },
    mcpHealthCheck: { findMany: async () => overrides.mcpChecks ?? [] },
  }
}

describe("B11 集成健康聚合", () => {
  it("正常快照：connectors/skills/MCP 与熔断状态", async () => {
    const health = await getIntegrationHealth({
      db: makeDb({
        connectorByStatus: [{ status: "available", _count: { _all: 2 } }],
        connectorByHealth: [{ health: "healthy", _count: { _all: 2 } }],
        skillBySource: [{ source: "BUILTIN", _count: { _all: 10 } }, { source: "EXTERNAL", _count: { _all: 1 } }],
        skillByStatus: [{ status: "active", _count: { _all: 11 } }],
        mcpChecks: [
          { serverName: "a", ok: true, createdAt: new Date().toISOString() },
          { serverName: "b", ok: false, createdAt: new Date().toISOString() },
        ],
        externalSkills: 1,
      }),
      circuits: () => [],
    })
    expect(health.contractVersion).toBe("1.0")
    expect(health.connectors.total).toBe(2)
    expect(health.skills.total).toBe(11)
    expect(health.mcp.servers).toBe(2)
    expect(health.mcp.ok).toBe(1)
    expect(health.mcp.failed).toBe(1)
    expect(health.externalPlugins.installedSkills).toBe(1)
    expect(health.status).toBe("degraded")
  })

  it("无集成数据 → unknown，而不是抛错", async () => {
    const health = await getIntegrationHealth({ db: makeDb(), circuits: () => [] })
    expect(health.status).toBe("unknown")
    expect(health.connectors.total).toBe(0)
  })

  it("DB 异常时安全降级为 unknown 快照", async () => {
    const health = await getIntegrationHealth({
      db: {
        connector: { groupBy: async () => { throw new Error("db down") }, count: async () => 0 },
        skill: { groupBy: async () => [], count: async () => 0 },
        mcpHealthCheck: { findMany: async () => [] },
      },
      circuits: () => [],
    })
    expect(health.status).toBe("unknown")
  })
})
