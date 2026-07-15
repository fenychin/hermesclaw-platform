/**
 * PR-4 — ResearchReportProfile Registry（Hermes Control Kernel / 三域第一域）
 *
 * 任务清单§2:
 *   "profile resolver:
 *    1. 明确指定 reportProfileId 且当前 workspace 已安装/启用 -> 使用指定 profile
 *    2. industryId 有匹配 installed active pack -> 使用该行业默认 profile
 *    3. 否则 -> generic profile
 *    4. profile 不可用 / version 不兼容 -> generic profile + structured warning event"
 *
 * 所有解析结果强制记录:
 *   profileId / profileVersion / packId / packVersion / resolutionReason
 *   并写入 WorkflowRun、SearchReport metadata、EvaluationReport 和 AuditLog
 *
 * 实现要点:
 *   - 内存缓存(进程级),与 §11.8 反模式修复一致(避免热路径 readFileSync)
 *   - 全部通过函数注入,无 Prisma / 无 next 依赖(纯逻辑层)
 *   - 与 PR-3 generic-profile.ts 共存:generic-profile 提供通用阈值常量,本文件提供解析与快照治理
 */
import {
  GENERIC_RESEARCH_PROFILE,
  ResearchReportProfileSchema,
  type ResearchReportProfile,
  type ResearchProfileResolution,
  type CanaryThresholdsConfig,
  DEFAULT_CANARY_THRESHOLDS_CONFIG,
} from "@hermesclaw/event-contracts"
import type { ResearchSectionTemplate, ResearchChartRule } from "@hermesclaw/event-contracts"
// re-export 以便外部统一入口
export { DEFAULT_CANARY_THRESHOLDS_CONFIG }

// ====== Pack Profile Source ======

/**
 * 行业 pack profile 数据源(由 caller 注入)
 *
 * 真实生产路径(PR-4 不实现):
 *   apps/web/src/lib/server/industry-pack-loader.ts loadIndustryPackProfiles(workspaceId, packId)
 *   → 读 industry-packs/<pack-id>/profiles/<profile-id>.yaml
 *   → zod 校验为 ResearchReportProfileSchema
 *
 * 本 PR 用 injected source 以保持 hermes-kernel 纯逻辑:
 *   - test 用:传 fixture
 *   - 生产:caller(orchestrator / route handler)从 pack-loader 读 + 注入
 */
export interface PackProfileSource {
  /**
   * 通过 packId + packVersion 拿该 pack 的所有 profile(每个 profile 都带 profile.json + .yaml 路径)
   * 返回 ResearchReportProfile[] 数组(已 zod 校验)
   */
  loadPackProfiles(args: {
    workspaceId: string
    packId: string
    packVersion?: string
  }): Promise<ResearchReportProfile[]>

  /** workspace 已安装且 active 的 pack 列表 */
  listActivePacks(args: { workspaceId: string }): Promise<
    Array<{ packId: string; packVersion: string }>
  >
}

// ====== Default Source (NoOp fallback) ======

export const NOOP_PACK_PROFILE_SOURCE: PackProfileSource = {
  loadPackProfiles: async () => [],
  listActivePacks: async () => [],
}

// ====== Snapshot Source（active snapshot 来源）======

/**
 * 解析 active snapshot — 任务清单§6 规定 "新请求使用上一个 active snapshot"。
 * 已生成的报告不覆盖、不删除;UI 可显示该报告使用的 profile/prompt version。
 *
 * 真实路径由 caller 注入(prisma 不可直接进入纯逻辑层)。
 */
export interface SnapshotSource {
  /**
   * 拿当前 workspace 在某 resolution key 下的 active snapshot
   * resolution key = workspaceId + ":" + (packId ?? "generic") + ":" + (reportProfileId ?? "default")
   */
  getActiveSnapshot(args: {
    workspaceId: string
    resolutionKey: string
  }): Promise<{ snapshotId: string; profileJson: ResearchReportProfile } | null>
}

export const NOOP_SNAPSHOT_SOURCE: SnapshotSource = {
  getActiveSnapshot: async () => null,
}

// ====== Resolution Key ======

/**
 * 构造 resolution key —— 任务清单§6 要求每个 snapshot 绑定 workspace + profile,
 * 同 workspace 内不同 industryId / reportProfileId 各自有 active snapshot。
 */
export function buildResolutionKey(args: {
  workspaceId: string
  industryId?: string | null
  reportProfileId?: string | null
}): string {
  return [
    args.workspaceId,
    args.industryId ?? "generic",
    args.reportProfileId ?? "default",
  ].join(":")
}

// ====== Profile Cache（避免热路径重复 zod 解析） ======

interface CacheEntry {
  profile: ResearchReportProfile
  loadedAt: number
}
const profileCache = new Map<string, CacheEntry>()
const CACHE_TTL_MS = 60_000

function cacheKey(args: { packId: string; profileId: string; version?: string }): string {
  return [args.packId, args.profileId, args.version ?? "*"].join("::")
}

function getCached(key: string): ResearchReportProfile | null {
  const entry = profileCache.get(key)
  if (!entry) return null
  if (Date.now() - entry.loadedAt > CACHE_TTL_MS) {
    profileCache.delete(key)
    return null
  }
  return entry.profile
}

function setCached(key: string, profile: ResearchReportProfile): void {
  profileCache.set(key, { profile, loadedAt: Date.now() })
}

/** 测试 / hot-reload 时清缓存 */
export function clearResearchProfileCache(): void {
  profileCache.clear()
}

// ====== Version Compatibility ======

/**
 * 检查 profile.compatibleHermesApi 是否兼容当前 system version
 *
 * 这里只做 semver-like prefix check(^X.Y.Z),不引入 semver 库:
 *   ^0.12.0 → 允许 >=0.12.0, <0.13.0
 *   不兼容 → 触发 fallback + warning
 */
export function isProfileHermesCompatible(args: {
  profile: ResearchReportProfile
  systemHermesVersion: string
}): { ok: true } | { ok: false; reason: string } {
  const range = args.profile.compatibleHermesApi
  if (!range) return { ok: true }
  if (!range.startsWith("^")) {
    return {
      ok: false,
      reason: `compatibleHermesApi 必须是 ^x.y.z 形式,收到 "${range}"`,
    }
  }
  const required = range.slice(1)
  const [rMaj, rMin] = required.split(".").map((s) => Number.parseInt(s, 10))
  const [sMaj, sMin] = args.systemHermesVersion.split(".").map((s) =>
    Number.parseInt(s, 10),
  )
  if (Number.isNaN(rMaj) || Number.isNaN(rMin) || Number.isNaN(sMaj) || Number.isNaN(sMin)) {
    return { ok: false, reason: `semver 解析失败: required=${required} system=${args.systemHermesVersion}` }
  }
  if (sMaj !== rMaj) {
    return { ok: false, reason: `major 不匹配: required=${rMaj}, system=${sMaj}` }
  }
  if (sMin < rMin) {
    return { ok: false, reason: `minor 低于 required: required=${rMin}, system=${sMin}` }
  }
  return { ok: true }
}

// ====== Resolver ======

export interface ResolveProfileInput {
  workspaceId: string
  /** 用户显式指定(从 ResearchRequestInput.reportProfileId 透传) */
  reportProfileId?: string | null
  /** 从 ResearchRequestInput.industryId 透传 */
  industryId?: string | null
  /** 系统当前 Hermes 版本(由 caller 注入,从 package.json 读) */
  systemHermesVersion?: string
  /** 注入 profile 来源 */
  packSource?: PackProfileSource
  /** 注入 snapshot 来源 */
  snapshotSource?: SnapshotSource
}

export interface ResolveProfileDeps {
  packSource?: PackProfileSource
  snapshotSource?: SnapshotSource
  /** 默认 Hermes 版本(若 caller 不传) */
  defaultSystemHermesVersion?: string
}

const DEFAULT_SYSTEM_VERSION = "0.44.0"

/**
 * 解析 profile —— 任务清单§2 规则链:
 *   1. explicit profileId 命中且 active pack 内有 → 用之
 *   2. industryId 命中 active pack → 用该 pack 默认 profile(取 sectionTemplates 第一个 + 与 industryId 同 id 的)
 *   3. 否则 → generic profile
 *   4. 不可用 / version 不兼容 → generic profile + warning event
 *
 * 所有失败路径**不**阻断请求:返回 generic profile + warnings,
 * 由 caller(orchestrator)写 audit `harness.profile.warning` 并把 metadata.resolutionReason
 * 透传到 WorkflowRun / SearchReport / EvaluationReport。
 */
export async function resolveResearchReportProfile(
  input: ResolveProfileInput,
  deps: ResolveProfileDeps = {},
): Promise<ResearchProfileResolution> {
  const packSource = deps.packSource ?? input.packSource ?? NOOP_PACK_PROFILE_SOURCE
  const snapshotSource = deps.snapshotSource ?? input.snapshotSource ?? NOOP_SNAPSHOT_SOURCE
  const systemVersion = input.systemHermesVersion ?? deps.defaultSystemHermesVersion ?? DEFAULT_SYSTEM_VERSION

  const warnings: string[] = []

  // ----- 规则 1：explicit reportProfileId -----
  if (input.reportProfileId) {
    const activePacks = await packSource.listActivePacks({ workspaceId: input.workspaceId })
    for (const pack of activePacks) {
      const profiles = await packSource.loadPackProfiles({
        workspaceId: input.workspaceId,
        packId: pack.packId,
        packVersion: pack.packVersion,
      })
      const found = profiles.find((p) => p.id === input.reportProfileId)
      if (found) {
        const compat = isProfileHermesCompatible({ profile: found, systemHermesVersion: systemVersion })
        if (!compat.ok) {
          warnings.push(`profile "${found.id}" version 不兼容: ${compat.reason}`)
          break
        }
        // active snapshot 优先(任务清单§6:已生成的 profile 不被后续覆盖)
        const snap = await snapshotSource.getActiveSnapshot({
          workspaceId: input.workspaceId,
          resolutionKey: buildResolutionKey({
            workspaceId: input.workspaceId,
            industryId: input.industryId,
            reportProfileId: input.reportProfileId,
          }),
        })
        const profile = snap?.profileJson ?? found
        return {
          profile,
          resolutionReason: "explicit-profileId",
          packId: pack.packId,
          packVersion: pack.packVersion,
          warnings,
          activeSnapshotId: snap?.snapshotId,
        }
      }
    }
    if (!warnings.length) {
      warnings.push(`显式指定 reportProfileId="${input.reportProfileId}" 在所有 active pack 中未找到`)
    }
  }

  // ----- 规则 2：industryId 命中 active pack -----
  if (input.industryId) {
    const activePacks = await packSource.listActivePacks({ workspaceId: input.workspaceId })
    const matched = activePacks.find((p) => p.packId === input.industryId)
    if (matched) {
      const profiles = await packSource.loadPackProfiles({
        workspaceId: input.workspaceId,
        packId: matched.packId,
        packVersion: matched.packVersion,
      })
      // 默认 profile = 与 industryId 同 id,否则取第一个
      const def =
        profiles.find((p) => p.id === input.industryId) ??
        profiles.find((p) => p.id === `${matched.packId}.default`) ??
        profiles[0]
      if (def) {
        const compat = isProfileHermesCompatible({ profile: def, systemHermesVersion: systemVersion })
        if (!compat.ok) {
          warnings.push(`行业 profile "${def.id}" version 不兼容: ${compat.reason}`)
        } else {
          const snap = await snapshotSource.getActiveSnapshot({
            workspaceId: input.workspaceId,
            resolutionKey: buildResolutionKey({
              workspaceId: input.workspaceId,
              industryId: input.industryId,
              reportProfileId: input.reportProfileId ?? null,
            }),
          })
          return {
            profile: snap?.profileJson ?? def,
            resolutionReason: "industry-pack-match",
            packId: matched.packId,
            packVersion: matched.packVersion,
            warnings,
            activeSnapshotId: snap?.snapshotId,
          }
        }
      } else {
        warnings.push(`行业 pack "${matched.packId}" 未声明任何 profile`)
      }
    } else {
      warnings.push(`industryId="${input.industryId}" 在 workspace active packs 中未找到`)
    }
  }

  // ----- 规则 3 / 4：generic fallback -----
  return {
    profile: GENERIC_RESEARCH_PROFILE,
    resolutionReason: warnings.length ? "version-incompatible-fallback" : "generic-fallback",
    warnings,
  }
}

// ====== ProfileRegistry(给 industry-pack-sdk 用) ======

export interface ProfileRegistryEntry {
  profile: ResearchReportProfile
  packId: string
  packVersion: string
}

/**
 * 进程级 profile registry,供 industry-pack-sdk 注册、caller 解析
 *
 * 注意:此处不强制注册(避免在 hermes-kernel 层硬编码特定 pack),
 * 仅提供 registerProfile / listProfiles / getProfile 接口。
 * 注册路径由 industry-pack-sdk loader 在 pack 安装时调用(PR-4 留 hook)。
 */
const registry = new Map<string, ProfileRegistryEntry>()

export function registerProfile(entry: ProfileRegistryEntry): void {
  const key = cacheKey({ packId: entry.packId, profileId: entry.profile.id, version: entry.profile.version })
  registry.set(key, entry)
  setCached(key, entry.profile)
}

export function listProfiles(): ProfileRegistryEntry[] {
  return Array.from(registry.values())
}

export function getProfile(args: {
  packId: string
  profileId: string
  version?: string
}): ResearchReportProfile | null {
  const key = cacheKey(args)
  const cached = getCached(key)
  if (cached) return cached
  const entry = registry.get(key)
  return entry?.profile ?? null
}

// ====== Thresholds（re-export from event-contracts） ======
// 注意：event-contracts 中的常量名为 DEFAULT_CANARY_THRESHOLDS_CONFIG
// （DEFAULT_CANARY_THRESHOLDS 是 packages/hermes-kernel/src/harness/lifecycle 内部的同名常量，
//  与 research-profile 治理使用的是 CanaryThresholdsConfig 不同形）
// 顶部已 re-export，此处不再重复