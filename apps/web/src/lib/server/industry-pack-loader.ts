/* eslint-disable @typescript-eslint/no-explicit-any */
import fs from 'fs'
import path from 'path'
import { loadPackSrcModule } from "./pack-module-loader"
import { prisma } from "@/lib/prisma"
import { writeAuditLog, createAuditEntry, updateAuditEntry } from "./audit"
import {
  registerCapability,
  deprecateCapability,
  reactivateCapability,
  CapabilityAlreadyRegisteredError
} from "./capability-registry"
import {
  validateManifest,
  OS_API_VERSION,
  type IndustryPackManifest,
} from "@orrix/agent-os/event-contracts"
import type { PackRuntimeEffect, RuntimeDisposerMeta } from "@orrix/agent-os/event-contracts"
import {
  validateIndustryPackCompatibility,
  compilePackManifest,
  getCachedManifest,
  validateRuntimeModules,
  mountPackEffects,
  unmountPackEffects,
  type MountDeps,
  type PackRuntimeAuditEntry,
} from "@orrix/agent-os/sdk"
import { createPackRuntimeContext, type PackRuntimeContext } from "@orrix/agent-os/kernel"
import { Prisma } from "@/generated/prisma-v3/client"
import type { IndustryPackInstallation } from "@/generated/prisma-v3/client"
import { compareSemverLenient, satisfiesSemver } from "./utils/semver"
import {
  isPackSchemaProvisionEnabled,
  provisionPackSchema,
} from "./pack-schema-provisioner"
import { verifyInstalledPackSignature } from "./pack-signing-service"
import { enqueueOutbox } from "./reliability/outbox-service"
export { satisfiesSemver }

export { PACK_LOADER_CONTRACT_VERSION as PACK_LOADER_VERSION } from "@/lib/server/contract-versions"
export const MAX_DEPENDENCY_DEPTH = 5        // 最大依赖递归深度（防止深度循环）
export const INSTALLATION_TIMEOUT_MS = 5 * 60 * 1000  // 安装超时 5 分钟

// 错误定义
export class PackManifestInvalidError extends Error {
  constructor(packId: string, errors: string[]) {
    super(`Pack manifest invalid for ${packId}: ${errors.join('; ')}`)
    this.name = 'PackManifestInvalidError'
  }
}

export class PackAlreadyInstalledError extends Error {
  constructor(packId: string, version: string) {
    super(`Pack ${packId}@${version} is already installed`)
    this.name = 'PackAlreadyInstalledError'
  }
}

export class PackDependencyNotMetError extends Error {
  constructor(packId: string, dependencyPackId: string, requiredVersion: string) {
    super(`Pack ${packId} requires ${dependencyPackId}@${requiredVersion} but it is not installed`)
    this.name = 'PackDependencyNotMetError'
  }
}

export class PackInstallationNotFoundError extends Error {
  constructor(packId: string, version?: string) {
    super(`Pack installation not found for ${packId}${version ? `@${version}` : ''}`)
    this.name = 'PackInstallationNotFoundError'
  }
}

export class PackCoreVersionIncompatibleError extends Error {
  constructor(packId: string, systemVersion: string, requiredVersion: string) {
    super(`Pack ${packId} requires core version ${requiredVersion} but current system version is ${systemVersion}`)
    this.name = 'PackCoreVersionIncompatibleError'
  }
}

export class PackSignatureInvalidError extends Error {
  constructor(packId: string, reason: string) {
    super(`Pack ${packId} 清单签名校验失败（ORRIX_PACK_SIGNATURE_MODE=require）：${reason}`)
    this.name = "PackSignatureInvalidError"
  }
}

export class PackAssetConflictError extends Error {
  constructor(packId: string, assetType: string, assetName: string, conflictId: string, conflictSource: string) {
    super(
      `Pack ${packId} 安装中止：${assetType} [${assetName}] 与 workspace 现有 ${conflictSource} 资产 ${conflictId} 同名。` +
      `为避免静默删除非包资产，安装已 fail-fast；请重命名冲突项后重试。`
    )
    this.name = 'PackAssetConflictError'
  }
}

export class PackRollbackTargetInvalidError extends Error {
  constructor(packId: string, targetVersion: string, status: string) {
    super(
      `Pack ${packId} 回滚目标版本 ${targetVersion} 状态为 ${status}，仅允许回滚到 deprecated（升级时自动废弃）版本；` +
      `failed/installing/paused/uninstalled 记录的能力清单不完整或已被清理，恢复会产生脏数据。`
    )
    this.name = 'PackRollbackTargetInvalidError'
  }
}

export interface PackLoaderDeps {
  prisma?: typeof prisma
  writeAuditLog?: typeof writeAuditLog
  createAuditEntry?: typeof createAuditEntry
  updateAuditEntry?: typeof updateAuditEntry
  getSystemVersion?: () => string
  registerCapability?: typeof registerCapability
  deprecateCapability?: typeof deprecateCapability
  reactivateCapability?: typeof reactivateCapability
  // Phase 2 Runtime 轨（可注入，单测用）
  mountPackEffects?: typeof mountPackEffects
  unmountPackEffects?: typeof unmountPackEffects
  getPackRuntimeContext?: typeof getPackRuntimeContext
  // B3.1 包强 schema 建表（可注入，单测/e2e 用）
  provisionPackSchema?: typeof provisionPackSchema
}


function getSystemVersion(): string {
  try {
    const pkgPath = path.join(process.cwd(), 'package.json')
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'))
    return pkg.version || '0.0.0'
  } catch {
    return '0.0.0'
  }
}

// ─── Phase 2：Runtime 轨基础设施（双轨执行，docs/pack-runtime-context-design.md §5）───

/**
 * 进程级 PackRuntimeContext 单例（globalThis 防 Next dev 多模块实例重复创建）。
 * Registry 内的挂载 key 已由集成层做 workspace scoped 化（见 scopeRuntimeEffects），
 * 单例被同进程所有 workspace 共享而不互相覆盖。
 */
const RUNTIME_CONTEXT_KEY = Symbol.for("hermesclaw.packRuntimeContext")
export function getPackRuntimeContext(): PackRuntimeContext {
  const g = globalThis as typeof globalThis & { [RUNTIME_CONTEXT_KEY]?: PackRuntimeContext }
  if (!g[RUNTIME_CONTEXT_KEY]) {
    g[RUNTIME_CONTEXT_KEY] = createPackRuntimeContext()
  }
  return g[RUNTIME_CONTEXT_KEY]
}

/**
 * RT-204：并发安装守卫（模块级 promise 链）。
 * 同一 workspace 同一 packId 的 installPack 以串行链兜底：后请求在前者 create 完成后
 * 重查 existing → PackAlreadyInstalledError（乐观锁语义：后请求失败，杜绝双写）。
 * 锁键天然隔离不同 workspace / 不同 packId，互不阻塞。
 */
const INSTALL_GATE_KEY = Symbol.for("hermesclaw.installGates")
function getInstallGates(): Map<string, Promise<unknown>> {
  const g = globalThis as typeof globalThis & { [INSTALL_GATE_KEY]?: Map<string, Promise<unknown>> }
  if (!g[INSTALL_GATE_KEY]) g[INSTALL_GATE_KEY] = new Map()
  return g[INSTALL_GATE_KEY]
}
export function withInstallGate<T>(key: string, body: () => Promise<T>): Promise<T> {
  const gates = getInstallGates()
  const prev = gates.get(key) ?? Promise.resolve()
  const run = prev.then(body, body)
  const gate = run.then(() => undefined, () => undefined)
  gates.set(key, gate)
  Promise.resolve().then(() => {
    if (gates.get(key) === gate) gates.delete(key)
  })
  return run
}

/** 行业包根目录探测（与 SDK loader resolvePacksDir 同源：cwd 三候选） */
function resolvePackRoot(packId: string): string {
  const candidates = [
    path.join(process.cwd(), "industry-packs"),
    path.resolve(process.cwd(), "..", "industry-packs"),
    path.resolve(process.cwd(), "..", "..", "industry-packs"),
  ]
  const base = candidates.find((c) => fs.existsSync(c)) ?? candidates[candidates.length - 1]
  return path.join(base, packId)
}

/**
 * 能力缝动态 import：将包内相对模块路径（如 `./src/handlers/x.ts`）按磁盘
 * 绝对路径加载。观照 mounter 契约 `await import(absolutePath)`，对 bundler
 * 透明、避免生产构建静态解析失败；运行时不可用则由调用方降级。
 */
async function loadPackModule(packId: string, modulePath: string): Promise<unknown> {
  return loadPackSrcModule(packId, modulePath)
}

/** 读取行业包文本资产（prompts/、dashboards/ 相对包根目录） */
async function readPackAsset(packId: string, assetPath: string): Promise<string> {
  const absPath = path.join(resolvePackRoot(packId), ...assetPath.split("/"))
  return fs.promises.readFile(absPath, "utf8")
}

/**
 * runtimeEffects 的挂载 key 做 workspace scoped 化（与 DB 轨 toScopedId 策略一致），
 * 保证不同 workspace 安装同一 pack 时 Registry 内互不覆盖。
 */
function scopeRuntimeEffects(effects: PackRuntimeEffect[], workspaceId: string): PackRuntimeEffect[] {
  const toScopedId = (id: string) => (id.startsWith(`${workspaceId}:`) ? id : `${workspaceId}:${id}`)
  return effects.map((effect) => {
    switch (effect.type) {
      case "register-skill-executor":
        return { ...effect, skillId: toScopedId(effect.skillId) }
      case "register-prompt-section":
        return { ...effect, sectionName: toScopedId(effect.sectionName) }
      case "register-dashboard":
        return { ...effect, dashboardId: toScopedId(effect.dashboardId) }
      case "register-workflow-hook":
        return { ...effect, workflowId: toScopedId(effect.workflowId) }
      case "register-agent-binding":
        return {
          ...effect,
          agentId: toScopedId(effect.agentId),
          bindings: {
            skills: effect.bindings.skills?.map(toScopedId),
            connectors: effect.bindings.connectors?.map(toScopedId),
          },
        }
    }
  })
}

/**
 * mounter 审计回调 → 应用层 AuditLog 桥接（动作名对齐设计文档 §6.5）。
 * traceId 由调用方闭包传入，保证 Runtime 轨审计与生命周期主审计（pack.install.* 等）
 * 共享同一 traceId，实现 RT-404 全链路贯穿追溯。
 */
function bridgeRuntimeAudit(
  activeWriteAuditLog: (typeof writeAuditLog),
  actor: string,
  workspaceId: string,
  traceId?: string,
): MountDeps["writeAuditLog"] {
  return (entry: PackRuntimeAuditEntry) => {
    return activeWriteAuditLog({
      actor,
      action: entry.action,
      targetType: 'pack',
      targetId: entry.packId,
      detail: `effectIndex=${entry.effectIndex ?? "-"}${entry.effectType ? ` type=${entry.effectType}` : ""}${entry.detail ? ` ${entry.detail}` : ""}`,
      riskLevel: entry.action === 'pack.runtime.mount.failed' ? 'high' : 'low',
      workspaceId,
      traceId,
    })
  }
}

/** 从 manifest 快照提取 runtimeEffects（历史包未声明 → null，Runtime 轨跳过） */
function extractRuntimeEffects(manifest: unknown): PackRuntimeEffect[] | null {
  const effects = (manifest as { runtimeEffects?: unknown } | null)?.runtimeEffects
  return Array.isArray(effects) && effects.length > 0 ? (effects as PackRuntimeEffect[]) : null
}

/** 从安装记录提取 disposer 元数据（历史包未挂载 → null，Runtime 轨跳过） */
function extractDisposerMetas(inst: IndustryPackInstallation): RuntimeDisposerMeta[] | null {
  const metas = inst.runtimeDisposers as unknown
  return Array.isArray(metas) && metas.length > 0 ? (metas as RuntimeDisposerMeta[]) : null
}

// 敏感词处理
function sanitizeConfigTemplate(obj: unknown): unknown {
  if (!obj || typeof obj !== 'object') return obj
  if (Array.isArray(obj)) {
    return obj.map(sanitizeConfigTemplate)
  }
  const result: Record<string, any> = {}
  for (const [key, value] of Object.entries(obj)) {
    const lowerKey = key.toLowerCase()
    if (typeof value === 'string' &&
        (lowerKey.includes('password') || lowerKey.includes('secret') || lowerKey.includes('key'))) {
      result[key] = 'env:PLACEHOLDER'
    } else if (typeof value === 'object') {
      result[key] = sanitizeConfigTemplate(value)
    } else {
      result[key] = value
    }
  }
  return result
}

// 递归依赖项解析校验
async function verifyDependencyResolved(
  packId: string,
  requiredVersionRange: string,
  workspaceId: string,
  currentDepth: number,
  visited: Set<string>,
  activePrisma: any
): Promise<void> {
  if (currentDepth > MAX_DEPENDENCY_DEPTH) {
    throw new Error(`Dependency resolution depth exceeded limit of ${MAX_DEPENDENCY_DEPTH} at pack ${packId}`)
  }

  // 1. 查找安装记录
  const inst = await activePrisma.industryPackInstallation.findFirst({
    where: {
      workspaceId,
      packId,
      status: 'installed'
    },
    orderBy: { createdAt: 'desc' }
  })

  if (!inst) {
    throw new PackDependencyNotMetError(Array.from(visited)[0] || 'pack', packId, requiredVersionRange)
  }

  // 2. 校验版本是否满足
  if (!satisfiesSemver(inst.packVersion, requiredVersionRange)) {
    throw new PackDependencyNotMetError(Array.from(visited)[0] || 'pack', packId, requiredVersionRange)
  }

  // 3. 递归校验已安装包的依赖
  const manifest = inst.manifest as any
  if (manifest && Array.isArray(manifest.dependencies)) {
    const nextVisited = new Set(visited)
    nextVisited.add(packId)

    for (const dep of manifest.dependencies) {
      if (dep.required) {
        await verifyDependencyResolved(
          dep.packId,
          dep.version,
          workspaceId,
          currentDepth + 1,
          nextVisited,
          activePrisma
        )
      }
    }
  }
}

/**
 * 安装 Industry Pack
 */
export async function installPack(
  manifest: IndustryPackManifest,
  workspaceId: string,
  installedBy?: string,
  deps?: PackLoaderDeps
): Promise<IndustryPackInstallation> {
  // RT-204：并发守卫——同 workspace 同 packId 串行化，杜绝并发双写
  return withInstallGate(`${workspaceId}:${manifest.packId}`, async () => {
    const record = await installPackSerialized(manifest, workspaceId, installedBy, deps)
    // B8：安装成功事件投递（best-effort；Http 幂等 replay 不会重复进入本包装器）
    try {
      const outboxDb = (deps?.prisma ?? prisma) as unknown as {
        operationOutbox?: { create?: unknown }
      }
      if (typeof outboxDb.operationOutbox?.create === "function") {
        void enqueueOutbox(
          {
            workspaceId,
            eventType: "pack.installed",
            aggregateType: "pack",
            aggregateId: manifest.packId,
            payload: { packId: manifest.packId, version: record.packVersion },
          },
          { db: outboxDb as never },
        ).catch((error: unknown) => {
          console.warn("[installPack] outbox 投递失败（不阻断安装）", {
            error: error instanceof Error ? error.message : String(error),
          })
        })
      }
    } catch {
      // outbox 不可用不影响安装主流程
    }
    return record
  })
}

async function installPackSerialized(
  manifest: IndustryPackManifest,
  workspaceId: string,
  installedBy?: string,
  deps?: PackLoaderDeps
): Promise<IndustryPackInstallation> {
  const activePrisma = deps?.prisma || prisma
  const activeWriteAuditLog = deps?.writeAuditLog || writeAuditLog
  const activeGetSystemVersion = deps?.getSystemVersion || getSystemVersion
  const activeRegisterCapability = deps?.registerCapability || registerCapability
  const activeDeprecateCapability = deps?.deprecateCapability || deprecateCapability

  // P6-4：安装期校验 src/ 运行时模块契约（能力缝动态 import 的模块必须存在）。
  // 将"运行期 503 降级"提前为"安装期 fail-fast"；未声明 runtimeModules 时跳过（向后兼容）。
  const runtimeModuleErrors = validateRuntimeModules(manifest.packId, manifest)
  if (runtimeModuleErrors.length > 0) {
    throw new PackManifestInvalidError(
      manifest.packId || 'unknown',
      [`runtimeModules 契约校验失败：${runtimeModuleErrors.join("; ")}`],
    )
  }

  // 提取本包的所有资产 ID，用于在 Workspace 级做 ID 隔离
  const packAgentIds = new Set<string>()
  const packCapabilityIds = new Set<string>()
  const packWorkflowIds = new Set<string>()
  const packSkillIds = new Set<string>()
  const packConnectorIds = new Set<string>()

  const agents = (manifest as any).agents || []
  if (Array.isArray(agents)) {
    for (const agent of agents) {
      if (agent.id) packAgentIds.add(agent.id)
    }
  }
  if (Array.isArray(manifest.capabilities)) {
    for (const cap of manifest.capabilities) {
      if (cap.id) {
        packCapabilityIds.add(cap.id)
        if (cap.type === 'workflow') packWorkflowIds.add(cap.id)
        if (cap.type === 'skill') packSkillIds.add(cap.id)
        if (cap.type === 'connector') packConnectorIds.add(cap.id)
      }
    }
  }

  // 定义 Workspace 级前缀重写辅助函数
  const toScopedId = (id: string) => {
    if (!id) return id
    const prefix = `${workspaceId}:`
    if (id.startsWith(prefix)) return id
    return `${prefix}${id}`
  }

  // 1. 验证 Manifest
  const valResult = validateManifest(manifest)
  if (!valResult.valid) {
    throw new PackManifestInvalidError(manifest.packId || 'unknown', valResult.errors)
  }

  if (valResult.warnings.length > 0) {
    await activeWriteAuditLog({
      actor: installedBy || 'system',
      action: 'pack.install.warning',
      targetType: 'pack',
      targetId: manifest.packId,
      detail: `Manifest warning during installation: ${valResult.warnings.join('; ')}`,
      riskLevel: 'low',
      workspaceId
    })
  }

  // B5：清单签名校验（manifest.sig.json，Ed25519 detached）
  // 模式：ORRIX_PACK_SIGNATURE_MODE = off | warn（默认）| require
  const signatureVerification = await verifyInstalledPackSignature(
    manifest.packId,
    activePrisma as never,
  )
  if (signatureVerification.mode === "require" && !signatureVerification.valid) {
    throw new PackSignatureInvalidError(
      manifest.packId,
      signatureVerification.reason || "签名无效",
    )
  }
  if (!signatureVerification.valid) {
    await activeWriteAuditLog({
      actor: installedBy || 'system',
      action: 'pack.install.signature_warning',
      targetType: 'pack',
      targetId: manifest.packId,
      detail: `清单签名校验未通过（mode=${signatureVerification.mode}）：${signatureVerification.reason || "unknown"}`,
      riskLevel: 'low',
      workspaceId,
    })
  }

  const sysVer = activeGetSystemVersion()

  const getApiVersion = (field: any) => {
    // P3 修复（2026-07-30）：移除 '1.0.0' fallback，缺失时返回 'unspecified'
    //   此值仅用于审计日志 contextSnapshot，不参与兼容性校验逻辑
    //   （兼容性校验由 validateIndustryPackCompatibility 严格检查 min/max 必填）
    if (typeof field === 'object' && field !== null) {
      return `${field.min || ''}-${field.max || ''}`.trim() || 'unspecified'
    }
    return String(field || manifest.minHarnessCoreVersion || 'unspecified')
  }

  const compHermes = getApiVersion((manifest as any).compatibleHermesApi)
  const compRuntime = getApiVersion((manifest as any).compatibleRuntimeApi)

  // 6. 预记录审计日志（traceId 贯穿 DB 轨主审计与 Runtime 轨审计，RT-404）
  const activeCreateAuditEntry = deps?.createAuditEntry || createAuditEntry
  const activeUpdateAuditEntry = deps?.updateAuditEntry || updateAuditEntry
  const traceId = `trace-${crypto.randomUUID()}`

  const auditResult = await activeCreateAuditEntry({
    actor: installedBy || 'system',
    action: 'pack.install.started',
    targetType: 'pack',
    targetId: manifest.packId,
    riskLevel: 'low',
    workspaceId,
    traceId,
    contextSnapshot: {
      packId: manifest.packId,
      packVersion: manifest.packVersion,
      compatibleHermesApi: compHermes,
      compatibleRuntimeApi: compRuntime,
      systemVersion: sysVer
    }
  })
  const auditId = auditResult.auditId

  let logRecordId: string | undefined = undefined
  const registeredCapIds: Array<{ id: string; version: string }> = []

  try {
    // 2. 检查是否已存在该版本的安装记录
    const existing = await activePrisma.industryPackInstallation.findFirst({
      where: {
        workspaceId,
        packId: manifest.packId,
        packVersion: manifest.packVersion,
        status: 'installed'
      }
    })
    if (existing) {
      throw new PackAlreadyInstalledError(manifest.packId, manifest.packVersion)
    }

    // 3. 校验 Harness Core Version 核心版本兼容性
    if (manifest.minHarnessCoreVersion && compareSemverLenient(sysVer, manifest.minHarnessCoreVersion) < 0) {
      throw new PackCoreVersionIncompatibleError(manifest.packId, sysVer, manifest.minHarnessCoreVersion)
    }

    // 3b. 校验 Industry Pack 兼容性声明（CLAUDE.md §6.3）
    // B8 回归修复：OS API 兼容门禁只看 OS_API_VERSION（见 event-contracts/os-version.ts），
    // 不能用产品版本（3.00.00）比较，否则收敛后的官方包兼容区间（1.0.0-1.9.9）会被误拒。
    const compatResult = validateIndustryPackCompatibility(
      manifest.packId,
      OS_API_VERSION,
      OS_API_VERSION,
    )
    if (!compatResult.passed) {
      throw new PackCoreVersionIncompatibleError(
        manifest.packId,
        sysVer,
        `compatibility check failed: ${compatResult.failures.join('; ')}`
      )
    }

    // 3c. B3.1：包强 schema 建表（ADR-041）
    // 仅当 manifest 声明 schemaDeclarations 时触发；DDL 默认 dry-run（校验脚本存在），
    // ORRIX_PACK_SCHEMA_PROVISION=1 时真正执行（B4 安装器硬化后默认开启）。
    const schemaDeclarations = (manifest as { schemaDeclarations?: unknown[] }).schemaDeclarations
    if (Array.isArray(schemaDeclarations) && schemaDeclarations.length > 0) {
      const activeProvisionPackSchema = deps?.provisionPackSchema || provisionPackSchema
      await activeProvisionPackSchema({
        packId: manifest.packId || "unknown",
        apply: isPackSchemaProvisionEnabled(),
      })
    }

    // 4. 解析并校验前置依赖项
    if (manifest.dependencies) {
      for (const dep of manifest.dependencies) {
        if (dep.required) {
          const visited = new Set<string>([manifest.packId])
          await verifyDependencyResolved(
            dep.packId,
            dep.version,
            workspaceId,
            1,
            visited,
            activePrisma
          )
        }
      }
    }

    // 5. 创建安装追踪记录 (installing)
    const existingRecord = await activePrisma.industryPackInstallation.findFirst({
      where: {
        workspaceId,
        packId: manifest.packId,
        packVersion: manifest.packVersion
      }
    })

    let logRecord
    if (existingRecord) {
      logRecord = await activePrisma.industryPackInstallation.update({
        where: { id: existingRecord.id },
        data: {
          status: 'installing',
          errorMessage: null,
          installedCapabilities: '[]',
          resolvedDependencies: JSON.stringify(manifest.dependencies || []),
          manifest: manifest as any,
          installedBy: installedBy || 'system',
          signedManifestHash: signatureVerification.valid ? signatureVerification.manifestHash ?? null : null,
          signature: signatureVerification.signatureJson ?? null,
          signingKeyId: signatureVerification.keyId ?? null,
          installedAt: null,
          uninstalledAt: null,
          uninstalledBy: null
        }
      })
    } else {
      const installationId = `ins-${crypto.randomUUID()}`
      try {
        logRecord = await activePrisma.industryPackInstallation.create({
          data: {
            installationId,
            workspaceId,
            packId: manifest.packId,
            packName: manifest.packName,
            packVersion: manifest.packVersion,
            status: 'installing',
            installedCapabilities: '[]',
            resolvedDependencies: JSON.stringify(manifest.dependencies || []),
            manifest: manifest as any,
            installedBy: installedBy || 'system',
            signedManifestHash: signatureVerification.valid ? signatureVerification.manifestHash ?? null : null,
            signature: signatureVerification.signatureJson ?? null,
            signingKeyId: signatureVerification.keyId ?? null,
          }
        })
      } catch (createErr: any) {
        const isUniqueConstraint = 
          createErr.code === 'P2002' || 
          (createErr.message && createErr.message.includes('Unique constraint failed'))
        
        if (isUniqueConstraint) {
          console.warn('[installPack] Create failed with unique constraint conflict, falling back to update:', createErr.message)
          const fallbackRecord = await activePrisma.industryPackInstallation.findFirst({
            where: {
              workspaceId,
              packId: manifest.packId,
              packVersion: manifest.packVersion
            }
          })
          if (fallbackRecord) {
            logRecord = await activePrisma.industryPackInstallation.update({
              where: { id: fallbackRecord.id },
              data: {
                status: 'installing',
                errorMessage: null,
                installedCapabilities: '[]',
                resolvedDependencies: JSON.stringify(manifest.dependencies || []),
                manifest: manifest as any,
                installedBy: installedBy || 'system',
          signedManifestHash: signatureVerification.valid ? signatureVerification.manifestHash ?? null : null,
          signature: signatureVerification.signatureJson ?? null,
          signingKeyId: signatureVerification.keyId ?? null,
                installedAt: null,
                uninstalledAt: null,
                uninstalledBy: null
              }
            })
          } else {
            throw createErr
          }
        } else {
          throw createErr
        }
      }
    }
    logRecordId = logRecord.id

    // 7. 遍历能力组件，写入对应底层表，并注册能力
    for (const entry of manifest.capabilities) {
      const scopedCapId = toScopedId(entry.id)
      // 7a. 写入各自实体表
      if (entry.type === 'skill') {
        let dbSkill = await activePrisma.skill.findUnique({ where: { id: scopedCapId } })
        if (!dbSkill) {
          const conflictingSkill = await activePrisma.skill.findUnique({
            where: {
              workspaceId_name: {
                workspaceId,
                name: entry.displayName
              }
            }
          })
          if (conflictingSkill) {
            // P0-1 修复：Skill 表有 @@unique([workspaceId, name]) 约束，同名冲突无法像 Agent
            //   那样并存。修复前不区分来源一律物理删除，会静默抹掉用户自建（CUSTOM）与
            //   内置（BUILTIN）技能及其 SkillBinding，且不写审计。
            //   现仅允许清理历史包残留（source=EXTERNAL，写审计）；其余 fail-fast 终止安装，
            //   由已注册能力回滚 + installation failed 审计兜底，交由人工裁决。
            if (conflictingSkill.source === 'EXTERNAL') {
              console.warn(`[installPack] 发现同名历史包技能 [${entry.displayName}]，正在清理旧 ID: ${conflictingSkill.id}`)
              await activeWriteAuditLog({
                actor: installedBy || 'system',
                action: 'pack.install.warning',
                targetType: 'skill',
                targetId: conflictingSkill.id,
                detail: `清理同名历史包技能 ${conflictingSkill.id}（displayName=${entry.displayName}），为 ${scopedCapId} 让位`,
                riskLevel: 'low',
                workspaceId
              })
              await activePrisma.skill.delete({ where: { id: conflictingSkill.id } })
            } else {
              throw new PackAssetConflictError(
                manifest.packId,
                'skill',
                entry.displayName,
                conflictingSkill.id,
                conflictingSkill.source
              )
            }
          }
        }
        dbSkill = await activePrisma.skill.findUnique({ where: { id: scopedCapId } })
        if (dbSkill) {
          await activePrisma.skill.update({
            where: { id: scopedCapId },
            data: {
              version: entry.version,
              description: entry.description,
              status: 'active',
              skillMdContent: entry.skillMdContent || null,
            }
          })
        } else {
          await activePrisma.skill.create({
            data: {
              id: scopedCapId,
              workspaceId,
              name: entry.displayName,
              description: entry.description,
              version: entry.version,
              // P3 修复（2026-07-30）：从 entry.tags 首项推导 category，fallback 'general'
              //   Skill 表 category 字段必填无 default，manifest-compiler 当前读取 harnessTags/tags
              //   未来可扩展 manifest-compiler 读取 skill yaml 的 category 字段以更精确分类
              category: (entry.tags && entry.tags[0]) || 'general',
              source: 'EXTERNAL',
              status: 'active',
              inputSchema: JSON.stringify(entry.inputSchema),
              outputSchema: JSON.stringify(entry.outputSchema),
              // P1-3 修复（2026-07-19）：usedByAgents JSON 字段已弃用，真相源为 SkillBinding 表。
              // 保留 "[]" 仅因 schema 非空约束；读取路径见 /api/skills/batch-bindings/route.ts
              usedByAgents: '[]',
              scenarios: JSON.stringify(entry.tags || []),
              // P3 修复（2026-07-30）：移除硬编码 automationLevel: 'L2'，让 schema @default("L2") 生效
              //   Skill 表 schema L.622 已声明 automationLevel String @default("L2")
              skillMdContent: entry.skillMdContent || null,
            }
          })
        }
      } else if (entry.type === 'connector') {
        const dbConn = await activePrisma.connector.findUnique({ where: { id: scopedCapId } })
        if (dbConn) {
          await activePrisma.connector.update({
            where: { id: scopedCapId },
            data: {
              description: entry.description,
              packId: manifest.packId,
              config: sanitizeConfigTemplate(entry.configTemplate || {}) as Prisma.InputJsonValue
            }
          })
        } else {
          await activePrisma.connector.create({
            data: {
              id: scopedCapId,
              workspaceId,
              name: entry.displayName,
              iconEmoji: '🔌',
              description: entry.description,
              status: 'available',
              // P3 修复（2026-07-30）：从 entry.tags 推导 category（manifest-compiler L.124 已将 conn.category 放入 tags）
              category: (entry.tags && entry.tags[0]) || 'general',
              permissions: JSON.stringify(['read', 'write']),
              usedByAgents: '[]',
              packId: manifest.packId,
              config: sanitizeConfigTemplate(entry.configTemplate || {}) as Prisma.InputJsonValue
            }
          })
        }
      } else if (entry.type === 'workflow') {
        const dbWorkflow = await activePrisma.workflow.findUnique({ where: { id: scopedCapId } })
        
        // 级联重写 Nodes 中的 ID 引用 (智能体/技能/连接器)
        const rawNodes = (entry.workflowDefinition?.nodes || []) as any[]
        const scopedNodes = rawNodes.map((node: any) => {
          const updatedNode = { ...node }
          if (updatedNode.config) {
            updatedNode.config = { ...updatedNode.config }
            if (updatedNode.config.skillId && (packSkillIds.has(updatedNode.config.skillId) || packSkillIds.has(updatedNode.config.skillId.replace(/^skill-/, '')))) {
              updatedNode.config.skillId = toScopedId(updatedNode.config.skillId)
            }
            if (updatedNode.config.agentId && packAgentIds.has(updatedNode.config.agentId)) {
              updatedNode.config.agentId = toScopedId(updatedNode.config.agentId)
            }
            if (updatedNode.config.connectorId && packConnectorIds.has(updatedNode.config.connectorId)) {
              updatedNode.config.connectorId = toScopedId(updatedNode.config.connectorId)
            }
            // P2 修复（2026-07-30）：移除 condition 节点 variable/expected 硬编码补丁
            //   原实现无差别将所有 condition 节点缺失字段补为 'risk'/'no-risk'，
            //   这对非风险判断类 condition 节点是错误的。
            //   特定节点（check-risk）的补丁已在 runtime-engine.ts L.330-342 有上下文地处理，
            //   此处不再做无差别补全，缺失字段由运行时引擎按节点 id 上下文处理。
            // 自愈补丁：注入 industryId
            if (!updatedNode.config.industryId) {
              updatedNode.config.industryId = manifest.packId
            }
            // 自愈补丁：skill/connector 节点确保 capabilityId 字段存在
            if ((updatedNode.kind === 'skill' || updatedNode.config?.nodeType === 'skill') && updatedNode.config.skillId && !updatedNode.config.capabilityId) {
              updatedNode.config.capabilityId = updatedNode.config.skillId
            }
          }
          if (updatedNode.skillId && (packSkillIds.has(updatedNode.skillId) || packSkillIds.has(updatedNode.skillId.replace(/^skill-/, '')))) {
            updatedNode.skillId = toScopedId(updatedNode.skillId)
          }
          if (updatedNode.agentId && packAgentIds.has(updatedNode.agentId)) {
            updatedNode.agentId = toScopedId(updatedNode.agentId)
          }
          return updatedNode
        })

        const workflowData = {
          description: entry.description,
          nodes: JSON.stringify(scopedNodes),
          edges: JSON.stringify(entry.workflowDefinition?.edges || [])
        }

        if (dbWorkflow) {
          await activePrisma.workflow.update({
            where: { id: scopedCapId },
            data: workflowData
          })
        } else {
          await activePrisma.workflow.create({
            data: {
              id: scopedCapId,
              workspaceId,
              name: entry.displayName,
              description: entry.description,
              status: 'active',
              nodes: JSON.stringify(scopedNodes),
              edges: JSON.stringify(entry.workflowDefinition?.edges || []),
              industryId: manifest.packId,
              templateId: entry.id
            }
          })
        }
      }

      // 7b. 版本化能力注册到 Registry
      try {
        await activeRegisterCapability({
          capabilityId: scopedCapId,
          capabilityType: entry.type as any,
          version: entry.version,
          workspaceId,
          displayName: entry.displayName,
          description: entry.description,
          inputSchema: entry.inputSchema,
          outputSchema: entry.outputSchema,
          tags: entry.tags,
          changelog: entry.changelog || `Installed from pack ${manifest.packId}`,
          publishedBy: installedBy || 'system',
          publishedAt: new Date()
        }, { prisma: activePrisma, writeAuditLog: activeWriteAuditLog })

        registeredCapIds.push({ id: scopedCapId, version: entry.version })
      } catch (err) {
        if (err instanceof CapabilityAlreadyRegisteredError) {
          // 幂等处理：写 warning 并跳过
          await activeWriteAuditLog({
            actor: installedBy || 'system',
            action: 'pack.install.warning',
            targetType: 'capability',
            targetId: scopedCapId,
            detail: `Capability ${scopedCapId}@${entry.version} already registered, skipping.`,
            riskLevel: 'low',
            workspaceId
          })
          registeredCapIds.push({ id: scopedCapId, version: entry.version })
        } else {
          throw err // 其他错误直接向上抛出，触发回滚
        }
      }
    }

    // 7c. 写入智能体实体表
    const agents = (manifest as any).agents || []
    if (Array.isArray(agents)) {
      for (const agent of agents) {
        const scopedAgentId = toScopedId(agent.id)
        // 防御性去重（2026-09-07 收紧）：仅清理同名的历史包安装残留（source=pack），
        //   避免同包重装/换 ID 造成重复条目。
        //   不再波及 source=demo（seed 演示假数据）与 source=custom（用户自建）——
        //   原实现无差别删除同名实体，曾导致管理员 3 个 mock 智能体被静默物理删除，
        //   且不写 AuditLog。冲突的 demo/custom 实体改为告警，交由人工裁决。
        const conflictingAgents = await activePrisma.agent.findMany({
          where: {
            workspaceId,
            name: agent.name,
            id: { not: scopedAgentId }
          }
        })
        const deletable = conflictingAgents.filter((a: any) => a.source === 'pack')
        const protectedOnes = conflictingAgents.filter((a: any) => a.source !== 'pack')
        if (protectedOnes.length > 0) {
          console.warn(`[installPack] 智能体 [${agent.name}] 与现有非包资产同名，已跳过自动清理（需人工裁决）: ${protectedOnes.map((a: any) => `${a.id}(source=${a.source})`).join(', ')}`)
        }
        if (deletable.length > 0) {
          console.warn(`[installPack] 发现同名历史包实体 [${agent.name}]，正在清理旧 ID: ${deletable.map((a: any) => a.id).join(', ')}`)
          await activePrisma.agent.deleteMany({
            where: {
              id: { in: deletable.map((a: any) => a.id) }
            }
          })
        }
        const boundSkills = (agent.bindSkills || agent.skills || []).map((s: string) => {
          const rawSkillId = s.startsWith('skill-') ? s : `skill-${s}`
          const cleanSkillId = rawSkillId.replace(/^skill-/, '')
          if (packSkillIds.has(cleanSkillId) || packSkillIds.has(rawSkillId)) {
            return toScopedId(rawSkillId)
          }
          return rawSkillId
        }).filter((skillId: string) => {
          const cleanSkillId = skillId.replace(new RegExp(`^${workspaceId}:skill-`), '').replace(/^skill-/, '')
          const exists = packSkillIds.has(cleanSkillId) || packSkillIds.has(`skill-${cleanSkillId}`) || packSkillIds.has(skillId)
          if (!exists) {
            console.warn(`[installPack] Agent ${agent.id} 引用了本包未声明的技能 ${skillId}，已跳过 SkillBinding 创建`)
          }
          return exists
        })
        const boundConnectors = (agent.bindConnectors || []).map((c: string) => {
          if (packConnectorIds.has(c)) {
            return toScopedId(c)
          }
          return c
        }).filter((connectorId: string) => {
          const exists = packConnectorIds.has(connectorId.replace(`${workspaceId}:`, ''))
          if (!exists) {
            console.warn(`[installPack] Agent ${agent.id} 引用了本包未声明的连接器 ${connectorId}，已跳过绑定`)
          }
          return exists
        })

        const dbAgent = await activePrisma.agent.findUnique({ where: { id: scopedAgentId } })
        // 岗位编排分类标签（2026-10-29 编排重构）：包 manifest agent JSON 的 position
        // 字段（marketing/sales/support/ops/general）以 `岗位:` 规范标签追加进 category，
        // 供 lib/agent-taxonomy 数据驱动归域；存量数据无标签时由关键词兜底。
        const categoryTags: string[] = Array.isArray(agent.category) ? [...agent.category] : []
        if (typeof agent.position === 'string' && agent.position) {
          categoryTags.push(`岗位:${agent.position}`)
        }
        const agentData = {
          name: agent.name,
          role: agent.role,
          description: agent.description || "",
          status: agent.status || "active",
          source: "pack",
          category: JSON.stringify(categoryTags),
          bindSkills: JSON.stringify(boundSkills),
          bindConnectors: JSON.stringify(boundConnectors),
          memoryPermission: agent.memoryPermission || "read-write",
          // P3 修复（2026-07-30）：移除硬编码 harnessVersion/automationLevel fallback
          //   Agent 表 schema L.201-202 已声明 @default("v1.0.0") / @default("L2")
          //   原代码 harnessVersion fallback "1.0.0" 与 schema default "v1.0.0" 不一致
          //   移除后：create 路径用 schema default；update 路径不再覆盖已有值（合理，升级不应覆盖用户配置）
          //   若 manifest 显式声明了这些字段，仍可通过下面条件加入
          ...(agent.harnessVersion ? { harnessVersion: agent.harnessVersion } : {}),
          ...(agent.automationLevel ? { automationLevel: agent.automationLevel } : {}),
          canDo: JSON.stringify(agent.canDo || []),
          cannotDo: JSON.stringify(agent.cannotDo || []),
          statsJson: JSON.stringify(agent.statsJson || agent.stats || {}),
          lastActive: agent.lastActive || new Date().toISOString(),
          industryId: agent.industryId || manifest.packId,
          templateId: agent.templateId || agent.id,
          // Phase1 精品化（2026-08-26）：外挂插件声明透传落库（additive 可空列）
          ...(agent.externalPluginHooks ? { externalPluginHooks: JSON.stringify(agent.externalPluginHooks) } : {}),
          ...(agent.harnessConfig ? { harnessConfigJson: JSON.stringify(agent.harnessConfig) } : {}),
        }

        if (dbAgent) {
          await activePrisma.agent.update({
            where: { id: scopedAgentId },
            data: agentData
          })
        } else {
          await activePrisma.agent.create({
            data: {
              id: scopedAgentId,
              workspaceId,
              ...agentData
            }
          })
        }

        // P0-3 修复（2026-07-07）：行业包安装 Agent 时补齐 SkillBinding 记录。
        // 设计依据：AGENTS.md §4.1 SkillBinding 是 Harness Runtime 治理对象；
        //           §3.2.1 行业包安装本身已是治理门禁流程，安装时创建 SkillBinding 不违反治理意图。
        // 修复前：仅写 Agent.bindSkills JSON 字段，SkillBinding 表为空，
        //         导致 SkillDetailPanel「已绑定智能体」永远显示「暂未绑定至任何智能体」。
        // 修复后：bindSkills JSON 与 SkillBinding 表双写，保持数据一致性。
        // 使用 upsert（而非 create）利用 @@unique([agentId, skillId]) 约束实现幂等：
        // 重装或升级时不会因唯一约束冲突而失败。
        // P0-4 修复（2026-07-08）：升级时先删除旧 SkillBinding，再创建新绑定。
        // 原因：Agent 升级时 bindSkills 可能变化（增删改），仅 upsert 会保留旧绑定并触发外键冲突。
        await activePrisma.skillBinding.deleteMany({
          where: { agentId: scopedAgentId }
        })

        for (const skillId of boundSkills) {
          await activePrisma.skillBinding.create({
            data: {
              workspaceId,
              agentId: scopedAgentId,
              skillId
            }
          })
        }
      }
    }

    // 7d-pre. 升级场景：先卸载旧版本的 Runtime 轨挂载
    //   （旧版本即将被 8b 废弃；先退场避免同名 effect 的新旧覆盖残留）
    const previousInstalled = await activePrisma.industryPackInstallation.findFirst({
      where: {
        workspaceId,
        packId: manifest.packId,
        status: 'installed',
        id: { not: logRecordId },
      },
      orderBy: { createdAt: 'desc' },
    })
    if (previousInstalled) {
      const previousMetas = extractDisposerMetas(previousInstalled)
      if (previousMetas) {
        const activeUnmount = deps?.unmountPackEffects || unmountPackEffects
        await activeUnmount(manifest.packId, previousMetas, {
          writeAuditLog: bridgeRuntimeAudit(activeWriteAuditLog, installedBy || 'system', workspaceId, traceId),
        })
        await activePrisma.industryPackInstallation.update({
          where: { id: previousInstalled.id },
          data: { runtimeDisposers: Prisma.JsonNull, runtimeUnmountedAt: new Date() },
        })
      }
    }

    // 7d. Runtime 轨：按 manifest.runtimeEffects 挂载运行时副作用（设计文档 §5.1）
    //     挂载失败时 mounter 内部已逆序回滚，随后异常落入下方 catch 执行 DB 轨回滚（RT-201）
    const runtimeEffects = extractRuntimeEffects(manifest)
    let runtimeDisposers: RuntimeDisposerMeta[] | null = null
    if (runtimeEffects) {
      const activeMount = deps?.mountPackEffects || mountPackEffects
      const activeGetCtx = deps?.getPackRuntimeContext || getPackRuntimeContext
      const mountResult = await activeMount(
        manifest.packId,
        scopeRuntimeEffects(runtimeEffects, workspaceId),
        activeGetCtx(),
        {
          loadModule: loadPackModule,
          readFile: readPackAsset,
          writeAuditLog: bridgeRuntimeAudit(activeWriteAuditLog, installedBy || 'system', workspaceId, traceId),
        },
      )
      runtimeDisposers = mountResult.disposers
    }

    // 8. 标记安装成功（含 Runtime 轨挂载元数据）
    const capList = registeredCapIds.map(c => `${c.id}@${c.version}`)
    const updated = await activePrisma.industryPackInstallation.update({
      where: { id: logRecordId },
      data: {
        status: 'installed',
        installedCapabilities: JSON.stringify(capList),
        installedAt: new Date(),
        ...(runtimeDisposers ? {
          runtimeDisposers: runtimeDisposers as unknown as Prisma.InputJsonValue,
          runtimeMountedAt: new Date(),
        } : {}),
      }
    })

    // 8b. 升级时自动废弃旧的已安装版本（AGENTS.md §4.3 Harness Bundle 灰度与生命周期）
    await activePrisma.industryPackInstallation.updateMany({
      where: {
        workspaceId,
        packId: manifest.packId,
        id: { not: logRecordId },
        status: 'installed'
      },
      data: {
        status: 'deprecated'
      }
    })

    // 9. 更新审计日志状态为 success
    await activeUpdateAuditEntry({
      auditId,
      status: 'success',
      detail: `Successfully installed pack ${manifest.packId}@${manifest.packVersion} with ${capList.length} capabilities.`
    })

    return updated

  } catch (error: any) {
    // 异常处理：回滚流程
    // 逐个遍历 registeredCapIds 执行 deprecateCapability
    for (const regCap of registeredCapIds) {
      try {
        await activeDeprecateCapability(
          regCap.id,
          regCap.version,
          `Rollback installation failure of pack ${manifest.packId}@${manifest.packVersion}`,
          installedBy || 'system',
          { prisma: activePrisma, writeAuditLog: activeWriteAuditLog }
        )
      } catch (deprecateErr) {
        console.error(`[installPack Rollback] Failed to deprecate ${regCap.id}@${regCap.version}:`, deprecateErr)
      }
    }

    if (logRecordId) {
      try {
        await activePrisma.industryPackInstallation.update({
          where: { id: logRecordId },
          data: {
            status: 'failed',
            errorMessage: error instanceof Error ? error.message : 'Unknown error occurred during component setup'
          }
        })
      } catch (dbErr) {
        console.error(`[installPack Rollback] Failed to update installation status:`, dbErr)
      }
    }

    // 更新审计日志状态为 failed
    await activeUpdateAuditEntry({
      auditId,
      status: 'failed',
      detail: `Installation failed for pack ${manifest.packId}. Error: ${error.message || 'Unknown error'}`
    })

    throw error
  }
}

/**
 * 卸载 Industry Pack
 *
 * 卸载行为说明（P2 修复 2026-07-30 澄清注释）：
 *   - 能力（Skill/Connector/Workflow）：通过 deprecateCapability 软废弃，保留 CapabilityVersion 记录以便回滚
 *   - 智能体（Agent）：物理删除（prisma.agent.delete），因为 Agent 是行业包专属资产，不保留废弃记录
 *   - 安装记录：状态变更为 uninstalled，记录 uninstalledAt/uninstalledBy，记录本身保留以供审计
 */
export async function uninstallPack(
  packId: string,
  packVersion: string,
  workspaceId: string,
  uninstalledBy?: string,
  deps?: PackLoaderDeps
): Promise<IndustryPackInstallation> {
  const activePrisma = deps?.prisma || prisma
  const activeWriteAuditLog = deps?.writeAuditLog || writeAuditLog
  const activeDeprecateCapability = deps?.deprecateCapability || deprecateCapability

  // 1. 查找 installed 记录
  const inst = await activePrisma.industryPackInstallation.findFirst({
    where: {
      workspaceId,
      packId,
      packVersion,
      status: 'installed'
    }
  })
  if (!inst) {
    throw new PackInstallationNotFoundError(packId, packVersion)
  }

  // 2. 状态标为 uninstalling
  await activePrisma.industryPackInstallation.update({
    where: { id: inst.id },
    data: { status: 'uninstalling' }
  })

  // 3. 预记录审计日志（traceId 贯穿 DB 轨主审计与 Runtime 轨审计，RT-404）
  const activeCreateAuditEntry = deps?.createAuditEntry || createAuditEntry
  const activeUpdateAuditEntry = deps?.updateAuditEntry || updateAuditEntry
  const traceId = `trace-${crypto.randomUUID()}`

  const auditResult = await activeCreateAuditEntry({
    actor: uninstalledBy || 'system',
    action: 'pack.uninstall.started',
    targetType: 'pack',
    targetId: packId,
    riskLevel: 'medium',
    workspaceId,
    traceId,
    contextSnapshot: {
      packId,
      packVersion
    }
  })

  // 4. 对已安装的能力逐一执行 deprecate
  let capList: string[] = []
  try {
    capList = JSON.parse(inst.installedCapabilities)
  } catch {
    capList = []
  }

  // 4-pre. Runtime 轨先行：逆序执行 disposer（设计文档 §5.2；历史包无挂载则跳过）
  const disposerMetas = extractDisposerMetas(inst)
  if (disposerMetas) {
    const activeUnmount = deps?.unmountPackEffects || unmountPackEffects
    await activeUnmount(packId, disposerMetas, {
      writeAuditLog: bridgeRuntimeAudit(activeWriteAuditLog, uninstalledBy || 'system', workspaceId, traceId),
    })
  }

  try {
    for (const capStr of capList) {
      // capStr 格式为 "id@version"
      const atIdx = capStr.lastIndexOf('@')
      if (atIdx === -1) continue
      const capId = capStr.substring(0, atIdx)
      const capVer = capStr.substring(atIdx + 1)

      await activeDeprecateCapability(
        capId,
        capVer,
        `Pack ${packId}@${packVersion} uninstalled`,
        uninstalledBy || 'system',
        { prisma: activePrisma, writeAuditLog: activeWriteAuditLog }
      )
    }

    // 4b. 卸载该包关联的所有智能体
    const manifest = inst.manifest as any
    const agents = manifest?.agents || []
    const toScopedId = (id: string) => {
      if (!id) return id
      const prefix = `${workspaceId}:`
      if (id.startsWith(prefix)) return id
      return `${prefix}${id}`
    }
    if (Array.isArray(agents)) {
      for (const agent of agents) {
        if (!agent.id) continue
        const scopedAgentId = toScopedId(agent.id)
        const exists = await activePrisma.agent.findUnique({
          where: { id: scopedAgentId }
        })
        if (exists) {
          console.log(`[uninstallPack] 清理卸载包绑定的智能体 ID: ${scopedAgentId}`)
          await activePrisma.agent.delete({
            where: { id: scopedAgentId }
          })
        }
      }
    }

    // 5. 更新状态为 uninstalled（清空 Runtime 轨挂载元数据）
    const updated = await activePrisma.industryPackInstallation.update({
      where: { id: inst.id },
      data: {
        status: 'uninstalled',
        uninstalledAt: new Date(),
        uninstalledBy: uninstalledBy || 'system',
        runtimeDisposers: Prisma.JsonNull,
        runtimeUnmountedAt: new Date(),
      }
    })

    // 6. 更新审计日志状态为 success
    await activeUpdateAuditEntry({
      auditId: auditResult.auditId,
      status: 'success',
      detail: `Successfully uninstalled pack ${packId}@${packVersion}. All ${capList.length} capabilities are deprecated.`
    })

    return updated
  } catch (error: any) {
    // 卸载失败，回滚状态并记录失败审计
    await activePrisma.industryPackInstallation.update({
      where: { id: inst.id },
      data: { status: 'installed' }
    })

    await activeUpdateAuditEntry({
      auditId: auditResult.auditId,
      status: 'failed',
      detail: `Uninstall failed for pack ${packId}. Error: ${error.message || 'Unknown error'}`
    })

    throw error
  }
}

/**
 * 加载指定行业包（packId = industryId）的 Manifest。
 *
 * 从 Workspace 最近一次 installed 状态的安装记录中提取 manifest，
 * 供 Wizard 意图解析等上层模块按 industryId 动态读取技能、工作流等行业资产。
 */
export async function loadManifest(
  industryId: string,
  workspaceId: string,
  deps?: PackLoaderDeps
): Promise<IndustryPackManifest | null> {
  const activePrisma = deps?.prisma || prisma
  const inst = await activePrisma.industryPackInstallation.findFirst({
    where: {
      workspaceId,
      packId: industryId,
      status: 'installed'
    },
    orderBy: { createdAt: 'desc' }
  })
  if (!inst) {
    return null
  }
  return inst.manifest as unknown as IndustryPackManifest
}

/**
 * 获取 Industry Pack 安装记录
 */
export async function getPackInstallation(
  packId: string,
  workspaceId: string,
  packVersion?: string
): Promise<IndustryPackInstallation | null> {
  const queryClause: any = {
    workspaceId,
    packId
  }
  if (packVersion) {
    queryClause.packVersion = packVersion
  }
  return await prisma.industryPackInstallation.findFirst({
    where: queryClause,
    orderBy: { createdAt: 'desc' }
  })
}

/**
 * 分页列出已安装的 Industry Packs
 */
export async function listInstalledPacks(
  workspaceId: string,
  options?: {
    targetIndustry?: string
    status?: string
    page?: number
    pageSize?: number
  }
): Promise<{ packs: (IndustryPackInstallation & { latestVersion: string })[]; total: number }> {
  const page = options?.page || 1
  const pageSize = options?.pageSize || 10
  const skip = (page - 1) * pageSize

  const whereClause: any = { workspaceId }
  if (options?.status) {
    whereClause.status = options.status
  }
  if (options?.targetIndustry) {
    whereClause.manifest = {
      path: ['targetIndustry'],
      equals: options.targetIndustry
    }
  }

  const [packs, total] = await Promise.all([
    prisma.industryPackInstallation.findMany({
      where: whereClause,
      orderBy: { createdAt: 'desc' },
      skip,
      take: pageSize
    }),
    prisma.industryPackInstallation.count({
      where: whereClause
    })
  ])

  // P6-3 版本 bug 修复：附加 manifest 最新版本，供升级弹窗/徽章等 UI 数据驱动
  // （此前 pack-upgrade-modal 硬编码 LATEST_VERSIONS=1.1.0，与 manifest 实际 1.2.0 脱节，
  //   导致已安装 1.1.0 的用户永远收不到升级提示）。
  // compilePackManifest 有 SDK 层缓存；manifest 编译失败时降级为当前安装版本，不阻断列表。
  const packsWithLatest = packs.map((p) => {
    let latestVersion = p.packVersion
    // 2026-10-28 验收修复：安装快照 manifest 是裁剪形态（无 packType），分类须回源真相。
    // 注意 packType 须取自 getCachedManifest（原始 manifest，schema 含 packType）——
    // compilePackManifest 的编译输出会丢弃该字段（生产库快照已实证）。
    // 库包过滤（available route）曾使「按可用目录反推 packType」失真，导致官方插件
    // 安装记录漏进 GICS 行业包页并误触多包激活警告。
    let packType = "unknown"
    try {
      const compiled = compilePackManifest(p.packId)
      latestVersion = compiled.packVersion ?? p.packVersion
      const raw = getCachedManifest(p.packId) as { packType?: unknown }
      if (typeof raw?.packType === "string" && raw.packType) packType = raw.packType
    } catch {
      // manifest 缺失/非法：保持当前版本，避免误导升级
    }
    return { ...p, latestVersion, packType }
  })

  return { packs: packsWithLatest, total }
}

/**
 * 从 Capability Registry Health 聚合健康度统计
 */
export async function refreshPackHealthFromRegistry(
  workspaceId: string,
  deps?: PackLoaderDeps
): Promise<{ healthy: number; degraded: number; unhealthy: number; unknown: number }> {
  const activePrisma = deps?.prisma || prisma
  const activeWriteAuditLog = deps?.writeAuditLog || writeAuditLog

  const result = { healthy: 0, degraded: 0, unhealthy: 0, unknown: 0 }

  // 1. 获取所有状态为 installed 的包
  const installedPacks = await activePrisma.industryPackInstallation.findMany({
    where: { workspaceId, status: 'installed' }
  })

  const uniqueCaps = new Set<string>()
  for (const pack of installedPacks) {
    try {
      const capList: string[] = JSON.parse(pack.installedCapabilities)
      capList.forEach(c => uniqueCaps.add(c))
    } catch {
      // ignore JSON parse error
    }
  }

  // 2. 对每个唯一的能力 ID 查询健康状态并计数
  for (const capStr of uniqueCaps) {
    const atIdx = capStr.lastIndexOf('@')
    if (atIdx === -1) continue
    const capId = capStr.substring(0, atIdx)
    const capVer = capStr.substring(atIdx + 1)

    const versionRecord = await activePrisma.capabilityVersion.findUnique({
      where: {
        capabilityId_version: {
          capabilityId: capId,
          version: capVer
        }
      }
    })

    if (versionRecord) {
      const status = versionRecord.healthStatus as string
      if (status === 'healthy') result.healthy++
      else if (status === 'degraded') result.degraded++
      else if (status === 'unhealthy') result.unhealthy++
      else result.unknown++
    } else {
      result.unknown++
    }
  }

  // 3. 写入审计日志记录健康情况
  await activeWriteAuditLog({
    actor: 'system',
    action: 'pack.health.aggregated',
    targetType: 'pack',
    targetId: 'all',
    detail: `Aggregated health metrics: healthy=${result.healthy}, degraded=${result.degraded}, unhealthy=${result.unhealthy}, unknown=${result.unknown}`,
    riskLevel: 'low',
    workspaceId
  })

  return result
}

/**
 * 停用（暂停）Industry Pack
 */
export async function deactivatePack(
  packId: string,
  workspaceId: string,
  deactivatedBy?: string,
  deps?: PackLoaderDeps
): Promise<IndustryPackInstallation> {
  const activePrisma = deps?.prisma || prisma
  const activeWriteAuditLog = deps?.writeAuditLog || writeAuditLog
  const activeDeprecateCapability = deps?.deprecateCapability || deprecateCapability

  // 1. 查找 installed 记录
  const inst = await activePrisma.industryPackInstallation.findFirst({
    where: {
      workspaceId,
      packId,
      status: 'installed'
    }
  })
  if (!inst) {
    throw new PackInstallationNotFoundError(packId)
  }

  // 2. 预记录审计日志（traceId 贯穿 DB 轨主审计与 Runtime 轨审计，RT-404）
  const activeCreateAuditEntry = deps?.createAuditEntry || createAuditEntry
  const activeUpdateAuditEntry = deps?.updateAuditEntry || updateAuditEntry
  const traceId = `trace-${crypto.randomUUID()}`

  const auditResult = await activeCreateAuditEntry({
    actor: deactivatedBy || 'system',
    action: 'pack.deactivate.started',
    targetType: 'pack',
    targetId: packId,
    riskLevel: 'medium',
    workspaceId,
    traceId,
    contextSnapshot: {
      packId,
      packVersion: inst.packVersion
    }
  })

  // 3. 对已安装的能力逐一执行 deprecate (软下线)
  let capList: string[] = []
  try {
    capList = JSON.parse(inst.installedCapabilities)
  } catch {
    capList = []
  }

  // 3-pre. Runtime 轨先行：逆序执行 disposer（设计文档 §5.3；历史包无挂载则跳过）
  const deactivateDisposerMetas = extractDisposerMetas(inst)
  if (deactivateDisposerMetas) {
    const activeUnmount = deps?.unmountPackEffects || unmountPackEffects
    await activeUnmount(packId, deactivateDisposerMetas, {
      writeAuditLog: bridgeRuntimeAudit(activeWriteAuditLog, deactivatedBy || 'system', workspaceId, traceId),
    })
  }

  try {
    for (const capStr of capList) {
      const atIdx = capStr.lastIndexOf('@')
      if (atIdx === -1) continue
      const capId = capStr.substring(0, atIdx)
      const capVer = capStr.substring(atIdx + 1)

      await activeDeprecateCapability(
        capId,
        capVer,
        `Pack ${packId}@${inst.packVersion} deactivated (paused)`,
        deactivatedBy || 'system',
        { prisma: activePrisma, writeAuditLog: activeWriteAuditLog }
      )
    }

    // 4. 更新状态为 paused（清空 Runtime 轨挂载元数据）
    const updated = await activePrisma.industryPackInstallation.update({
      where: { id: inst.id },
      data: {
        status: 'paused',
        runtimeDisposers: Prisma.JsonNull,
        runtimeUnmountedAt: new Date(),
      }
    })

    // 5. 写入审计日志为 success
    await activeUpdateAuditEntry({
      auditId: auditResult.auditId,
      status: 'success',
      detail: `Successfully deactivated pack ${packId}@${inst.packVersion}. All ${capList.length} capabilities are deprecated.`
    })

    return updated
  } catch (error: any) {
    // 失败回滚
    await activePrisma.industryPackInstallation.update({
      where: { id: inst.id },
      data: { status: 'installed' }
    })

    await activeUpdateAuditEntry({
      auditId: auditResult.auditId,
      status: 'failed',
      detail: `Deactivation failed for pack ${packId}. Error: ${error.message || 'Unknown error'}`
    })

    throw error
  }
}

/**
 * 启用（恢复激活）一个已被暂停的 Industry Pack
 */
export async function activatePack(
  packId: string,
  workspaceId: string,
  activatedBy?: string,
  deps?: PackLoaderDeps
): Promise<IndustryPackInstallation> {
  const activePrisma = deps?.prisma || prisma
  const activeWriteAuditLog = deps?.writeAuditLog || writeAuditLog
  const activeReactivateCapability = deps?.reactivateCapability || reactivateCapability

  // 1. 查找 paused 记录
  const inst = await activePrisma.industryPackInstallation.findFirst({
    where: {
      workspaceId,
      packId,
      status: 'paused'
    }
  })
  if (!inst) {
    throw new PackInstallationNotFoundError(packId)
  }

  // 2. 预记录审计日志（traceId 贯穿 DB 轨主审计与 Runtime 轨审计，RT-404）
  const activeCreateAuditEntry = deps?.createAuditEntry || createAuditEntry
  const activeUpdateAuditEntry = deps?.updateAuditEntry || updateAuditEntry
  const traceId = `trace-${crypto.randomUUID()}`

  const auditResult = await activeCreateAuditEntry({
    actor: activatedBy || 'system',
    action: 'pack.activate.started',
    targetType: 'pack',
    targetId: packId,
    riskLevel: 'medium',
    workspaceId,
    traceId,
    contextSnapshot: {
      packId,
      packVersion: inst.packVersion
    }
  })

  // 3. 对已安装的能力逐一执行 reactivate (恢复上线)
  let capList: string[] = []
  try {
    capList = JSON.parse(inst.installedCapabilities)
  } catch {
    capList = []
  }

  try {
    for (const capStr of capList) {
      const atIdx = capStr.lastIndexOf('@')
      if (atIdx === -1) continue
      const capId = capStr.substring(0, atIdx)
      const capVer = capStr.substring(atIdx + 1)

      await activeReactivateCapability(
        capId,
        capVer,
        activatedBy || 'system',
        { prisma: activePrisma, writeAuditLog: activeWriteAuditLog }
      )
    }

    // 3b. Runtime 轨：重新挂载（设计文档 §5.3，从 manifest 快照读取 runtimeEffects）
    const activateRuntimeEffects = extractRuntimeEffects(inst.manifest)
    let activateDisposers: RuntimeDisposerMeta[] | null = null
    if (activateRuntimeEffects) {
      const activeMount = deps?.mountPackEffects || mountPackEffects
      const activeGetCtx = deps?.getPackRuntimeContext || getPackRuntimeContext
      const mountResult = await activeMount(
        packId,
        scopeRuntimeEffects(activateRuntimeEffects, workspaceId),
        activeGetCtx(),
        {
          loadModule: loadPackModule,
          readFile: readPackAsset,
          writeAuditLog: bridgeRuntimeAudit(activeWriteAuditLog, activatedBy || 'system', workspaceId, traceId),
        },
      )
      activateDisposers = mountResult.disposers
    }

    // 4. 更新状态为 installed（含 Runtime 轨挂载元数据）
    const updated = await activePrisma.industryPackInstallation.update({
      where: { id: inst.id },
      data: {
        status: 'installed',
        ...(activateDisposers ? {
          runtimeDisposers: activateDisposers as unknown as Prisma.InputJsonValue,
          runtimeMountedAt: new Date(),
          runtimeUnmountedAt: null,
        } : {}),
      }
    })

    // 5. 写入审计日志为 success
    await activeUpdateAuditEntry({
      auditId: auditResult.auditId,
      status: 'success',
      detail: `Successfully activated pack ${packId}@${inst.packVersion}. All ${capList.length} capabilities are reactivated.`
    })

    return updated
  } catch (error: any) {
    // 失败回滚为 paused
    try {
      await activePrisma.industryPackInstallation.update({
        where: { id: inst.id },
        data: { status: 'paused' }
      })
    } catch (dbErr) {
      console.error(`[activatePack Rollback] Failed to rollback status to paused:`, dbErr)
    }

    await activeUpdateAuditEntry({
      auditId: auditResult.auditId,
      status: 'failed',
      detail: `Activation failed for pack ${packId}. Error: ${error.message || 'Unknown error'}`
    })

    throw error
  }
}

/**
 * 从 manifest 快照恢复行业包 Agent 实体与 SkillBinding（rollback 主路径与失败补偿路径共用）。
 *
 * P0-4 修复抽取：修复前恢复逻辑内联在 rollbackPack 主路径中，失败补偿路径无法复用，
 * 且 Agent.bindSkills JSON 直接写入 manifest 原始值（未 scoped 化），与主安装路径
 * installPack（scoped 化 + 过滤未声明技能）不一致。
 * 本 helper 与主安装路径对齐：bindSkills 做 scoped 化 + 过滤本包未声明技能，
 * SkillBinding 采用先 deleteMany 再 create（利用 @@unique([agentId, skillId]) 幂等重建）。
 *
 * @returns 成功恢复的 Agent 数（单个 Agent 失败仅记录并继续，不阻断整体恢复）
 */
async function restorePackAgentsFromManifest(
  manifestSnapshot: unknown,
  packId: string,
  workspaceId: string,
  activePrisma: any,
): Promise<number> {
  const manifest = manifestSnapshot as any
  const agents = manifest?.agents || []
  if (!Array.isArray(agents) || agents.length === 0) return 0

  const toScopedId = (id: string) => {
    if (!id) return id
    const prefix = `${workspaceId}:`
    if (id.startsWith(prefix)) return id
    return `${prefix}${id}`
  }

  const capabilities = (manifest?.capabilities || []) as any[]
  const packSkillIds = new Set<string>()
  for (const cap of capabilities) {
    if (cap.type === 'skill' && cap.id) packSkillIds.add(cap.id)
  }

  let restored = 0
  for (const agent of agents) {
    if (!agent.id) continue
    const scopedAgentId = toScopedId(agent.id)
    try {
      // bindSkills scoped 化 + 过滤（与主安装路径 installPack L.779-793 一致）
      const boundSkills = (agent.bindSkills || agent.skills || []).map((s: string) => {
        const rawSkillId = s.startsWith('skill-') ? s : `skill-${s}`
        const cleanSkillId = rawSkillId.replace(/^skill-/, '')
        if (packSkillIds.has(cleanSkillId) || packSkillIds.has(rawSkillId)) {
          return toScopedId(rawSkillId)
        }
        return rawSkillId
      }).filter((skillId: string) => {
        const cleanSkillId = skillId.replace(new RegExp(`^${workspaceId}:skill-`), '').replace(/^skill-/, '')
        const exists = packSkillIds.has(cleanSkillId) || packSkillIds.has(`skill-${cleanSkillId}`) || packSkillIds.has(skillId)
        if (!exists) {
          console.warn(`[restorePackAgents] Agent ${agent.id} 引用了本包未声明的技能 ${skillId}，已跳过 SkillBinding 创建`)
        }
        return exists
      })
      const boundConnectors = (agent.bindConnectors || []).map((c: string) => {
        if (capabilities.some((cap) => cap.type === 'connector' && cap.id === c)) {
          return toScopedId(c)
        }
        return c
      })

      const agentData = {
        name: agent.name,
        role: agent.role,
        description: agent.description || '',
        status: agent.status || 'active',
        source: 'pack',
        category: JSON.stringify(agent.category || []),
        bindSkills: JSON.stringify(boundSkills),
        bindConnectors: JSON.stringify(boundConnectors),
        memoryPermission: agent.memoryPermission || 'read-write',
        // 与主安装路径一致（P3 修复）：不硬编码 harnessVersion/automationLevel fallback，
        // update 路径不覆盖已有值；若 manifest 显式声明则透传
        ...(agent.harnessVersion ? { harnessVersion: agent.harnessVersion } : {}),
        ...(agent.automationLevel ? { automationLevel: agent.automationLevel } : {}),
        canDo: JSON.stringify(agent.canDo || []),
        cannotDo: JSON.stringify(agent.cannotDo || []),
        statsJson: JSON.stringify(agent.statsJson || agent.stats || {}),
        industryId: agent.industryId || packId,
        templateId: agent.templateId || agent.id,
        // Phase1 精品化（2026-08-26）：外挂插件声明透传落库（additive 可空列）
        ...(agent.externalPluginHooks ? { externalPluginHooks: JSON.stringify(agent.externalPluginHooks) } : {}),
      }

      await activePrisma.agent.upsert({
        where: { id: scopedAgentId },
        update: agentData,
        create: {
          id: scopedAgentId,
          workspaceId,
          ...agentData
        }
      })

      // SkillBinding 重建：先清理旧绑定再创建（与主安装路径 deleteMany+create 语义一致，
      // 避免升级/回滚后 bindSkills 变化时残留过期绑定）
      await activePrisma.skillBinding.deleteMany({
        where: { agentId: scopedAgentId }
      })
      for (const skillId of boundSkills) {
        try {
          await activePrisma.skillBinding.create({
            data: {
              workspaceId,
              agentId: scopedAgentId,
              skillId
            }
          })
        } catch (bindErr) {
          console.error(`[restorePackAgents] 恢复 SkillBinding (${scopedAgentId} → ${skillId}) 失败:`, bindErr)
        }
      }
      restored++
    } catch (err) {
      console.error(`[restorePackAgents] 恢复 Agent ${scopedAgentId} 失败:`, err)
    }
  }
  return restored
}

/**
 * 回滚 Industry Pack 到上一个已安装版本
 *
 * 执行流程：
 * 1. 查找当前 installed 版本
 * 2. 查找最近一个 deprecated 版本（自动废弃的旧版本）
 * 3. 废弃当前版本的所有能力，重新激活上一版本的能力
 * 4. 恢复上一版本的 Agent 实体
 * 5. 更新两个 installation 记录的状态
 * 6. 全程记录 AuditLog（预记录→成功/失败）
 */
export async function rollbackPack(
  packId: string,
  workspaceId: string,
  rolledBackBy?: string,
  targetVersion?: string,
  deps?: PackLoaderDeps
): Promise<{
  previousInstallation: IndustryPackInstallation
  restoredInstallation: IndustryPackInstallation
}> {
  const activePrisma = deps?.prisma || prisma
  const activeWriteAuditLog = deps?.writeAuditLog || writeAuditLog
  const activeDeprecateCapability = deps?.deprecateCapability || deprecateCapability
  const activeReactivateCapability = deps?.reactivateCapability || reactivateCapability
  const activeCreateAuditEntry = deps?.createAuditEntry || createAuditEntry
  const activeUpdateAuditEntry = deps?.updateAuditEntry || updateAuditEntry

  // 1. 查找当前 installed 版本
  const currentInst = await activePrisma.industryPackInstallation.findFirst({
    where: { workspaceId, packId, status: 'installed' },
    orderBy: { createdAt: 'desc' }
  })

  if (!currentInst) {
    throw new PackInstallationNotFoundError(packId)
  }

  const currentVersion = currentInst.packVersion

  // 2. 查找回滚目标版本
  // P0-4 修复：回滚目标必须处于 deprecated 状态（升级时 8b 自动废弃产生的记录）。
  //   修复前：显式 targetVersion 仅校验存在性，failed/installing/paused/uninstalled 记录
  //   均可被"恢复"为 installed（能力清单不完整或已被清理）；自动选择的 fallback 分支
  //   status notIn ['uninstalled','uninstalling'] 同样会选中 failed/installing/paused。
  //   修复后：两条路径统一收紧为仅接受 deprecated，目标不存在/状态非法均 fail-fast。
  let targetInst: any = null

  if (targetVersion) {
    targetInst = await activePrisma.industryPackInstallation.findFirst({
      where: { workspaceId, packId, packVersion: targetVersion }
    })
    if (!targetInst) {
      throw new PackInstallationNotFoundError(packId, targetVersion)
    }
    if (targetInst.status !== 'deprecated') {
      throw new PackRollbackTargetInvalidError(packId, targetVersion, targetInst.status)
    }
  } else {
    targetInst = await activePrisma.industryPackInstallation.findFirst({
      where: { workspaceId, packId, status: 'deprecated' },
      orderBy: { createdAt: 'desc' }
    })
  }

  if (!targetInst) {
    throw new Error(`无法回滚：未找到 ${packId} 的历史废弃版本。请先安装新版本（旧版本将自动废弃）后再执行回滚。`)
  }

  const targetPackVersion = targetInst.packVersion

  if (targetPackVersion === currentVersion) {
    throw new Error(`回滚目标版本 ${targetPackVersion} 与当前版本相同，无需回滚`)
  }

  // 3. 预记录审计日志（traceId 贯穿 DB 轨主审计与 Runtime 轨审计，RT-404）
  const traceId = `trace-${crypto.randomUUID()}`
  const auditResult = await activeCreateAuditEntry({
    actor: rolledBackBy || 'system',
    action: 'pack.rollback.started',
    targetType: 'pack',
    targetId: packId,
    riskLevel: 'high',
    workspaceId,
    traceId,
    contextSnapshot: {
      packId,
      fromVersion: currentVersion,
      toVersion: targetPackVersion,
      rolledBackBy: rolledBackBy || 'system'
    }
  })
  const auditId = auditResult.auditId

  // 4. 解析能力列表
  let currentCapList: string[] = []
  try { currentCapList = JSON.parse(currentInst.installedCapabilities) } catch { /* ignore */ }

  let targetCapList: string[] = []
  try { targetCapList = JSON.parse(targetInst.installedCapabilities) } catch { /* ignore */ }

  // P0-4 修复：破坏性步骤进度标记 + 跨步骤状态提升（catch 补偿路径按进度逆序回补）。
  //   乐观置位：标记在对应步骤开始前置 true，若步骤中途失败，补偿动作均具备幂等性（重复执行无害）。
  let progressedUnmount = false
  let progressedDeprecateCurrent = false
  let progressedReactivateTarget = false
  let progressedAgents = false
  let progressedMountTarget = false
  let targetDisposers: RuntimeDisposerMeta[] | null = null
  const currentDisposerMetas = extractDisposerMetas(currentInst)
  const toScopedId = (id: string) => {
    if (!id) return id
    const prefix = `${workspaceId}:`
    if (id.startsWith(prefix)) return id
    return `${prefix}${id}`
  }

  try {
    // 5-pre. Runtime 轨先行：卸载当前版本的运行时挂载（设计文档 §5.4；历史包无挂载则跳过）
    if (currentDisposerMetas) {
      progressedUnmount = true
      const activeUnmount = deps?.unmountPackEffects || unmountPackEffects
      await activeUnmount(packId, currentDisposerMetas, {
        writeAuditLog: bridgeRuntimeAudit(activeWriteAuditLog, rolledBackBy || 'system', workspaceId, traceId),
      })
    }

    // 5a. 废弃当前版本的所有能力
    progressedDeprecateCurrent = true
    for (const capStr of currentCapList) {
      const atIdx = capStr.lastIndexOf('@')
      if (atIdx === -1) continue
      const capId = capStr.substring(0, atIdx)
      const capVer = capStr.substring(atIdx + 1)

      try {
        await activeDeprecateCapability(
          capId, capVer,
          `Rolled back from pack ${packId}@${currentVersion} to ${targetPackVersion}`,
          rolledBackBy || 'system',
          { prisma: activePrisma, writeAuditLog: activeWriteAuditLog }
        )
      } catch (err) {
        console.error(`[rollbackPack] 废弃能力 ${capId}@${capVer} 失败:`, err)
      }
    }

    // 5b. 重新激活目标版本的能力
    progressedReactivateTarget = true
    for (const capStr of targetCapList) {
      const atIdx = capStr.lastIndexOf('@')
      if (atIdx === -1) continue
      const capId = capStr.substring(0, atIdx)
      const capVer = capStr.substring(atIdx + 1)

      try {
        await activeReactivateCapability(
          capId, capVer,
          rolledBackBy || 'system',
          { prisma: activePrisma, writeAuditLog: activeWriteAuditLog }
        )
      } catch (err) {
        console.error(`[rollbackPack] 重新激活能力 ${capId}@${capVer} 失败:`, err)
      }
    }

    // 5c. 处理 Agent：清理当前版本的 Agent，恢复目标版本的 Agent
    // P0-4 修复：目标版本 Agent 恢复改走 restorePackAgentsFromManifest（rollback 主路径与
    //   失败补偿路径共用）。修复前内联 upsert 的 bindSkills 直接写 manifest 原始值（未 scoped 化），
    //   SkillBinding 用 upsert 不清理过期绑定；现与主安装路径对齐：scoped 化 + 过滤未声明技能
    //   + deleteMany+create 重建绑定。
    progressedAgents = true

    // 删除当前版本的 Agent
    const currentManifest = currentInst.manifest as any
    const currentAgents = currentManifest?.agents || []
    if (Array.isArray(currentAgents)) {
      for (const agent of currentAgents) {
        if (!agent.id) continue
        const scopedAgentId = toScopedId(agent.id)
        try {
          const exists = await activePrisma.agent.findUnique({ where: { id: scopedAgentId } })
          if (exists) {
            await activePrisma.agent.delete({ where: { id: scopedAgentId } })
          }
        } catch (err) {
          console.error(`[rollbackPack] 删除当前 Agent ${scopedAgentId} 失败:`, err)
        }
      }
    }

    // 恢复目标版本的 Agent（P0-4 修复：改走 restorePackAgentsFromManifest——bindSkills scoped 化
    //   + 过滤未声明技能 + SkillBinding deleteMany+create 重建，与主安装路径对齐；
    //   单个 Agent 失败仅记录不阻断，失败明细由 helper 内部日志承载）
    await restorePackAgentsFromManifest(targetInst.manifest, packId, workspaceId, activePrisma)

    // 5d. Runtime 轨：重新挂载目标版本的运行时副作用（设计文档 §5.4）
    const targetRuntimeEffects = extractRuntimeEffects(targetInst.manifest)
    if (targetRuntimeEffects) {
      progressedMountTarget = true
      const activeMount = deps?.mountPackEffects || mountPackEffects
      const activeGetCtx = deps?.getPackRuntimeContext || getPackRuntimeContext
      const mountResult = await activeMount(
        packId,
        scopeRuntimeEffects(targetRuntimeEffects, workspaceId),
        activeGetCtx(),
        {
          loadModule: loadPackModule,
          readFile: readPackAsset,
          writeAuditLog: bridgeRuntimeAudit(activeWriteAuditLog, rolledBackBy || 'system', workspaceId, traceId),
        },
      )
      targetDisposers = mountResult.disposers
    }

    // 6. 更新 installation 记录状态（含 Runtime 轨挂载元数据）
    const previousInstallation = await activePrisma.industryPackInstallation.update({
      where: { id: currentInst.id },
      data: {
        status: 'deprecated',
        runtimeDisposers: Prisma.JsonNull,
        runtimeUnmountedAt: new Date(),
      }
    })

    const restoredInstallation = await activePrisma.industryPackInstallation.update({
      where: { id: targetInst.id },
      data: {
        status: 'installed',
        installedAt: new Date(),
        installedBy: rolledBackBy || 'system',
        uninstalledAt: null,
        uninstalledBy: null,
        ...(targetDisposers ? {
          runtimeDisposers: targetDisposers as unknown as Prisma.InputJsonValue,
          runtimeMountedAt: new Date(),
          runtimeUnmountedAt: null,
        } : {}),
      }
    })

    // 7. 更新审计日志为 success
    await activeUpdateAuditEntry({
      auditId,
      status: 'success',
      detail: `成功回滚行业包 ${packId}：${currentVersion} → ${targetPackVersion}。` +
        `已废弃 ${currentCapList.length} 项能力，已恢复 ${targetCapList.length} 项能力。`
    })

    // 额外写一条明文审计
    await activeWriteAuditLog({
      actor: rolledBackBy || 'system',
      action: 'pack.rollback.completed',
      targetType: 'pack',
      targetId: packId,
      detail: `Rollback complete: ${currentVersion} → ${targetPackVersion}`,
      riskLevel: 'high',
      workspaceId,
      contextSnapshot: {
        fromVersion: currentVersion,
        toVersion: targetPackVersion,
        deprecatedCaps: currentCapList.length,
        restoredCaps: targetCapList.length
      }
    })

    return { previousInstallation, restoredInstallation }

  } catch (error: any) {
    // P0-4 修复：回滚失败补偿——按进度标记逆序回补已执行的破坏性步骤，避免留下脏状态
    //（目标 Runtime 已挂载 / 目标 Agent 已恢复而当前 Agent 已删除 / 目标能力已激活而当前能力
    //  已废弃 / 当前 Runtime 已卸载）。全部 best-effort：逐项 try/catch，不掩盖原始错误。
    const compensateErrs: string[] = []

    // 逆序 1：卸载已挂载的目标版本 Runtime（对应 5d）
    if (progressedMountTarget && targetDisposers) {
      try {
        const activeUnmount = deps?.unmountPackEffects || unmountPackEffects
        await activeUnmount(packId, targetDisposers, {
          writeAuditLog: bridgeRuntimeAudit(activeWriteAuditLog, rolledBackBy || 'system', workspaceId, traceId),
        })
      } catch (compErr: any) {
        compensateErrs.push(`卸载目标版本 Runtime 挂载失败: ${compErr?.message || compErr}`)
      }
    }

    // 逆序 2：删除已恢复的目标版本 Agent，再从 currentInst.manifest 快照恢复当前版本 Agent（对应 5c）。
    //   当前/目标版本可能共用同一 scoped Agent id，必须先删目标再恢复当前。
    if (progressedAgents) {
      try {
        const targetManifest = targetInst.manifest as any
        const targetAgents = targetManifest?.agents || []
        if (Array.isArray(targetAgents)) {
          for (const agent of targetAgents) {
            if (!agent.id) continue
            const scopedAgentId = toScopedId(agent.id)
            try {
              const exists = await activePrisma.agent.findUnique({ where: { id: scopedAgentId } })
              if (exists) {
                await activePrisma.agent.delete({ where: { id: scopedAgentId } })
              }
            } catch (delErr) {
              console.error(`[rollbackPack] 补偿：删除目标 Agent ${scopedAgentId} 失败:`, delErr)
            }
          }
        }
      } catch (compErr: any) {
        compensateErrs.push(`删除目标版本 Agent 失败: ${compErr?.message || compErr}`)
      }
      try {
        await restorePackAgentsFromManifest(currentInst.manifest, packId, workspaceId, activePrisma)
      } catch (compErr: any) {
        compensateErrs.push(`恢复当前版本 Agent 失败: ${compErr?.message || compErr}`)
      }
    }

    // 逆序 3：重新废弃已激活的目标版本能力（对应 5b）
    if (progressedReactivateTarget) {
      for (const capStr of targetCapList) {
        const atIdx = capStr.lastIndexOf('@')
        if (atIdx === -1) continue
        const capId = capStr.substring(0, atIdx)
        const capVer = capStr.substring(atIdx + 1)
        try {
          await activeDeprecateCapability(
            capId, capVer,
            `Rollback compensation: re-deprecate target capability for pack ${packId}@${targetPackVersion}`,
            rolledBackBy || 'system',
            { prisma: activePrisma, writeAuditLog: activeWriteAuditLog }
          )
        } catch (capErr: any) {
          const msg = capErr?.message || String(capErr)
          console.error(`[rollbackPack] 补偿：废弃目标能力 ${capId}@${capVer} 失败:`, capErr)
          compensateErrs.push(`废弃目标能力 ${capId}@${capVer} 失败: ${msg}`)
        }
      }
    }

    // 逆序 4：重新激活已被废弃的当前版本能力（对应 5a）
    if (progressedDeprecateCurrent) {
      for (const capStr of currentCapList) {
        const atIdx = capStr.lastIndexOf('@')
        if (atIdx === -1) continue
        const capId = capStr.substring(0, atIdx)
        const capVer = capStr.substring(atIdx + 1)
        try {
          await activeReactivateCapability(
            capId, capVer,
            rolledBackBy || 'system',
            { prisma: activePrisma, writeAuditLog: activeWriteAuditLog }
          )
        } catch (capErr: any) {
          const msg = capErr?.message || String(capErr)
          console.error(`[rollbackPack] 补偿：恢复当前能力 ${capId}@${capVer} 失败:`, capErr)
          compensateErrs.push(`恢复当前能力 ${capId}@${capVer} 失败: ${msg}`)
        }
      }
    }

    // 逆序 5：重挂载当前版本 Runtime 并回写最新挂载元数据（对应 5-pre）
    if (progressedUnmount && currentDisposerMetas) {
      try {
        const currentRuntimeEffects = extractRuntimeEffects(currentInst.manifest)
        if (currentRuntimeEffects) {
          const activeMount = deps?.mountPackEffects || mountPackEffects
          const activeGetCtx = deps?.getPackRuntimeContext || getPackRuntimeContext
          const remountResult = await activeMount(
            packId,
            scopeRuntimeEffects(currentRuntimeEffects, workspaceId),
            activeGetCtx(),
            {
              loadModule: loadPackModule,
              readFile: readPackAsset,
              writeAuditLog: bridgeRuntimeAudit(activeWriteAuditLog, rolledBackBy || 'system', workspaceId, traceId),
            },
          )
          // 回写最新挂载元数据，保持 DB 轨 runtimeDisposers 与内存挂载一致
          await activePrisma.industryPackInstallation.update({
            where: { id: currentInst.id },
            data: {
              runtimeDisposers: remountResult.disposers as unknown as Prisma.InputJsonValue,
              runtimeMountedAt: new Date(),
              runtimeUnmountedAt: null,
            }
          })
        }
      } catch (compErr: any) {
        compensateErrs.push(`重挂载当前版本 Runtime 失败: ${compErr?.message || compErr}`)
      }
    }

    // 状态恢复：当前版本恢复 installed；目标版本若已被置为 installed（步骤 6 半途失败）则恢复 deprecated
    try {
      await activePrisma.industryPackInstallation.update({
        where: { id: currentInst.id },
        data: { status: 'installed' }
      })
    } catch (dbErr) {
      console.error(`[rollbackPack] 回滚失败，恢复当前状态也失败:`, dbErr)
    }
    try {
      await activePrisma.industryPackInstallation.update({
        where: { id: targetInst.id },
        data: { status: 'deprecated' }
      })
    } catch (dbErr) {
      console.error(`[rollbackPack] 回滚失败，恢复目标版本状态也失败:`, dbErr)
    }

    await activeUpdateAuditEntry({
      auditId,
      status: 'failed',
      detail: `回滚失败：${error.message || '未知错误'}` +
        (compensateErrs.length > 0
          ? `。补偿执行存在告警：${compensateErrs.join('；')}`
          : '。已按进度逆序完成失败补偿。')
    })

    throw error
  }
}

/**
 * RT-205：进程重启后重建 Runtime 轨挂载。
 *
 * 背景：InMemory PackRuntimeContext 随进程重启而清空，但 DB 轨的 IndustryPackInstallation
 * 仍持 status='installed' + runtimeDisposers 元数据。本函数按 workspace 扫描已安装且
 * 留有挂载元数据的记录，从记录中的 manifest 快照重新提取 runtimeEffects，
 * workspace scoped 化后重新 mount，实现"从元数据重建挂载"。
 *
 * 幂等性：重建仅针对 status='installed' 且携 runtimeDisposers 的空挂载记录；
 * 已挂载（ctx 中已存在）的场景由调用方（如进程启动编排）自行权衡，本函数不做去重。
 *
 * @returns 成功重建的安装记录数（单条失败仅记录并继续，不阻断整体重建）
 */
export interface RehydrateRuntimeDeps extends PackLoaderDeps {
  loadModule?: (packId: string, modulePath: string) => Promise<unknown>
  readFile?: (packId: string, assetPath: string) => Promise<string>
}
export async function rehydrateWorkspaceRuntime(
  workspaceId: string,
  deps?: RehydrateRuntimeDeps,
): Promise<{ rehydrated: number }> {
  const activePrisma = deps?.prisma || prisma
  const activeGetCtx = deps?.getPackRuntimeContext || getPackRuntimeContext
  const activeMount = deps?.mountPackEffects || mountPackEffects

  const installed = await activePrisma.industryPackInstallation.findMany({
    where: { workspaceId, status: 'installed' },
  })

  let rehydrated = 0
  for (const rec of installed) {
    const disposers = extractDisposerMetas(rec)
    if (!disposers || disposers.length === 0) continue
    const runtimeEffects = extractRuntimeEffects(rec.manifest as unknown as IndustryPackManifest)
    if (!runtimeEffects || runtimeEffects.length === 0) continue

    try {
      await activeMount(
        rec.packId,
        scopeRuntimeEffects(runtimeEffects, workspaceId),
        activeGetCtx(),
        {
          loadModule: deps?.loadModule || loadPackModule,
          readFile: deps?.readFile || readPackAsset,
          // 重建属进程启动编排，不落单条审计（避免依赖具体 actor）
          writeAuditLog: undefined,
        },
      )
      rehydrated++
    } catch (err) {
      console.error(
        `[rehydrateWorkspaceRuntime] ${rec.packId}@${rec.packVersion} 重建挂载失败：`,
        err instanceof Error ? err.message : String(err),
      )
    }
  }
  return { rehydrated }
}
