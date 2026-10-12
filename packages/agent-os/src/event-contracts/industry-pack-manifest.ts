import type { RuntimeModuleDeclaration } from "./industry-manifest"
import type { PackRuntimeEffect } from "./pack-runtime-effect"
import { validateRuntimeEffects } from "./pack-runtime-effect"

export const MANIFEST_SCHEMA_VERSION = '1.0'

export type PackCapabilityType = 'skill' | 'workflow' | 'connector'

export interface PackCapabilityEntry {
  id: string                    // 在 Pack 内的唯一标识
  type: PackCapabilityType
  displayName: string
  description: string
  version: string               // semver
  inputSchema: Record<string, unknown>
  outputSchema: Record<string, unknown>
  tags: string[]
  changelog: string
  // 对于 skill：指向实现文件或外部端点
  handler?: string
  skillMdContent?: string
  // 对于 connector：SMTP/REST 等配置模板
  configTemplate?: Record<string, unknown>
  // 对于 workflow：nodes/edges 定义
  workflowDefinition?: Record<string, unknown>
}

export interface PackDependency {
  packId: string
  version: string               // semver range，如 '>=1.0.0 <2.0.0'
  required: boolean             // false = optional
}

export interface IndustryPackManifest {
  manifestVersion: string       // MANIFEST_SCHEMA_VERSION
  packId: string
  packName: string
  packVersion: string           // semver
  description: string
  author: string
  license: string
  tags: string[]
  targetIndustry: string        // 'general' | 'finance' | 'healthcare' | 'retail' | etc.
  capabilities: PackCapabilityEntry[]
  dependencies: PackDependency[]
  minHarnessCoreVersion: string // 要求的最低核心版本
  changelog: string
  // Phase 6 P6-4：src/ 运行时模块契约声明（自 IndustryManifest 透传），
  // 安装期经 SDK validateRuntimeModules 校验文件存在性
  runtimeModules?: RuntimeModuleDeclaration[]
  // Phase 2 Pack Runtime Context：运行时副作用声明（自 IndustryManifest 透传），
  // installPack 双轨执行的 Runtime 轨输入（可整进整退的挂载声明），
  // 见 docs/pack-runtime-context-design.md §3
  runtimeEffects?: PackRuntimeEffect[]
}

// Manifest 校验结果
export interface ManifestValidationResult {
  valid: boolean
  errors: string[]
  warnings: string[]
}

function isValidSemver(v: string): boolean {
  // 匹配常见的简单 X.Y.Z 格式或带有后缀的 semver
  return /^\d+\.\d+\.\d+(-[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?(\+[0-9A-Za-z-]+(\.[0-9A-Za-z-]+)*)?$/.test(v)
}

/**
 * 校验 Manifest 格式合法性
 */
export function validateManifest(manifest: unknown): ManifestValidationResult {
  const errors: string[] = []
  const warnings: string[] = []

  if (!manifest || typeof manifest !== 'object') {
    errors.push('Manifest must be a non-null object')
    return { valid: false, errors, warnings }
  }

  const m = manifest as Record<string, any>

  // 1. 检查 manifestVersion === MANIFEST_SCHEMA_VERSION
  if (m.manifestVersion !== MANIFEST_SCHEMA_VERSION) {
    errors.push(`manifestVersion must be '${MANIFEST_SCHEMA_VERSION}'`)
  }

  // 2. 检查 packId / packVersion / capabilities 存在且非空
  if (!m.packId || typeof m.packId !== 'string' || m.packId.trim() === '') {
    errors.push('packId is required and must be a non-empty string')
  }

  if (!m.packVersion || typeof m.packVersion !== 'string' || !isValidSemver(m.packVersion)) {
    errors.push('packVersion is required and must be a valid semver string')
  }

  // 2026-10-06：纯资产模板包（asset-only pack，如 ecommerce-performance /
  // marketing-reference）合法 —— 仅声明 templates/ 资产、由 content-factory
  // template-pack-loader 独立加载，capabilities 为空数组降为警告（不再阻断安装）。
  // capabilities 缺失或非数组仍是错误（结构性违规）。
  if (!Array.isArray(m.capabilities)) {
    errors.push('capabilities must be an array')
  } else if (m.capabilities.length === 0) {
    warnings.push(
      'capabilities is an empty array (asset-only pack: no skills/workflows/connectors registered to CapabilityRegistry)',
    )
  } else {
    // 3. 检查所有 capability.version 为合法 semver，且存在 id
    const capIds = new Set<string>()
    m.capabilities.forEach((cap: any, idx: number) => {
      if (!cap || typeof cap !== 'object') {
        errors.push(`capabilities[${idx}] must be an object`)
        return
      }

      if (!cap.id || typeof cap.id !== 'string' || cap.id.trim() === '') {
        errors.push(`capabilities[${idx}].id is required`)
      } else {
        // 4. 检查是否存在重复的 capability.id
        if (capIds.has(cap.id)) {
          errors.push(`Duplicate capability id: ${cap.id}`)
        } else {
          capIds.add(cap.id)
        }
      }

      if (!cap.version || typeof cap.version !== 'string' || !isValidSemver(cap.version)) {
        errors.push(`capabilities[${idx}] (${cap.id || 'unknown'}): version is required and must be a valid semver string`)
      }

      if (!cap.type || !['skill', 'workflow', 'connector'].includes(cap.type)) {
        errors.push(`capabilities[${idx}] (${cap.id || 'unknown'}): type must be 'skill', 'workflow' or 'connector'`)
      }
    })
  }

  // 5. 检查 dependencies 中的 packId 不循环引用 packId 自身
  if (m.dependencies) {
    if (!Array.isArray(m.dependencies)) {
      errors.push('dependencies must be an array')
    } else {
      m.dependencies.forEach((dep: any, idx: number) => {
        if (!dep || typeof dep !== 'object') {
          errors.push(`dependencies[${idx}] must be an object`)
          return
        }

        if (!dep.packId || typeof dep.packId !== 'string' || dep.packId.trim() === '') {
          errors.push(`dependencies[${idx}].packId is required`)
        } else if (dep.packId === m.packId) {
          errors.push(`Dependency cannot self-reference packId: ${dep.packId}`)
        }

        if (dep.required === undefined) {
          warnings.push(`dependencies[${idx}] (${dep.packId || 'unknown'}): 'required' field is missing, defaulting to true`)
        }
      })
    }
  }

  // 6. 校验 runtimeEffects（Phase 2 Pack Runtime Context：Runtime 轨挂载声明）
  //    契约格式错误在安装期 fail-fast，路径穿越的运行时拦截由 SDK mounter 负责（RT-101）
  const runtimeEffectErrors = validateRuntimeEffects(m.runtimeEffects)
  errors.push(...runtimeEffectErrors)

  return {
    valid: errors.length === 0,
    errors,
    warnings
  }
}
