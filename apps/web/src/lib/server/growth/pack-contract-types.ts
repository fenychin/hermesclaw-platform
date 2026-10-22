/**
 * Growth Pack 契约类型收敛点（Phase 6 P6-2）
 *
 * 职责：growth 服务层对行业包的**类型级**引用收敛到本单一文件。
 * 类型无法运行时动态化（import type 是编译期擦除），因此完整剥离
 * 行业包时只需处理本文件 + pack-modules.ts 两个耦合点。
 *
 * 运行时符号（函数/常量）请使用 pack-modules.ts 的懒加载器。
 */

export type {
  DistributionPlatform,
  DistributionMode,
  ShotDefinition,
  HotReferenceRaw,
  NormalizedHotReference,
  ReferenceIngestInput,
  DeconstructResult,
  AttributionDimension,
} from "@foreign-trade/growth-content"

export type {
  ProspectImportInput,
} from "@foreign-trade/growth-logic"
