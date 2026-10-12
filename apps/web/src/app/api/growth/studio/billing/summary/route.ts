import { withRBAC } from "@/lib/server/api-handler"
import type { WorkspaceContext } from "@/lib/workspace"
import { prisma } from "@/lib/prisma"
import {
  cnyFromUsdBase,
  resolveOverheadRate,
  resolveUsdToCny,
  quoteStudioBilling,
} from "@/lib/studio-billing"

/**
 * 营销工作室 · 消耗核算汇总 API（RMB 现金透明化）
 *
 * GET /api/growth/studio/billing/summary
 * 数据源：GenerationJob（SUCCEEDED 任务）→ RMB 结算口径：
 *   - 新任务：inputSnapshot.billing 快照优先（冻结汇率/损耗，写后禁 update）
 *   - 历史任务：actualCost/costEstimate USD 基准 × 当前汇率 × (1+损耗) 回补
 * 输出：总消耗 / 本月消耗 / 按模型分布 / 按入口分布 / 最近流水（50 条）+ 计价参数。
 */
interface BillingSnapshotShape {
  fxRate?: unknown
  overheadRate?: unknown
  unitCny?: unknown
  totalCny?: unknown
}

interface JobRow {
  id: string
  jobType: string
  model: string
  status: string
  actualCost: number | null
  costEstimate: number | null
  createdAt: Date
  scriptId: string | null
  campaignId: string | null
  templateId: string | null
  inputSnapshot: unknown
}

function readSnapshotBilling(raw: unknown): BillingSnapshotShape | null {
  if (typeof raw !== "object" || raw === null) return null
  const billing = (raw as Record<string, unknown>).billing
  if (typeof billing !== "object" || billing === null) return null
  return billing as BillingSnapshotShape
}

function classifyMode(job: JobRow): "template" | "script" | "prompt" {
  if (job.templateId) return "template"
  if (job.scriptId) return "script"
  return "prompt"
}

const MODE_LABELS: Record<string, string> = {
  template: "复刻模板",
  script: "脚本链路（病毒/链接）",
  prompt: "直生成",
}

export const GET = withRBAC(async (
  _req: Request,
  ctx: WorkspaceContext,
) => {
  const jobs = await prisma.generationJob.findMany({
    where: { workspaceId: ctx.workspaceId, status: "SUCCEEDED" },
    orderBy: { createdAt: "desc" },
    take: 2000,
    select: {
      id: true,
      jobType: true,
      model: true,
      status: true,
      actualCost: true,
      costEstimate: true,
      createdAt: true,
      scriptId: true,
      campaignId: true,
      templateId: true,
      inputSnapshot: true,
    },
  })

  const currentMonth = new Date().toISOString().slice(0, 7)
  const byModel = new Map<string, { model: string; count: number; cny: number }>()
  const byMode = new Map<string, { mode: string; count: number; cny: number }>()
  const byMonth = new Map<string, number>()
  let totalCny = 0

  const ledger = jobs.map((job: JobRow) => {
    const snapshot = readSnapshotBilling(job.inputSnapshot)
    let cny: number
    if (snapshot && typeof snapshot.totalCny === "number" && snapshot.totalCny > 0) {
      cny = snapshot.totalCny
    } else {
      const usd = job.actualCost ?? job.costEstimate ?? 0
      cny = usd > 0 ? cnyFromUsdBase(usd) : (quoteStudioBilling({ modelId: job.model, count: 1 })?.totalCny ?? 0)
    }
    const mode = classifyMode(job)
    const month = job.createdAt.toISOString().slice(0, 7)

    totalCny += cny
    const modelRow = byModel.get(job.model) ?? { model: job.model, count: 0, cny: 0 }
    modelRow.count += 1
    modelRow.cny += cny
    byModel.set(job.model, modelRow)
    const modeRow = byMode.get(mode) ?? { mode, count: 0, cny: 0 }
    modeRow.count += 1
    modeRow.cny += cny
    byMode.set(mode, modeRow)
    byMonth.set(month, (byMonth.get(month) ?? 0) + cny)

    return {
      id: job.id,
      createdAt: job.createdAt.toISOString(),
      jobType: job.jobType,
      mode,
      modeLabel: MODE_LABELS[mode],
      model: job.model,
      campaignId: job.campaignId,
      templateId: job.templateId,
      cny,
    }
  })

  return Response.json({
    success: true,
    data: {
      kpi: {
        totalCny,
        monthCny: byMonth.get(currentMonth) ?? 0,
        jobCount: jobs.length,
      },
      // 计价参数披露（透明化）
      pricing: {
        fxRate: resolveUsdToCny(),
        overheadRate: resolveOverheadRate(),
        note: "结算单价 = 官方指导价（USD）× 汇率 × (1 + 项目损耗率)；视频按 5s 1080p 标准档",
      },
      byModel: Array.from(byModel.values()).sort((a, b) => b.cny - a.cny),
      byMode: Array.from(byMode.values()).sort((a, b) => b.cny - a.cny),
      byMonth: Array.from(byMonth.entries())
        .map(([month, cny]) => ({ month, cny }))
        .sort((a, b) => a.month.localeCompare(b.month)),
      recent: ledger.slice(0, 50),
    },
  })
}, "MEMBER")
