/**
 * Scorecard 治理配置（N5 follow-up：DB 接线默认值）
 *
 * 默认阈值来自设计备忘 §3 契约转换门禁的量化映射。生产应从治理配置源读取并
 * 覆盖（policy-snapshot / workspace settings），此处仅提供 fail-safe 默认。
 * 禁止在业务代码里散落阈值字面量（对齐 selector/weights.ts 的「权重是配置」原则）。
 */
import type { ScorecardConfig } from "./scorecard-builder"

/** 默认 Scorecard 判定配置（样本量阈值 + 软门禁阈值）。 */
export const DEFAULT_SCORECARD_CONFIG: ScorecardConfig = {
  minSampleSize: 100,
  thresholds: {
    minSchemaPassRate: 0.9,
    minEvidenceCoverage: 0.8,
    maxPolicyViolationRate: 0.05,
    maxHumanOverrideRate: 0.1,
    maxP95LatencyMs: 800,
    maxAvgCostUsd: 1.0,
  },
}
