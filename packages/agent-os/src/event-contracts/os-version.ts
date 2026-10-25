/**
 * ORRIX OS 版本口径与行业包兼容性（B2 契约冻结）
 *
 * 三域归属：event-contracts（跨域共享底层）
 *
 * 设计背景（SPEC.md §5.3 / Q6 决议）：
 *   - 新增 `OS_API_VERSION` 作为「底座 → 包」兼容门禁的唯一口径；
 *   - 行业包新增 `compatibleOsVersion` 字段（写入路径），存量
 *     `compatibleHermesApi` 字段保留并可读（双读兼容）；
 *   - 两者都未声明时必须拒绝装载（fail-closed）。
 *
 * 边界：
 *   - 本文件不读取环境变量、不依赖 Next.js / Prisma；
 *   - 版本比较只接受严格 semver（X.Y.Z），非法值直接抛错（fail-closed）。
 */

import { z } from "zod"
import { VersionRangeSchema } from "./shared"
import type { VersionRange } from "./shared"

/**
 * 当前 ORRIX OS API 版本（包兼容门禁口径）。
 *
 * Phase 1 冻结为 1.0.0（SPEC §9.2 / 假设 A8）；修改此值必须同步
 * 更新 `SPEC.md` 的兼容策略与 `CONTRACT_VERSIONS.OS_API`。
 */
export const OS_API_VERSION = "1.0.0"

/**
 * 当前 ORRIX OS 产品版本。
 *
 * 孵化期为 0.x（`orrix-os` 分支）；Phase 1 退出时升为 1.0.0。
 * 注意：产品版本不参与包兼容门禁，兼容门禁只看 `OS_API_VERSION`。
 */
export const OS_VERSION = "0.1.0"

/** OS 版本契约自身版本（本文件 schema 的版本）。 */
export const OS_VERSION_CONTRACT_VERSION = "1.0.0"

/** 包兼容性声明来源：新字段 / 存量字段 / 缺失。 */
export const PackCompatibilitySourceSchema = z.enum(["os", "legacy", "missing"])
export type PackCompatibilitySource = z.infer<typeof PackCompatibilitySourceSchema>

/**
 * 包兼容性声明（可与 IndustryManifest 组合校验）。
 *
 * 规则：`compatibleOsVersion` 与 `compatibleHermesApi` 至少声明一个；
 * 优先使用新字段，存量包回退到旧字段。
 */
export const PackOsCompatibilitySchema = z
  .object({
    /** 新口径：兼容的 ORRIX OS API 版本区间。 */
    compatibleOsVersion: VersionRangeSchema.optional(),
    /** 存量口径：兼容的 Hermes API 版本区间（双读保留，Phase 2 清理）。 */
    compatibleHermesApi: VersionRangeSchema.optional(),
  })
  .superRefine((value, ctx) => {
    if (!value.compatibleOsVersion && !value.compatibleHermesApi) {
      ctx.addIssue({
        code: "custom",
        path: ["compatibleOsVersion"],
        message:
          "行业包必须声明 compatibleOsVersion（新）或 compatibleHermesApi（存量兼容）",
      })
    }
  })
export type PackOsCompatibility = z.infer<typeof PackOsCompatibilitySchema>

const SEMVER_PATTERN = /^\d+\.\d+\.\d+$/

/** 严格 semver 判定（X.Y.Z，不接受 prerelease/build 后缀）。 */
export function isSemver(value: string): boolean {
  return SEMVER_PATTERN.test(value)
}

/**
 * 语义版本比较。
 * 返回 1（a > b）、0（相等）、-1（a < b）。
 * 非法 semver 直接抛错（fail-closed，不允许静默降级）。
 */
export function compareSemver(a: string, b: string): number {
  if (!isSemver(a) || !isSemver(b)) {
    throw new Error(`compareSemver 收到非法 semver: "${a}" / "${b}"`)
  }
  const aParts = a.split(".").map(Number)
  const bParts = b.split(".").map(Number)
  for (let i = 0; i < 3; i++) {
    if (aParts[i] > bParts[i]) return 1
    if (aParts[i] < bParts[i]) return -1
  }
  return 0
}

/** 检查 version 是否落在 VersionRange 内（min ≤ version ≤ max）。 */
export function isVersionInRange(version: string, range: VersionRange): boolean {
  return compareSemver(version, range.min) >= 0 && compareSemver(version, range.max) <= 0
}

/**
 * 解析包的 OS 兼容区间（双读）。
 *
 * 优先级：compatibleOsVersion > compatibleHermesApi > 缺失。
 */
export function resolvePackOsRange(input: {
  compatibleOsVersion?: VersionRange
  compatibleHermesApi?: VersionRange
}): { range: VersionRange | null; source: PackCompatibilitySource } {
  if (input.compatibleOsVersion) {
    return { range: input.compatibleOsVersion, source: "os" }
  }
  if (input.compatibleHermesApi) {
    return { range: input.compatibleHermesApi, source: "legacy" }
  }
  return { range: null, source: "missing" }
}

/** 包 OS 兼容性检查结果。 */
export interface PackOsCompatibilityResult {
  /** 是否兼容。 */
  compatible: boolean
  /** 检查时使用的 OS API 版本。 */
  osApiVersion: string
  /** 声明来源。 */
  source: PackCompatibilitySource
  /** 生效的版本区间（缺失时为 null）。 */
  range: VersionRange | null
  /** 失败原因（业务可读）。 */
  failures: string[]
}

/**
 * 检查行业包与当前 ORRIX OS API 的兼容性。
 *
 * - 优先 `compatibleOsVersion`，回退 `compatibleHermesApi`；
 * - 两者都缺失 → 不兼容（fail-closed）；
 * - 版本比较非法 → 抛错（由装载器转成结构化错误）。
 */
export function checkPackOsCompatibility(input: {
  manifest: {
    compatibleOsVersion?: VersionRange
    compatibleHermesApi?: VersionRange
  }
  currentOsApiVersion?: string
}): PackOsCompatibilityResult {
  const osApiVersion = input.currentOsApiVersion ?? OS_API_VERSION
  const { range, source } = resolvePackOsRange(input.manifest)
  const failures: string[] = []

  if (!range) {
    failures.push(
      "OS API: pack manifest must declare compatibleOsVersion (or legacy compatibleHermesApi)",
    )
    return {
      compatible: false,
      osApiVersion,
      source,
      range: null,
      failures,
    }
  }

  const compatible = isVersionInRange(osApiVersion, range)
  if (!compatible) {
    failures.push(
      `OS API: pack requires ${range.min}-${range.max} (source=${source}), current OS API is ${osApiVersion}`,
    )
  }

  return { compatible, osApiVersion, source, range, failures }
}
