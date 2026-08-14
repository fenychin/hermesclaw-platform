/**
 * N5 归因真实数据冒烟（多 Epoch 消融）
 *
 * 验证 getHistoricalEpochs + ablationAttribution 在真实 DB 数据下产出「measured」
 * 贡献维度（而非 insufficient_data）——即「含能力 vs 不含能力」的历史 Epoch 质量差。
 *
 * 运行：cd apps/web && DATABASE_URL=... tsx scripts/n5-attribution-smoke.ts
 */
import { prisma } from "../src/lib/prisma"
import { createCase, writeEpoch, writeCheckpoint } from "../src/lib/server/case-runtime/case-repository"
import { ablationAttribution } from "../src/lib/server/capability-registry/scorecard/attribution"
import { createPrismaScorecardDataSource } from "../src/lib/server/capability-registry/scorecard/prisma-datasource"
import { computeScorecard } from "../src/lib/server/capability-registry/scorecard/promotion-service"
import { buildGovernanceContext, registerContract, registerImplementation } from "../src/lib/server/capability-registry/registry-service"

const ACTOR = "attribution-smoke"
const CAP_A = "trade.inquiry.grade"
const CAP_B = "trade.quote.generate"
const IMPL_A = "pack.foreign-trade.inquiry.grade.v1"

function contract(capabilityId: string, displayName: string) {
  return {
    capabilityId,
    contractVersion: "1.0.0",
    displayName,
    description: displayName,
    semanticOwner: { type: "orrix-pack", ownerId: "foreign-trade" },
    discovery: { domain: ["foreign-trade"], intentTags: ["x"], caseTypes: [] },
    io: { inputSchemaRef: `schema://x/${capabilityId}/i@1`, outputSchemaRef: `schema://x/${capabilityId}/o@1`, maxInputBytes: 1024, maxOutputBytes: 1024 },
    evidence: { required: false, requiredEvidenceTypes: [], minCoverage: 0 },
    governance: { riskCeiling: "L2", sideEffect: "none", forbiddenDataClasses: ["CONFIDENTIAL"], approvalRequired: false },
    lifecycle: "draft",
  }
}
function impl(capabilityId: string, implementationId: string) {
  return {
    implementationId, capabilityId, contractVersionRange: "^1.0.0", implementationVersion: "1.0.0",
    owner: { type: "orrix-pack", ownerId: "foreign-trade", teamId: "team-ft" },
    scope: { workspaceId: null, packId: "foreign-trade", regions: [] },
    runtime: { kind: "orrix-core-skill", entryRef: "industry-packs/foreign-trade/skills/inquiry-grade.yaml", authRef: null, timeoutMs: 30000, maxRetries: 1, maxCostUsd: 1 },
    modelProfile: null,
    permissions: { allowedDataClasses: ["PUBLIC", "INTERNAL"], toolScopes: [], externalWrite: false },
    quality: { evaluationProfileRef: "eval://x", minSchemaPassRate: 0.9, minEvidenceCoverage: 0.8, minPolicyComplianceRate: 1, maxHumanOverrideRate: 0.1 },
    fallback: { mode: "fallback", targets: [] },
    lifecycle: "draft",
  }
}

async function cleanup() {
  // 清理测试数据（含 fullchain 脚本遗留的 checkpoint，避免跨脚本污染）
  for (const p of ["attr-", "fullchain-case-"]) {
    await prisma.orrixCaseCheckpoint.deleteMany({ where: { caseId: { startsWith: p } } })
    await prisma.orrixCaseEpoch.deleteMany({ where: { caseId: { startsWith: p } } })
    await prisma.orrixCase.deleteMany({ where: { caseId: { startsWith: p } } })
  }
  await prisma.orrixCapabilityImplementation.deleteMany({ where: { implementationId: { in: [IMPL_A, "pack.foreign-trade.quote.generate.v1"] } } })
  await prisma.orrixCapabilityContract.deleteMany({ where: { capabilityId: { in: [CAP_A, CAP_B] } } })
  await prisma.orrixCapabilityAuditEvent.deleteMany({ where: { workspaceId: { startsWith: "attr-smoke-" } } })
  await prisma.auditLog.deleteMany({ where: { workspaceId: { startsWith: "attr-smoke-" } } })
  await prisma.workspace.deleteMany({ where: { id: { startsWith: "attr-smoke-" } } })
}

async function main() {
  await cleanup()

  const WS = `attr-smoke-${Date.now()}`
  await prisma.workspace.create({ data: { id: WS, name: "归因冒烟", plan: "free", automationLevel: "L2", status: "active" } })
  const gctx = await buildGovernanceContext({ workspaceId: WS, actorId: ACTOR, role: "OWNER" })
  await registerContract(gctx, contract(CAP_A, "询盘分级"))
  await registerContract(gctx, contract(CAP_B, "报价生成"))
  await registerImplementation(gctx, impl(CAP_A, IMPL_A))
  await registerImplementation(gctx, impl(CAP_B, "pack.foreign-trade.quote.generate.v1"))

  // 种子 6 个历史 Epoch：3 含 CAP_A（质量 0.9）+ 3 不含 CAP_A（仅 CAP_B，质量 0.6）
  // 键用 implementationId（对齐 compiler 的 frozenVersions.capabilityVersions 冻结块）
  const seed = async (prefix: string, capabilityVersions: Record<string, string>, quality: number) => {
    for (let i = 0; i < 3; i++) {
      const caseId = `${prefix}-${i}`
      await createCase({ caseId, workspaceId: WS, type: "foreign_trade.inquiry_triage", idempotencyKey: `${prefix}-${i}-idem`, createdBy: ACTOR })
      await writeEpoch({ epochId: `${prefix}-${i}-e1`, caseId, epochNo: 1, planId: `${prefix}-${i}-p1`, status: "COMPLETED" })
      await writeCheckpoint({
        checkpointId: `${prefix}-${i}-c1`, caseId, epochNo: 1,
        frozenVersions: { capabilityVersions },
        contextSnapshot: { quality },
      })
    }
  }
  await seed("attr-with", { "pack.foreign-trade.inquiry.grade.v1": "1.0.0" }, 0.9)
  await seed("attr-without", { "pack.foreign-trade.quote.generate.v1": "1.0.0" }, 0.6)

  // 归因读取 + 消融
  const deps = createPrismaScorecardDataSource(WS)
  const epochs = await deps.getHistoricalEpochs(CAP_A)
  const ablation = ablationAttribution(epochs, CAP_A)

  // 五维 Scorecard：contribution 维度应 measured（0.5 + 0.3 = 0.8）
  const report = await computeScorecard(WS, IMPL_A)
  const contribution = report.analysis.dimensions!.find((d) => d.dimension === "contribution")!

  console.log("\n========== N5 归因真实数据冒烟 ==========\n")
  console.log(`历史 Epoch 数：${epochs.length}（含 CAP_A ${epochs.filter(e => e.capabilities.includes(CAP_A)).length} / 不含 ${epochs.filter(e => !e.capabilities.includes(CAP_A)).length}）`)
  console.log(`消融归因：sufficient=${ablation?.sufficient} marginal=${ablation?.marginal.toFixed(3)}`)
  console.log(`Scorecard contribution：status=${contribution.status} value=${contribution.value?.toFixed(2)}`)

  const pass = ablation?.sufficient === true && (ablation?.marginal ?? 0) > 0 && contribution.status === "measured"
  console.log(`\n总判定：${pass ? "✅ 归因真实数据路径生效（消融产出正边际贡献）" : "❌ 归因未按预期产出"}\n`)

  await cleanup() // 收尾清理，避免污染其它脚本
  await prisma.$disconnect()
  process.exit(pass ? 0 : 1)
}

main().catch((e) => {
  console.error("❌ 归因冒烟失败：", e)
  prisma.$disconnect().finally(() => process.exit(1))
})
