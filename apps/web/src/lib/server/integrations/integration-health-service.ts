/**
 * 智慧大脑第三方集成健康聚合（B11-2）
 *
 * 聚合 Connector / Skill / MCP / 外部插件 与熔断状态，供 /api/integrations/health 与运维页使用。
 * 只读、无外部网络调用；DB 异常时返回 unknown 而不是 500（诊断端点必须自身稳定）。
 */
import { prisma } from "@/lib/prisma"
import { listCircuitStates, type CircuitState } from "./resilience"

export interface IntegrationHealthSnapshot {
  generatedAt: string
  contractVersion: "1.0"
  status: "ok" | "degraded" | "unknown"
  circuits: CircuitState[]
  connectors: {
    total: number
    byStatus: Record<string, number>
    byHealth: Record<string, number>
  }
  skills: {
    total: number
    bySource: Record<string, number>
    byStatus: Record<string, number>
  }
  mcp: {
    servers: number
    ok: number
    failed: number
    lastCheckedAt: string | null
  }
  externalPlugins: {
    installedSkills: number
  }
}

interface HealthDb {
  connector: { groupBy: (args: unknown) => Promise<Array<Record<string, unknown>>>; count: (args?: unknown) => Promise<number> }
  skill: { groupBy: (args: unknown) => Promise<Array<Record<string, unknown>>>; count: (args?: unknown) => Promise<number> }
  mcpHealthCheck: { findMany: (args: unknown) => Promise<Array<Record<string, unknown>>> }
}

export interface IntegrationHealthDeps {
  db?: HealthDb
  circuits?: () => CircuitState[]
}

const toCountMap = (rows: any[], key: string): Record<string, number> => {
  const map: Record<string, number> = {}
  for (const row of rows) {
    const name = String(row?.[key] ?? "unknown")
    const count = row?._count?._all ?? row?._count ?? 0
    map[name] = Number(count) || 0
  }
  return map
}

export async function getIntegrationHealth(deps: IntegrationHealthDeps = {}): Promise<IntegrationHealthSnapshot> {
  const db = deps.db ?? (prisma as unknown as HealthDb)
  const circuits = (deps.circuits ?? listCircuitStates)()
  const generatedAt = new Date().toISOString()
  const base: IntegrationHealthSnapshot = {
    generatedAt,
    contractVersion: "1.0",
    status: "unknown",
    circuits,
    connectors: { total: 0, byStatus: {}, byHealth: {} },
    skills: { total: 0, bySource: {}, byStatus: {} },
    mcp: { servers: 0, ok: 0, failed: 0, lastCheckedAt: null },
    externalPlugins: { installedSkills: 0 },
  }

  try {
    const [connectorByStatus, connectorByHealth, skillBySource, skillByStatus, mcpChecks, externalSkills] =
      await Promise.all([
        db.connector.groupBy({ by: ["status"], _count: { _all: true } }),
        db.connector.groupBy({ by: ["health"], _count: { _all: true } }),
        db.skill.groupBy({ by: ["source"], _count: { _all: true } }),
        db.skill.groupBy({ by: ["status"], _count: { _all: true } }),
        db.mcpHealthCheck.findMany({ orderBy: { createdAt: "desc" }, take: 200 }),
        db.skill.count({ where: { source: "EXTERNAL" } }),
      ])

    const latestByServer = new Map<string, Record<string, unknown>>()
    for (const check of mcpChecks) {
      const server = String(check.serverName ?? "unknown")
      if (!latestByServer.has(server)) latestByServer.set(server, check)
    }
    const latest = Array.from(latestByServer.values())
    const mcpOk = latest.filter((c) => c.ok === true).length
    const mcpFailed = latest.length - mcpOk

    base.connectors = {
      total: Object.values(toCountMap(connectorByStatus, "status")).reduce((a, b) => a + b, 0),
      byStatus: toCountMap(connectorByStatus, "status"),
      byHealth: toCountMap(connectorByHealth, "health"),
    }
    base.skills = {
      total: Object.values(toCountMap(skillBySource, "source")).reduce((a, b) => a + b, 0),
      bySource: toCountMap(skillBySource, "source"),
      byStatus: toCountMap(skillByStatus, "status"),
    }
    base.mcp = {
      servers: latest.length,
      ok: mcpOk,
      failed: mcpFailed,
      lastCheckedAt: latest.length > 0 ? new Date(String(latest[0].createdAt)).toISOString() : null,
    }
    base.externalPlugins = { installedSkills: Number(externalSkills) || 0 }

    const circuitDegraded = circuits.some((c) => c.openedAt !== null)
    const connectorDown = (base.connectors.byHealth.down ?? 0) > 0
    const hasAny = base.connectors.total + base.skills.total + base.mcp.servers > 0
    base.status = circuitDegraded || connectorDown || mcpFailed > 0 ? "degraded" : hasAny ? "ok" : "unknown"
    return base
  } catch {
    // 诊断端点自身保持可用：DB 不可用时返回 unknown 快照
    base.status = "unknown"
    return base
  }
}
