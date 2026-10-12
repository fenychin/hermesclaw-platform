/**
 * Industry Pack ScenarioPack 加载器 — Stage 1 P1
 *
 * 三域归属：Industry Pack SDK
 *
 * Schema: contracts in ../event-contracts
 * 调用者：Campaign 服务 / Invite Onboarding Consumer
 * 实现侧：本文件
 *
 * resolveScenarioPack() 是 ScenarioPack 的唯一解析入口。它：
 *   1. 加载目标 Industry Pack 的 manifest（确保 pack 已安装）
 *   2. 从磁盘读取场景 YAML 文件并校验
 *   3. 验证场景声明的依赖项（workflow/skill/agent）在 manifest directory 中真实存在
 *   4. 验证入口点 workflow DAG 可加载
 *   5. 返回解析结果（包含已解析的 workflow/skill/agent ID 列表）
 *
 * 进程级缓存：同一 packId+scenarioId 首次加载后永久缓存（pack 不会在运行时变更）。
 * 如需支持热更新，用 fs.watch + 缓存失效，而不是去掉缓存。
 *
 * 性能要求（CLAUDE.md §11.8 反模式 7）：
 *   - 所有文件 I/O 使用 readFileSync，但通过进程级缓存确保只在首次调用时执行
 *   - 热路径（consumer tick 内）应为纯缓存命中，零 I/O
 */

import { readFileSync, existsSync } from "fs"
import { join } from "path"
import yaml from "yaml"
import {
  ScenarioPackSchema,
  type ScenarioPackResolution,
} from "../event-contracts"
import { loadIndustryManifest } from "./loader"

// ─── 内部：安全校验（防 path traversal）────────────────────────────

function assertSafePackId(packId: string): void {
  if (!/^[a-zA-Z0-9_-]+$/.test(packId)) {
    throw new Error(
      `Invalid packId format: ${packId}. Only alphanumeric characters, dashes and underscores are allowed.`,
    )
  }
}

function assertSafeAssetId(assetId: string): void {
  if (!/^[a-zA-Z0-9_-]+$/.test(assetId)) {
    throw new Error(
      `Invalid assetId format: ${assetId}. Only alphanumeric characters, dashes and underscores are allowed.`,
    )
  }
}

// ─── 内部：解析 packs 根目录 ───────────────────────────────────────

function resolvePacksDir(): string {
  const candidates = [
    join(process.cwd(), "industry-packs"),
    join(process.cwd(), "..", "industry-packs"),
    join(process.cwd(), "..", "..", "industry-packs"),
  ]

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }

  return candidates[candidates.length - 1]
}

const PACKS_DIR = resolvePacksDir()

/**
 * 工作流 DAG 资产支持的扩展名（与 loader.ts readAssetFile 的尝试顺序一致）。
 * P6-5：场景入口点存在性检查按此列表探测，兼容 yaml / json 两种格式的工作流。
 */
const DAG_EXTENSIONS = [".yaml", ".yml", ".json"] as const

// ─── 进程级缓存 ─────────────────────────────────────────────────────

const scenarioCache = new Map<string, ScenarioPackResolution>()

function cacheKey(packId: string, scenarioId: string): string {
  return `${packId}::${scenarioId}`
}

/**
 * 清除指定 packId+scenarioId 或整个 packId 的缓存。
 *
 * 用于 Industry Pack 卸载 / 更新后的缓存失效。
 *
 * @param packId - 要清除的 packId
 * @param scenarioId - 可选；不传则清除该 pack 下所有场景的缓存
 */
export function clearScenarioCache(
  packId: string,
  scenarioId?: string,
): void {
  if (scenarioId) {
    scenarioCache.delete(cacheKey(packId, scenarioId))
  } else {
    const prefix = `${packId}::`
    for (const key of scenarioCache.keys()) {
      if (key.startsWith(prefix)) scenarioCache.delete(key)
    }
  }
}

// ─── 主加载函数 ────────────────────────────────────────────────────

/**
 * 解析单个 ScenarioPack。
 *
 * 调用时机：
 *   - Campaign 创建时：校验 targetScenarioIds 是否指向有效场景
 *   - Campaign 激活时：再次验证场景仍可用（防止 pack 卸载/版本漂移）
 *   - Onboarding 启动时：获取场景入口点 workflow/skill/agent ID
 *
 * 校验清单：
 *   ✓ 场景文件存在于 pack/scenarios/ 目录
 *   ✓ YAML 可解析且通过 ScenarioPackSchema 校验
 *   ✓ entrypointId 在 pack manifest directory 中声明
 *   ✓ requiredWorkflows / requiredSkills / requiredAgents 全部在 manifest 中声明
 *   ✓ 入口点 workflow DAG 文件可加载（仅 entrypoint=workflow 时）
 *
 * @param packId - Industry Pack ID（行业前缀由 pack 声明）
 * @param scenarioId - ScenarioPack ID
 * @returns ScenarioPackResolution — resolved=true 表示场景可用
 */
export function resolveScenarioPack(
  packId: string,
  scenarioId: string,
): ScenarioPackResolution {
  // 0. 安全检查
  assertSafePackId(packId)
  assertSafeAssetId(scenarioId)

  // 0a. 检查缓存
  const key = cacheKey(packId, scenarioId)
  const cached = scenarioCache.get(key)
  if (cached) return cached

  const errors: string[] = []

  // 1. 加载 pack manifest（确保 pack 已安装且文件存在）
  let manifest
  try {
    manifest = loadIndustryManifest(packId)
  } catch (e) {
    const result: ScenarioPackResolution = {
      resolved: false,
      errors: [
        `Industry pack '${packId}' 未安装或无法加载: ${(e as Error).message}`,
      ],
      resolvedSkillIds: [],
      resolvedAgentIds: [],
    }
    scenarioCache.set(key, result)
    return result
  }

  // 2. 从磁盘读取场景 YAML 文件
  const scenarioPath = join(
    PACKS_DIR,
    packId,
    "scenarios",
    scenarioId,
    "scenario.yaml",
  )

  if (!existsSync(scenarioPath)) {
    const result: ScenarioPackResolution = {
      resolved: false,
      errors: [
        `ScenarioPack '${scenarioId}' 在 pack '${packId}' 的 scenarios/ 目录中未找到 (预期路径: ${scenarioPath})`,
      ],
      resolvedSkillIds: [],
      resolvedAgentIds: [],
    }
    scenarioCache.set(key, result)
    return result
  }

  let raw: unknown
  try {
    raw = yaml.parse(readFileSync(scenarioPath, "utf-8"))
  } catch (e) {
    const result: ScenarioPackResolution = {
      resolved: false,
      errors: [`场景 YAML 解析失败: ${(e as Error).message}`],
      resolvedSkillIds: [],
      resolvedAgentIds: [],
    }
    scenarioCache.set(key, result)
    return result
  }

  // 3. Zod 校验
  const parsed = ScenarioPackSchema.safeParse(raw)
  if (!parsed.success) {
    const result: ScenarioPackResolution = {
      resolved: false,
      errors: parsed.error.issues.map(
        (i) => `${(i.path as (string | number)[]).join(".")}: ${i.message}`,
      ),
      resolvedSkillIds: [],
      resolvedAgentIds: [],
    }
    scenarioCache.set(key, result)
    return result
  }
  const scenario = parsed.data

  // 4. 交叉校验：验证声明的依赖项在 manifest directory 中真实存在
  const manifestWorkflows: string[] =
    manifest.directory?.workflows ?? []
  const manifestSkills: string[] =
    manifest.directory?.skills ?? []
  const manifestAgents: string[] =
    manifest.directory?.agents ?? []

  // 4a. 入口点校验
  let resolvedWorkflowId: string | undefined
  if (scenario.entrypoint === "workflow") {
    if (!manifestWorkflows.includes(scenario.entrypointId)) {
      errors.push(
        `入口点工作流 '${scenario.entrypointId}' 未在 pack manifest directory.workflows 中声明`,
      )
    } else {
      // 验证 DAG 文件可加载（不在此处实际加载，由调用方在需要时加载）。
      // P6-5：与 readAssetFile/loadIndustryWorkflowDag 的多扩展名约定对齐
      // （dag.yaml / dag.yml / dag.json），修复原先仅检查 dag.json 导致
      // yaml 格式工作流（outbound / content-factory 等）场景无法解析的问题。
      const dagBase = join(
        PACKS_DIR,
        packId,
        "workflows",
        scenario.entrypointId,
        "dag",
      )
      const dagExists = DAG_EXTENSIONS.some((ext) =>
        existsSync(`${dagBase}${ext}`),
      )
      if (!dagExists) {
        errors.push(
          `入口点工作流 DAG 文件不存在: ${dagBase}.{yaml|yml|json}`,
        )
      } else {
        resolvedWorkflowId = scenario.entrypointId
      }
    }
  } else {
    // skill / dashboard 入口点（P1 当前仅支持 workflow，但 schema 已预留）
    errors.push(
      `入口点类型 '${scenario.entrypoint}' 当前 P1 阶段仅支持 'workflow'`,
    )
  }

  // 4b. 依赖校验
  for (const wfId of scenario.requiredWorkflows) {
    if (!manifestWorkflows.includes(wfId)) {
      errors.push(
        `所需工作流 '${wfId}' 未在 pack manifest directory.workflows 中声明`,
      )
    }
  }
  for (const skId of scenario.requiredSkills) {
    if (!manifestSkills.includes(skId)) {
      errors.push(
        `所需技能 '${skId}' 未在 pack manifest directory.skills 中声明`,
      )
    }
  }
  for (const agId of scenario.requiredAgents) {
    if (!manifestAgents.includes(agId)) {
      errors.push(
        `所需 Agent '${agId}' 未在 pack manifest directory.agents 中声明`,
      )
    }
  }

  // 5. 构建结果
  const result: ScenarioPackResolution = {
    resolved: errors.length === 0,
    scenario,
    errors,
    resolvedWorkflowId,
    resolvedSkillIds: scenario.requiredSkills,
    resolvedAgentIds: scenario.requiredAgents,
  }

  // 6. 缓存（即使 resolved=false 也缓存，避免重复 I/O 和重复报错）
  scenarioCache.set(key, result)
  return result
}

/**
 * 批量解析 ScenarioPack。
 *
 * 用于 Campaign 创建时一次性校验所有 targetScenarioIds。
 *
 * @param packId - Industry Pack ID
 * @param scenarioIds - ScenarioPack ID 列表
 * @returns 与输入顺序一一对应的解析结果数组
 */
export function resolveScenarioPacks(
  packId: string,
  scenarioIds: string[],
): ScenarioPackResolution[] {
  return scenarioIds.map((sid) => resolveScenarioPack(packId, sid))
}

/**
 * 解析形如 "packId:scenarioId" 或 "scenarioId" 的场景引用字符串。
 *
 * 如果 ref 包含 ":"，冒号前为 packId，冒号后为 scenarioId。
 * 如果不包含 ":"，使用 defaultPackId 指定的 pack。
 *
 * @param ref - 场景引用字符串
 * @param defaultPackId - ref 不含 packId 时的默认值
 * @returns [packId, scenarioId]
 */
export function parseScenarioRef(
  ref: string,
  defaultPackId: string,
): [string, string] {
  const parts = ref.split(":")
  if (parts.length >= 2) {
    return [parts[0], parts.slice(1).join(":")]
  }
  return [defaultPackId, ref]
}

/**
 * 解析场景引用并返回 ScenarioPackResolution。
 *
 * 这是 resolveScenarioPack + parseScenarioRef 的便捷组合。
 *
 * @param ref - 场景引用字符串（"packId:scenarioId" 或 "scenarioId"）
 * @param defaultPackId - ref 不含 packId 时的默认值
 */
export function resolveScenarioRef(
  ref: string,
  defaultPackId: string,
): ScenarioPackResolution {
  const [packId, scenarioId] = parseScenarioRef(ref, defaultPackId)
  return resolveScenarioPack(packId, scenarioId)
}
