/**
 * N5-5 首个 Scorecard 证据生成脚本（只读，一次性实证）
 *
 * 运行：cd apps/web && tsx scripts/n5-evidence.ts
 * 产出：样本量=0 的 Scorecard（全维度 insufficient_data）+ 门禁拒绝结果，
 *       证明门禁判定器在数据不足时正确拒绝而非凑数放行。
 */
import { buildScorecard, toEvaluationReport, buildScorecardMd } from "../src/lib/server/capability-registry/scorecard/scorecard-builder"
import { ADMIN_SANDBOX_WORKSPACE_ID } from "../src/lib/server/system-workspace"

const thresholds = {
  minSchemaPassRate: 0.9,
  minEvidenceCoverage: 0.8,
  maxPolicyViolationRate: 0.05,
  maxHumanOverrideRate: 0.1,
  maxP95LatencyMs: 800,
  maxAvgCostUsd: 1.0,
}

async function main() {
  const deps = {
    getRuntimeStatus: async () => null,       // 无观测
    getSafetyIncidents: async () => [],        // 无事故
    getHistoricalEpochs: async () => [],       // 无历史 Epoch
  }
  const result = await buildScorecard(deps, { minSampleSize: 100, thresholds }, {
    workspaceId: ADMIN_SANDBOX_WORKSPACE_ID,
    capabilityId: "trade.quote.generate",
    implementationId: "pack.foreign-trade.quote.generate.v1",
    from: "canary",
    to: "active",
  })

  console.log("=== ScorecardResult（样本量=0）===")
  console.log(JSON.stringify({
    capabilityId: result.capabilityId,
    implementationId: result.implementationId,
    sampleSize: result.sampleSize,
    gate: result.gate,
    dimensions: result.dimensions,
    weightSuggestion: result.weightSuggestion,
  }, null, 2))

  const report = toEvaluationReport(result)
  console.log("\n=== EvaluationReport（reportType + analysis）===")
  console.log(JSON.stringify({
    reportType: report.reportType,
    status: report.status,
    analysis: report.analysis,
  }, null, 2))

  console.log("\n=== reportMd ===")
  console.log(buildScorecardMd(result))
}

main()
