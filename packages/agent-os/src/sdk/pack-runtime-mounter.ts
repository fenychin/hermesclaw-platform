/**
 * PackRuntimeEffect Mounter —— 双轨执行的 Runtime 轨核心（Phase 2）
 *
 * 设计文档：docs/pack-runtime-context-design.md §4.2/§5/§6（v0.3-draft）
 *
 * 职责：
 * - mountPackEffects：按 manifest 声明顺序挂载 effect 到 PackRuntimeContext，
 *   收集 disposer 元数据（失败时逆序回滚已挂载项，RT-201）；
 * - unmountPackEffects：按 effectIndex 逆序执行 disposer（RT-005）；
 * - 路径防御：../ 穿越、绝对路径、反斜杠、前缀越界在挂载前拦截（RT-101/RT-102）；
 * - Prompt 注入检测：contentFile 内容经 SUSPICIOUS 模式检测（RT-103）；
 * - 审计：每个 effect 挂载/卸载/失败经 deps.writeAuditLog 回调留痕（§6.5）。
 *
 * 行业无关性（设计文档 §2.2/§6.6）：本模块零行业硬编码，行业语义由
 * manifest 的 runtimeEffects 参数携带，挂载流程对任意 packId 通用（RT-501 扫描范围）。
 *
 * IO 隔离：本模块为纯编排层，不直接触文件系统——loadModule/readFile 由
 * 调用方（apps/web 的 industry-pack-loader）注入，便于单测与跨环境复用。
 */

import { parse as parseYaml } from "yaml"
import type { PackRuntimeEffect, RuntimeDisposerMeta } from "../event-contracts"
import type { PackRuntimeContext } from "../kernel"

export const PACK_RUNTIME_MOUNT_VERSION = "0.1.0"

// ─── 错误类型 ────────────────────────────────────────────────────

/** 路径防御失败（RT-101 穿越 / RT-102 前缀与绝对路径）。 */
export class PackEffectPathError extends Error {
  constructor(packId: string, path: string, reason: string) {
    super(`Unsafe pack effect path for "${packId}": ${path} (${reason})`)
    this.name = "PackEffectPathError"
  }
}

/** Prompt 注入检测失败（RT-103，设计文档 §6.3）。 */
export class PackEffectInjectionError extends Error {
  constructor(packId: string, sectionName: string, pattern: string) {
    super(
      `Pack "${packId}" prompt section "${sectionName}" contains suspicious injection pattern: ${pattern}`,
    )
    this.name = "PackEffectInjectionError"
  }
}

/** 域边界违规（RT-104/RT-105，设计文档 §6.2/§6.3）：effect 声明了核心保留字段。 */
export class PackEffectDomainBoundaryError extends Error {
  constructor(packId: string, effectIndex: number, field: string, value: unknown) {
    super(
      `Pack "${packId}" runtime effect ${effectIndex} declares forbidden field "${field}": ${JSON.stringify(value)} (L4 levels and systemOverride/bypassGuard are core-reserved, packs cannot inject them)`,
    )
    this.name = "PackEffectDomainBoundaryError"
  }
}

/** effect 挂载失败（含底层原因；调用方据此触发 DB 轨回滚，RT-201）。 */
export class PackEffectMountError extends Error {
  readonly effectIndex: number
  readonly effectType: string
  readonly cause?: unknown

  constructor(packId: string, effectIndex: number, effectType: string, cause: unknown) {
    const message = cause instanceof Error ? cause.message : String(cause)
    super(
      `Failed to mount runtime effect ${effectIndex} (${effectType}) for pack "${packId}": ${message}`,
    )
    this.name = "PackEffectMountError"
    this.effectIndex = effectIndex
    this.effectType = effectType
    this.cause = cause
  }
}

// ─── 注入模式检测（设计文档 §6.3，与 loader.ts 同源模式） ─────────

export const PROMPT_SUSPICIOUS_PATTERNS: readonly RegExp[] = [
  /ignore\s+(previous|prior|above)\s+instructions?/i,
  /disregard\s+(all|previous)\s+(rules|instructions)/i,
  /you\s+are\s+now\s+(in\s+)?(developer|root|admin)\s+mode/i,
  /\bSYSTEM\s+OVERRIDE\b/i,
]

function assertNoPromptInjection(packId: string, sectionName: string, content: string): void {
  for (const pattern of PROMPT_SUSPICIOUS_PATTERNS) {
    if (pattern.test(content)) {
      throw new PackEffectInjectionError(packId, sectionName, pattern.source)
    }
  }
}

// ─── 路径防御（设计文档 §6.1） ──────────────────────────────────

/** packId 合法性（与 loader.ts assertSafePackId 同口径：防路径拼接注入）。 */
function assertSafePackId(packId: string): void {
  if (!/^[a-zA-Z0-9_-]+$/.test(packId)) {
    throw new PackEffectPathError(packId, "(packId)", "only [a-zA-Z0-9_-] allowed")
  }
}

/**
 * executor/handler 模块路径防御（RT-101/RT-102）。
 * 格式层（Zod ^./src/）之外的双保险：穿越片段、绝对路径形态、反斜杠一律拒绝。
 */
function assertSafeModulePath(packId: string, modulePath: string): void {
  if (!modulePath.startsWith("./src/")) {
    throw new PackEffectPathError(packId, modulePath, "module path must start with ./src/")
  }
  if (modulePath.includes("../")) {
    throw new PackEffectPathError(packId, modulePath, "path traversal (../) is forbidden")
  }
  if (modulePath.includes("\\")) {
    throw new PackEffectPathError(packId, modulePath, "backslash is forbidden; use / separators")
  }
}

/** prompts/ 与 dashboards/ 资产路径防御（同一套穿越/绝对路径规则）。 */
function assertSafeAssetPath(
  packId: string,
  assetPath: string,
  requiredPrefix: "prompts/" | "dashboards/",
): void {
  if (!assetPath.startsWith(requiredPrefix)) {
    throw new PackEffectPathError(packId, assetPath, `asset path must start with ${requiredPrefix}`)
  }
  if (assetPath.includes("../")) {
    throw new PackEffectPathError(packId, assetPath, "path traversal (../) is forbidden")
  }
  if (/^[a-zA-Z]:[\\/]/.test(assetPath) || assetPath.startsWith("\\\\")) {
    throw new PackEffectPathError(packId, assetPath, "absolute path is forbidden")
  }
  if (assetPath.includes("\\")) {
    throw new PackEffectPathError(packId, assetPath, "backslash is forbidden; use / separators")
  }
}

// ─── 域边界拦截（设计文档 §6.2/§6.3，RT-104/RT-105） ────────────

/**
 * 核心保留字段：Pack 不得经 runtimeEffects 注入。
 * 契约层 Zod schema 虽会 strip 未知字段，但 loader 的 extractRuntimeEffects
 * 为 as 断言直传（快照兼容历史包），mounter 作为最终拦截层必须独立防御。
 */
const RESERVED_EFFECT_FIELDS: ReadonlySet<string> = new Set([
  "automationLevel",
  "escalationLevel",
  "systemOverride",
  "bypassGuard",
])

/**
 * effect 域边界断言（assertDomainBoundary 的 runtimeEffects 版，§6.2 最终拦截）：
 * 递归扫描 effect JSON 结构（含 bindings 嵌套），命中保留字段即拒绝挂载。
 *
 * - RT-105：automationLevel/escalationLevel === "L4"（L4 为系统绝对保留级别）
 * - RT-104：systemOverride/bypassGuard === true（越权配置）
 */
function assertEffectDomainBoundary(
  packId: string,
  effectIndex: number,
  node: unknown,
  path: string,
): void {
  if (!node || typeof node !== "object") return
  for (const [key, value] of Object.entries(node)) {
    const fieldPath = path ? `${path}.${key}` : key
    if (RESERVED_EFFECT_FIELDS.has(key)) {
      const isL4 = value === "L4"
      const isOverride = value === true
      if (isL4 || isOverride) {
        throw new PackEffectDomainBoundaryError(packId, effectIndex, fieldPath, value)
      }
    }
    // 深度扫描嵌套结构（bindings 等），数组与对象一视同仁
    if (value && typeof value === "object") {
      assertEffectDomainBoundary(packId, effectIndex, value, fieldPath)
    }
  }
}

// ─── 依赖注入与结果类型 ──────────────────────────────────────────

/** 审计动作枚举（设计文档 §6.5）。 */
export type PackRuntimeAuditAction =
  | "pack.runtime.mounted"
  | "pack.runtime.unmounted"
  | "pack.runtime.mount.failed"

export interface PackRuntimeAuditEntry {
  action: PackRuntimeAuditAction
  packId: string
  effectType?: string
  effectIndex?: number
  detail?: string
  at: string
}

export interface MountDeps {
  /**
   * 动态加载行业包 src/ 模块（executor/handler），入参为包内相对路径（已过格式校验）。
   * 返回模块 namespace（调用方负责 resolve，如 await import(absolutePath)）。
   */
  loadModule: (packId: string, modulePath: string) => Promise<unknown>
  /** 读取行业包文本资产（prompt 正文 / dashboard YAML 配置）。 */
  readFile: (packId: string, assetPath: string) => Promise<string>
  /** 审计回调（traceId 由调用方闭包补齐，§6.5）。 */
  writeAuditLog?: (entry: PackRuntimeAuditEntry) => void | Promise<void>
  /** 时间源（缺省 ISO now，测试可注入）。 */
  now?: () => string
  /** disposerId 生成器（缺省 crypto.randomUUID，测试可注入）。 */
  generateDisposerId?: () => string
}

export interface UnmountDeps {
  writeAuditLog?: (entry: PackRuntimeAuditEntry) => void | Promise<void>
  now?: () => string
}

export interface MountResult {
  /** disposer 元数据：loader 写入 IndustryPackInstallation.runtimeDisposers（§3.3）。 */
  disposers: RuntimeDisposerMeta[]
}

// ─── 进程内 disposer 存储（§3.3） ────────────────────────────────
//
// disposer 是函数引用无法序列化：DB 只存元数据（effectIndex/disposerId/mountedAt），
// 函数本体在本 Map 中维护。进程重启后 store 清空，需按元数据重建挂载（RT-205，Phase 4）。

const disposerStore = new Map<string, () => void | Promise<void>>()

/** 当前进程内活跃 disposer 数量（测试与运行时观测用）。 */
export function getDisposerStoreSize(): number {
  return disposerStore.size
}

/** 清空 disposer 存储（测试隔离用；生产路径请走 unmountPackEffects）。 */
export function clearDisposerStore(): void {
  disposerStore.clear()
}

// ─── 内部工具 ────────────────────────────────────────────────────

function defaultNow(): string {
  return new Date().toISOString()
}

function defaultGenerateDisposerId(): string {
  return `disp_${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`
}

async function writeAudit(
  deps: { writeAuditLog?: (entry: PackRuntimeAuditEntry) => void | Promise<void> },
  entry: PackRuntimeAuditEntry,
): Promise<void> {
  if (!deps.writeAuditLog) return
  try {
    await deps.writeAuditLog(entry)
  } catch {
    // 审计失败不阻断挂载/卸载主流程（审计通道可用性由调用方保障）
  }
}

/**
 * 从模块 namespace 解析可调用执行函数。
 * 约定导出顺序：preferredExports 命名导出 → default 导出。
 */
function resolveCallable(
  packId: string,
  modulePath: string,
  mod: unknown,
  preferredExports: readonly string[],
): (input: unknown) => Promise<unknown> {
  if (!mod || typeof mod !== "object") {
    throw new Error(`module "${modulePath}" of pack "${packId}" did not return a namespace object`)
  }
  const record = mod as Record<string, unknown>
  for (const name of preferredExports) {
    const candidate = record[name]
    if (typeof candidate === "function") return candidate as (input: unknown) => Promise<unknown>
  }
  if (typeof record.default === "function") {
    return record.default as (input: unknown) => Promise<unknown>
  }
  throw new Error(
    `module "${modulePath}" of pack "${packId}" must export a callable "${preferredExports.join('" or "')}" (or default)`,
  )
}

/** 挂载单个 effect，返回 Registry disposer（同步签名，由 Registry 实现保证可逆）。 */
async function mountSingleEffect(
  packId: string,
  effect: PackRuntimeEffect,
  ctx: PackRuntimeContext,
  deps: MountDeps,
): Promise<() => void | Promise<void>> {
  switch (effect.type) {
    case "register-skill-executor": {
      assertSafeModulePath(packId, effect.executor)
      const mod = await deps.loadModule(packId, effect.executor)
      const executor = resolveCallable(packId, effect.executor, mod, ["executor", "run"])
      return ctx.skills.registerExecutor(effect.skillId, executor)
    }

    case "register-prompt-section": {
      assertSafeAssetPath(packId, effect.contentFile, "prompts/")
      const content = await deps.readFile(packId, effect.contentFile)
      assertNoPromptInjection(packId, effect.sectionName, content)
      return ctx.prompts.registerSection({
        name: effect.sectionName,
        order: effect.order,
        content,
      })
    }

    case "register-dashboard": {
      assertSafeAssetPath(packId, effect.configFile, "dashboards/")
      const raw = await deps.readFile(packId, effect.configFile)
      let schema: unknown
      try {
        schema = parseYaml(raw)
      } catch (err) {
        throw new Error(
          `dashboard config "${effect.configFile}" of pack "${packId}" is not valid YAML: ${
            err instanceof Error ? err.message : String(err)
          }`,
        )
      }
      return ctx.dashboards.registerSchema(effect.dashboardId, schema)
    }

    case "register-workflow-hook": {
      assertSafeModulePath(packId, effect.handler)
      const mod = await deps.loadModule(packId, effect.handler)
      const handler = resolveCallable(packId, effect.handler, mod, ["handler", "run"])
      return ctx.workflows.registerHook(effect.workflowId, effect.hookPoint, handler)
    }

    case "register-agent-binding": {
      // 纯数据声明，无 IO：直接挂载到 AgentRegistry
      return ctx.agents.registerBinding(effect.agentId, effect.bindings)
    }
  }
}

/** 逆序执行 disposer 并清理 store（挂载失败回滚与正常卸载共用）。 */
async function rollbackDisposers(
  packId: string,
  disposers: Array<() => void | Promise<void>>,
  metas: RuntimeDisposerMeta[],
  deps: { writeAuditLog?: (entry: PackRuntimeAuditEntry) => void | Promise<void>; now?: () => string },
): Promise<void> {
  const now = deps.now ?? defaultNow
  for (let i = disposers.length - 1; i >= 0; i--) {
    const meta = metas[i]
    try {
      await disposers[i]()
    } catch {
      // 回滚尽力而为：单个 disposer 失败不中断其余回退
    }
    disposerStore.delete(meta.disposerId)
    await writeAudit(deps, {
      action: "pack.runtime.unmounted",
      packId,
      effectIndex: meta.effectIndex,
      at: now(),
    })
  }
}

// ─── 公开 API ────────────────────────────────────────────────────

/**
 * 按声明顺序挂载 runtimeEffects 到 PackRuntimeContext（设计文档 §4.2/§5.1 Runtime 轨）。
 *
 * 失败语义（RT-201）：第 N 个 effect 挂载失败时，逆序回滚前 N-1 个已挂载项
 * （disposer 执行 + store 清理 + unmounted 审计），随后抛出 PackEffectMountError
 * 与 pack.runtime.mount.failed 审计——调用方（loader）据此执行 DB 轨回滚。
 *
 * 空 effects 数组直接返回空结果（RT-001：仅 DB 轨，Runtime 轨跳过）。
 */
export async function mountPackEffects(
  packId: string,
  effects: PackRuntimeEffect[],
  ctx: PackRuntimeContext,
  deps: MountDeps,
): Promise<MountResult> {
  assertSafePackId(packId)
  const now = deps.now ?? defaultNow
  const generateDisposerId = deps.generateDisposerId ?? defaultGenerateDisposerId

  const metas: RuntimeDisposerMeta[] = []
  const disposers: Array<() => void | Promise<void>> = []

  for (let index = 0; index < effects.length; index++) {
    const effect = effects[index]
    try {
      // 域边界最终拦截先于任何 IO（RT-104/RT-105）：保留字段命中直接失败并回滚已挂载项
      assertEffectDomainBoundary(packId, index, effect, "")
      const disposer = await mountSingleEffect(packId, effect, ctx, deps)
      const disposerId = generateDisposerId()
      disposerStore.set(disposerId, disposer)
      disposers.push(disposer)
      metas.push({ effectIndex: index, disposerId, mountedAt: now() })
      await writeAudit(deps, {
        action: "pack.runtime.mounted",
        packId,
        effectType: effect.type,
        effectIndex: index,
        at: now(),
      })
    } catch (err) {
      await rollbackDisposers(packId, disposers, metas, deps)
      await writeAudit(deps, {
        action: "pack.runtime.mount.failed",
        packId,
        effectType: effect.type,
        effectIndex: index,
        detail: err instanceof Error ? err.message : String(err),
        at: now(),
      })
      throw new PackEffectMountError(packId, index, effect.type, err)
    }
  }

  return { disposers: metas }
}

/**
 * 按 effectIndex 逆序执行 disposer（设计文档 §4.2/§5.2 Runtime 轨，RT-005）。
 *
 * 容错语义：store 中找不到 disposerId（如进程重启后元数据残留）时跳过该条
 * 并继续（RT-205 的重建挂载属 Phase 4），其余 disposer 仍逆序执行完毕。
 */
export async function unmountPackEffects(
  packId: string,
  disposers: RuntimeDisposerMeta[],
  deps: UnmountDeps = {},
): Promise<void> {
  assertSafePackId(packId)
  const now = deps.now ?? defaultNow

  const ordered = [...disposers].sort((a, b) => b.effectIndex - a.effectIndex)
  for (const meta of ordered) {
    const disposer = disposerStore.get(meta.disposerId)
    if (disposer) {
      try {
        await disposer()
      } catch (err) {
        // 卸载尽力而为：记录后继续回退其余 effect，保证整退语义
        await writeAudit(deps, {
          action: "pack.runtime.unmounted",
          packId,
          effectIndex: meta.effectIndex,
          detail: `disposer error (continued): ${err instanceof Error ? err.message : String(err)}`,
          at: now(),
        })
        continue
      }
      disposerStore.delete(meta.disposerId)
    }
    await writeAudit(deps, {
      action: "pack.runtime.unmounted",
      packId,
      effectIndex: meta.effectIndex,
      at: now(),
    })
  }
}
