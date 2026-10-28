/**
 * ORRIX 通用包控制台服务（B11）
 *
 * 目标：任何行业包安装后都有统一的「包控制台」入口，不绑定具体行业：
 *   - manifest 元数据（名称/版本/行业/兼容区间/契约版本）
 *   - operations 清单（可试调用）
 *   - schema 声明表清单
 *   - 已注册资产计数（agents/workflows/skills/connectors/dashboards）
 *   - 安装状态 + 清单签名健康度
 *
 * 设计：全部按 packId 动态读取，零行业字面量；页面/路由只做展示与转发。
 */
import {
  compilePackManifest,
  loadIndustryAgents,
  loadIndustryConnectors,
  loadIndustryDashboards,
  loadIndustrySkills,
  listIndustryWorkflows,
} from "@orrix/agent-os/sdk"
import { prisma } from "@/lib/prisma"
import { verifyInstalledPackSignature, type PackSignatureVerification } from "./pack-signing-service"

export interface PackConsoleOperation {
  operation: string
  method: "GET" | "POST"
  description: string
  automationLevel: string
  riskLevel: string
}

export interface PackConsoleDetail {
  packId: string
  manifest: {
    name: string
    version: string
    industry: string
    description: string
    compatibleOsVersion: string
    compatibleRuntimeApi: string
    manifestVersion: string
    status: string
  }
  operations: PackConsoleOperation[]
  schemaTables: string[]
  runtimeModuleCount: number
  assets: {
    agents: number
    workflows: number
    skills: number
    connectors: number
    dashboards: number
  }
  /** B11.1：已注册能力分组明细（供控制台分类列举 + 调用入口跳转） */
  capabilityList: {
    agents: PackConsoleCapabilityItem[]
    workflows: PackConsoleCapabilityItem[]
    skills: PackConsoleCapabilityItem[]
    connectors: PackConsoleCapabilityItem[]
    dashboards: PackConsoleCapabilityItem[]
  }
  installation: {
    id: string
    status: string
    packVersion: string
    installedAt: string | null
    capabilityCount: number
  } | null
  signature: PackSignatureVerification
}

export interface PackConsoleCapabilityItem {
  id: string
  name: string
  description: string
  status: string
  version: string
}

/** 编译后 manifest 的运行时形状（SDK 类型未覆盖 operations/schemaDeclarations，按实际字段读取） */
interface CompiledManifestView {
  packName?: unknown
  packVersion?: unknown
  description?: unknown
  manifestVersion?: unknown
  targetIndustry?: unknown
  industry?: unknown
  status?: unknown
  operations?: unknown[]
  schemaDeclarations?: unknown[]
  runtimeModules?: unknown[]
  compatibleOsVersion?: unknown
  compatibleHermesApi?: unknown
  compatibleRuntimeApi?: unknown
}

export class PackConsoleNotFoundError extends Error {
  constructor(packId: string) {
    super(`未找到行业包：${packId}`)
    this.name = "PackConsoleNotFoundError"
  }
}

export interface PackConsoleDeps {
  compileManifest?: typeof compilePackManifest
  loadAgents?: typeof loadIndustryAgents
  loadWorkflows?: typeof listIndustryWorkflows
  loadSkills?: typeof loadIndustrySkills
  loadConnectors?: typeof loadIndustryConnectors
  loadDashboards?: typeof loadIndustryDashboards
  getInstallation?: (packId: string, workspaceId: string) => Promise<{
    id: string
    status: string
    packVersion: string
    installedAt: Date | null
    installedCapabilities: string
  } | null>
  verifySignature?: (packId: string) => Promise<PackSignatureVerification>
}

const safeCount = (fn: () => unknown): number => {
  try {
    const result = fn()
    return Array.isArray(result) ? result.length : 0
  } catch {
    return 0
  }
}

const safeList = (fn: () => unknown): unknown[] => {
  try {
    const result = fn()
    return Array.isArray(result) ? result : []
  } catch {
    return []
  }
}

/** 各资产 loader 返回形状不一（zod schema / WorkflowMeta / 裸 YAML），统一防御式投影 */
const toCapabilityItem = (raw: unknown): PackConsoleCapabilityItem => {
  const r = (raw ?? {}) as Record<string, unknown>
  return {
    id: str(r.id),
    name: str(r.name, str(r.displayName, str(r.id, "未命名"))),
    description: str(r.description),
    status: str(r.status, "active"),
    version: str(r.version, "—"),
  }
}

const str = (value: unknown, fallback = ""): string =>
  typeof value === "string" && value.length > 0 ? value : fallback

const rangeText = (range: unknown): string => {
  if (range && typeof range === "object") {
    const r = range as { min?: string; max?: string }
    return `${r.min ?? ""}-${r.max ?? ""}`.replace(/^-|-$/g, "") || "未声明"
  }
  return typeof range === "string" && range ? range : "未声明"
}

export async function getPackConsoleDetail(
  packId: string,
  workspaceId: string,
  deps: PackConsoleDeps = {},
): Promise<PackConsoleDetail> {
  const compile = deps.compileManifest ?? compilePackManifest
  let compiled: unknown
  try {
    compiled = compile(packId)
  } catch {
    throw new PackConsoleNotFoundError(packId)
  }
  const manifest = compiled as CompiledManifestView

  const getInstallation =
    deps.getInstallation ??
    (async (id: string, ws: string) => {
      const record = await prisma.industryPackInstallation.findFirst({
        where: { workspaceId: ws, packId: id },
        orderBy: { createdAt: "desc" },
      })
      return record
        ? {
            id: record.id,
            status: record.status,
            packVersion: record.packVersion,
            installedAt: record.installedAt,
            installedCapabilities: record.installedCapabilities,
          }
        : null
    })
  const verifySignature = deps.verifySignature ?? verifyInstalledPackSignature

  const [installation, signature] = await Promise.all([
    getInstallation(packId, workspaceId).catch(() => null),
    verifySignature(packId).catch(
      (): PackSignatureVerification => ({
        mode: "warn",
        signed: false,
        valid: false,
        reason: "签名校验不可用",
      }),
    ),
  ])

  const loadAgents = deps.loadAgents ?? loadIndustryAgents
  const loadWorkflows = deps.loadWorkflows ?? listIndustryWorkflows
  const loadSkills = deps.loadSkills ?? loadIndustrySkills
  const loadConnectors = deps.loadConnectors ?? loadIndustryConnectors
  const loadDashboards = deps.loadDashboards ?? loadIndustryDashboards

  const operations: PackConsoleOperation[] = (manifest.operations ?? []).map((op) => {
    const record = (op ?? {}) as {
      operation?: string
      name?: string
      method?: string
      description?: string
      automationLevel?: string
      riskLevel?: string
    }
    return {
      operation: str(record.operation ?? record.name, "unknown"),
      method: record.method === "POST" ? "POST" : "GET",
      description: str(record.description),
      automationLevel: str(record.automationLevel, "L1"),
      riskLevel: str(record.riskLevel, "low"),
    }
  })

  const schemaTables = (manifest.schemaDeclarations ?? [])
    .map((decl) => str((decl as { table?: unknown })?.table))
    .filter(Boolean)

  let capabilityCount = 0
  if (installation?.installedCapabilities) {
    try {
      const parsed = JSON.parse(installation.installedCapabilities)
      capabilityCount = Array.isArray(parsed) ? parsed.length : 0
    } catch {
      capabilityCount = 0
    }
  }

  return {
    packId,
    manifest: {
      name: str(manifest.packName, packId),
      version: str(manifest.packVersion, "0.0.0"),
      industry: str(manifest.targetIndustry ?? manifest.industry, "general"),
      description: str(manifest.description),
      compatibleOsVersion: rangeText(
        manifest.compatibleOsVersion ?? manifest.compatibleHermesApi,
      ),
      compatibleRuntimeApi: rangeText(manifest.compatibleRuntimeApi),
      manifestVersion: str(manifest.manifestVersion, "1.0"),
      status: str(manifest.status, "unknown"),
    },
    operations,
    schemaTables,
    runtimeModuleCount: Array.isArray(manifest.runtimeModules) ? manifest.runtimeModules.length : 0,
    assets: {
      agents: safeCount(() => loadAgents(packId)),
      workflows: safeCount(() => loadWorkflows(packId)),
      skills: safeCount(() => loadSkills(packId)),
      connectors: safeCount(() => loadConnectors(packId)),
      dashboards: safeCount(() => loadDashboards(packId)),
    },
    capabilityList: {
      agents: safeList(() => loadAgents(packId)).map(toCapabilityItem),
      workflows: safeList(() => loadWorkflows(packId)).map(toCapabilityItem),
      skills: safeList(() => loadSkills(packId)).map(toCapabilityItem),
      connectors: safeList(() => loadConnectors(packId)).map(toCapabilityItem),
      dashboards: safeList(() => loadDashboards(packId)).map(toCapabilityItem),
    },
    installation: installation
      ? {
          id: installation.id,
          status: installation.status,
          packVersion: installation.packVersion,
          installedAt: installation.installedAt
            ? new Date(installation.installedAt).toISOString()
            : null,
          capabilityCount,
        }
      : null,
    signature,
  }
}
