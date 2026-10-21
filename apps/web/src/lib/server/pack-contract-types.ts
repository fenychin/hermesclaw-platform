/**
 * 行业包契约类型收敛点（Phase 6 P6-2 / ORRIX OS B3.2c 迁入底座）
 *
 * 背景：原 `lib/server/growth/pack-contract-types.ts` 随 content-factory/growth
 * 业务层迁出底座（迁移至 industry-packs/content-factory）。但底座中的
 * 发布连接器（byteplus/tiktok/youtube）仍需要 DistributionMode 等**类型级**
 * 契约，故保留本单一收敛点，仅 re-export 类型（运行时零耦合，import type 擦除）。
 *
 * 运行时符号（函数/常量）必须走 pack runtime operation，不得在此引入。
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
