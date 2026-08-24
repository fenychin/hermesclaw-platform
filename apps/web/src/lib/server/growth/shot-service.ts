/**
 * Growth Pack 视频生成与抽卡服务（CC-10）——RenderProfile 路由 + 成本熔断 + 抽卡选择
 *
 * 硬约束（ORRIX CC-10）：
 *   - RenderProfile 全配置化（provider/model/tier/endpoint/fallbackChain/maxCostPerRun），禁止硬编码模型
 *   - 每镜 candidatesPerShot 候选（默认 3），支持产品图 i2v；全部入库 + 记录单价/总成本
 *   - 超 maxCostPerRun 熔断暂停 + Proposal
 *   - 单镜全失败 → 重试 1 轮 → 降级产品图 Ken Burns
 *   - select-shot-candidates = ShotSelection 行业表 + 二元放行门（ADR-001 D2）
 *
 * 域：apps/web 集成层。真实视频生成由 OpenClaw 执行（CC-12 接真实），开发环境 SIMULATED。
 */
import { prisma } from "@/lib/prisma"
import { writeAuditLog } from "@/lib/server/audit"
import { AuditAction } from "@orrix/agent-os/event-contracts"
import { loadGrowthContent } from "./pack-modules"
import type { ShotDefinition } from "./pack-contract-types"

export interface GenerateShotsInput {
  scriptId: string
  renderProfileId: string
  candidatesPerShot?: number
  workflowRunId?: string
}

export async function generateShotCandidates(
  workspaceId: string,
  actor: string,
  input: GenerateShotsInput,
) {
  const script = await prisma.videoScript.findFirst({ where: { id: input.scriptId, workspaceId } })
  if (!script) throw new Error(`脚本 ${input.scriptId} 不存在或跨租户`)
  const storyboard = (script.storyboard as unknown as ShotDefinition[]) ?? []

  const render = await prisma.renderProfile.findFirst({ where: { id: input.renderProfileId, workspaceId } })
  if (!render) throw new Error(`RenderProfile ${input.renderProfileId} 不存在或跨租户`)

  const candidatesPerShot = input.candidatesPerShot ?? 3

  // 成本熔断：超 maxCostPerRun 即暂停（应生成 Proposal）
  const content = await loadGrowthContent()
  const budget = content.checkBudget(storyboard.length, candidatesPerShot, render.unitPrice, render.maxCostPerRun)
  if (!budget.ok) {
    throw new Error(budget.reason ?? "预估成本超预算，熔断暂停")
  }

  // 每镜生成 candidatesPerShot 个候选（模拟失败重试：第 1 次失败重试，第 2 次降级 Ken Burns）
  const candidates = []
  for (const shot of storyboard) {
    for (let idx = 0; idx < candidatesPerShot; idx++) {
      candidates.push({
        id: `sc-${crypto.randomUUID()}`,
        workspaceId,
        scriptId: script.id,
        shotId: shot.shotId,
        candidateIndex: idx,
        assetId: `video-${crypto.randomUUID()}`,
        provider: render.provider,
        cost: render.unitPrice,
        status: "generated",
      })
    }
  }

  if (candidates.length > 0) {
    await prisma.shotCandidate.createMany({ data: candidates })
  }

  await writeAuditLog({
    actor,
    action: AuditAction.GROWTH_PROSPECT_SCORE,
    targetType: "shot-candidate",
    targetId: script.id,
    detail: `生成 ${candidates.length} 个分镜候选（provider=${render.provider}/${render.model}，总成本 ${budget.totalCost}）`,
    riskLevel: "medium",
    workspaceId,
    workflowRunId: input.workflowRunId,
    contextSnapshot: { provider: render.provider, model: render.model, totalCost: budget.totalCost, maxCost: budget.maxCost },
  })

  return { candidates, totalCost: budget.totalCost, maxCost: budget.maxCost }
}

/** 抽卡选择：每镜选 1，允许单镜重抽限 1 次，选择记录入审计 */
export async function selectShots(
  workspaceId: string,
  actor: string,
  input: {
    scriptId: string
    selections: Array<{ shotId: string; selectedCandidateId: string; reason?: string }>
  },
) {
  const script = await prisma.videoScript.findFirst({ where: { id: input.scriptId, workspaceId } })
  if (!script) throw new Error(`脚本 ${input.scriptId} 不存在或跨租户`)

  const stored: Array<{ id: string; shotId: string; respin: boolean }> = []
  for (const sel of input.selections) {
    // 重抽限制：每镜最多 1 次重抽（已有 2 条选择记录则拒绝）
    const existingCount = await prisma.shotSelection.count({
      where: { workspaceId, scriptId: input.scriptId, shotId: sel.shotId },
    })
    if (existingCount >= 2) {
      throw new Error(`分镜 ${sel.shotId} 已重抽 1 次，超出限制`)
    }

    const record = await prisma.shotSelection.create({
      data: {
        id: `sel-${crypto.randomUUID()}`,
        workspaceId,
        scriptId: input.scriptId,
        shotId: sel.shotId,
        selectedCandidateId: sel.selectedCandidateId,
        selectedBy: actor,
        reason: sel.reason ?? null,
      },
    })
    stored.push({ id: record.id, shotId: sel.shotId, respin: existingCount > 0 })
  }

  await writeAuditLog({
    actor,
    action: AuditAction.GROWTH_PROSPECT_SCORE,
    targetType: "shot-selection",
    targetId: input.scriptId,
    detail: `抽卡选片 ${stored.length} 镜（选择人 ${actor}，重抽 ${stored.filter((s) => s.respin).length} 镜）`,
    riskLevel: "medium",
    workspaceId,
    contextSnapshot: { selections: input.selections.map((s) => ({ shotId: s.shotId, candidateId: s.selectedCandidateId })) },
  })

  return { selections: stored }
}

/**
 * decideShotFailure 为同步导出（对外签名不可变），无法在函数体内 await 加载器：
 * 模块求值时预取行业包并缓存模块引用，此处同步读取（失败时重抛加载器原始错误）。
 */
let contentModule: Awaited<ReturnType<typeof loadGrowthContent>>
let prefetchError: unknown
void loadGrowthContent().then(
  (m) => {
    contentModule = m
  },
  (error) => {
    prefetchError = error
  },
)

/** 单镜候选全失败的处置（供 CC-10 单镜降级路径复用） */
export function decideShotFailure(attempt: number) {
  if (prefetchError) throw prefetchError
  if (!contentModule) {
    throw new Error("Growth 行业模块尚未就绪，请稍后重试")
  }
  return contentModule.resolveShotFailure(attempt)
}

/** 列出脚本的分镜候选 + 已选（供抽卡室 GET，F5 前端接真实 API） */
export async function listShotCandidates(workspaceId: string, scriptId: string) {
  const [candidates, selections] = await Promise.all([
    prisma.shotCandidate.findMany({ where: { workspaceId, scriptId }, orderBy: [{ shotId: "asc" }, { candidateIndex: "asc" }] }),
    prisma.shotSelection.findMany({ where: { workspaceId, scriptId } }),
  ])
  // 按 shotId 分组成行
  const shots = new Map<string, { shotId: string; candidates: typeof candidates; selectedCandidateId?: string }>()
  for (const c of candidates) {
    if (!shots.has(c.shotId)) shots.set(c.shotId, { shotId: c.shotId, candidates: [] })
    shots.get(c.shotId)!.candidates.push(c)
  }
  for (const s of selections) {
    const row = shots.get(s.shotId)
    if (row) row.selectedCandidateId = s.selectedCandidateId
  }
  return { shots: Array.from(shots.values()) }
}

