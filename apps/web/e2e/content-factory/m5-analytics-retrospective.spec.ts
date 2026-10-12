/**
 * M5 数据回流、实验与复盘 E2E（实跑 production server）
 *
 * 被测面（Prompt 7 · 数据回流、实验与复盘）：
 * - S1  beforeAll 五连 seed（基础/M2A/M2B/M4/M5）+ 三身份（requester page 登录 /
 *       approver 独立 context / viewer 独立 context，Origin 头过 P1-6 CSRF）
 * - S2  campaigns POST（M2A 三件套）→ 201 DRAFT
 * - S3  briefs/generate 显式 templateId=M5 模板 → 200，3 角度确定性顺序
 *       （痛点直击/场景演示/信任背书）+ templateId 回填 brief
 * - S4  批准 brief[0]/brief[1]（双变体证据链）→ transition PLANNED→IN_PRODUCTION
 * - S5  脚本 A/B 全审批链（PUT storyboard 补提示词 → 逐镜批准 → 整体 approval 201
 *       → decision approved → generatable:true ×2）
 * - S6  发布任务 A/B（campaignId+scriptId 归因挂链 + M4 素材/品牌包 + channel=mock）
 *       → 异人审批 → mock-publish success → PUBLISHED ×2
 * - S7  CSV 导入 6 行控数（vA ctr 15% vs vB 0.5%，minSamplePerVariant=3）
 *       → imported:6 + 归因链断言先行（overview attributionChainComplete 6/6）
 * - S8  重复导入（confirmOverwrite 缺省）→ 行级 METRICS_DUPLICATE failed:6 不中断
 * - S9  异常行（impressions 负数）→ METRICS_FIELD_INVALID 行级报告
 * - S10 mock-sync 正路径（publishTaskId 定向）→ source="mock" imported:1
 * - S11 mock-sync 无 PUBLISHED 任务 → 404 METRICS_NO_PUBLISHED_TASKS
 * - S12 创建实验（creativeAngle 维度自动圈选互斥）→ 201 + variants[].publishTaskIds
 *       自动落位（vA→taskA / vB→taskB）
 * - S13 圈选空集负测 → 400 VARIANT_EMPTY_SELECTION
 * - S14 圈选重叠负测（vB 显式圈选 vA 任务）→ 400 VARIANT_SELECTION_OVERLAP
 * - S15 conclude（body 可空，experimentId 路由注入）→ 200：winningVariantId=vA +
 *       decisionReason 含胜出判定方法（minSamplePerVariant=3/tieToleranceRatio=0.05）
 *       + 三分离复盘硬 schema（facts 含 primaryMetric:ctr + sampleSizes vA:4/vB:3、
 *       inferences、hypotheses）+ variants[].sampleSize 回填
 * - S16 重复 conclude → 409 EXPERIMENT_ALREADY_CONCLUDED（终态不可重放）
 * - S17 看板总览：metrics.rows=7（6 CSV + 1 mock）+ 归因链 7/7 + 成本面板
 * - S18 六维对比：creativeAngle 2 组 ctr 降序（痛点直击在前）+ 行数 4/3（mock 行进维度聚合）
 * - S19 素材表现：单资产 ranked[0]=M4 素材 + possibleCauses.creativeAngles 双角度归因
 * - S20 下一轮一键创建（experimentId 信号路径）→ 201：signal.source="experiment" +
 *       nextCampaign PLANNED（名 "· Round 2"）+ 3 Brief（复盘信号注入 hotSummary）
 * - S21 RBAC 矩阵：viewer 读 overview 200 / 写 import 403 / conclude 403
 * - S22 UI /growth/insights：复盘中心 h1 + 战役切换 + 看板 KPI（归因链 7/7）+
 *       三 tab 切换（看板/指标回流/实验）+ 实验卡片终态 + reload 持久 + 截图存证
 *
 * 数值控数说明：mock 生成器 ctr 区间 [0.8%, 6%]，CSV 控数 vA=15% / vB=0.5%，
 * mock 行混入后 vA 聚合 ctr 仍 ≥12% —— 胜负判定安全边际充足（断言稳定）。
 *
 * 身份模型（与 M4 同）：requester（page 登录）全链操作 / approver（独立
 * APIRequestContext）发布异人审批 / viewer（独立 context）RBAC 断言。
 *
 * 运行方式（与 M3-A/M4 同）：BASE_URL=http://localhost:3010 npx playwright test
 *   --project=chromium-content-factory m5-analytics-retrospective.spec.ts
 */
import { expect, request as pwRequest, test, type APIRequestContext, type APIResponse } from "@playwright/test"
import {
  E2E_APPROVER_EMAIL,
  E2E_APPROVER_PASSWORD,
  E2E_VIEWER_EMAIL,
  E2E_VIEWER_PASSWORD,
  M2A_BRAND_KIT_ID,
  M2A_PACK_ID,
  M2A_PRODUCT_ID,
  M4_ASSET_ID,
  M4_BRAND_KIT_ID,
  M5_TEMPLATE_ID,
  cleanupContentFactoryE2EFixtures,
  closeContentFactoryE2EPool,
  loginViaNextAuth,
  loginViaNextAuthAs,
  seedContentFactoryE2EFixtures,
  seedM2ATemplateFixtures,
  seedM2BCampaignFixtures,
  seedM4PublishFixtures,
  seedM5AnalyticsFixtures,
} from "./fixtures"

const BASE_URL = process.env.BASE_URL ?? "http://localhost:3000"
const SCREENSHOT_DIR = "test-results/content-factory"

// ── 响应 DTO（宽松面：只取断言所需字段）──
interface StoryboardRow {
  shotId: string
  sequence: number
  durationSec: number
  generationPrompt?: string
  approvalStatus?: string
}
interface ScriptPayload {
  id: string
  status: string
  version: string
  targetDurationSec: number
  storyboard: StoryboardRow[]
}
interface BriefDto {
  id: string
  creativeAngle?: string
  templateId?: string | null
}
interface TaskDto {
  id: string
  status: string
  externalReference: { provider?: string; postedUrl?: string } | null
}
interface CheckpointDto {
  checkpointId: string
  decision: string
}
interface MetricsRowErrorDto {
  row: number
  publishTaskId: string | null
  metricDate: string | null
  code: string
  message: string
}
interface ImportResultDto {
  totalRows: number
  imported: number
  overwritten: number
  failed: number
  errors: MetricsRowErrorDto[]
}
interface RetrospectiveDto {
  facts: {
    metric: string
    statement: string
    values: Record<string, number | null>
    sampleSizes: Record<string, number>
  }[]
  inferences: { statement: string; basis: string; confidence: string }[]
  hypotheses: { variable: string; statement: string; suggestedMetric: string }[]
  method: string
  generatedAt: string
}
interface ExperimentDto {
  id: string
  status: string
  hypothesis: string
  primaryMetric: string
  variants: {
    id: string
    name: string
    dimension: string
    value: string
    publishTaskIds?: string[]
    sampleSize?: number | null
  }[]
  winningVariantId: string | null
  decisionReason: string | null
  retrospective: RetrospectiveDto | null
}
interface OverviewDto {
  campaign: { id: string; name: string; status: string }
  tasks: { total: number; byStatus: Record<string, number> }
  assets: { referencedCount: number }
  metrics: {
    rows: number
    totals: { impressions: number; clicks: number }
    overallCtr: number | null
    attributionChainComplete: { complete: number; total: number }
  }
  cost: { jobCount: number; estimate: number; actual: number }
}
interface DimensionGroupDto {
  value: string
  rows: number
  taskCount: number
  impressions: number
  clicks: number
  ctr: number | null
}
interface DimensionDto {
  dimension: string
  groups: DimensionGroupDto[]
}
interface AssetRowDto {
  assetId: string
  taskCount: number
  metricRows: number
  impressions: number
  clicks: number
  ctr: number | null
  possibleCauses: { creativeAngles: string[]; hooks: string[] }
}
interface AssetsDto {
  ranked: AssetRowDto[]
  best: AssetRowDto | null
  worst: AssetRowDto | null
  note: string
}
interface NextRoundDto {
  nextCampaign: { id: string; name: string; status: string }
  briefs: { id: string; creativeAngle?: string }[]
  briefsStatus: string
  signal: { text: string; source: string; experimentId: string | null }
}

type TaskBody = { data: { task: TaskDto } }
type CheckpointBody = { data: { task: TaskDto; checkpoint: CheckpointDto } }

/** AppException 错误断言（withRBAC 全局包裹：{ success:false, error:<消息>, code:<错误码> }，code 在顶层） */
async function expectAppErrorCode(res: APIResponse, status: number, code: string): Promise<void> {
  expect(res.status()).toBe(status)
  const body = (await res.json()) as { success: boolean; error?: unknown; code?: string }
  expect(body.success).toBe(false)
  expect(body.code).toBe(code)
}

// CSV 控数（11 列固定顺序，首行表头；vA ctr=15% vs vB ctr=0.5%）
const METRICS_CSV_HEADER =
  "publishTaskId,metricDate,impressions,views,watch3sRate,completionRate,clicks,engagements,leads,conversions,revenue"
const METRIC_DATES = ["2026-09-10", "2026-09-11", "2026-09-12"]
const MOCK_SYNC_DATE = "2026-09-13"
const ANGLE_A = "痛点直击"
const ANGLE_B = "场景演示"
const EXPERIMENT_HYPOTHESIS = "E2E M5 假设：痛点直击角度显著提升 CTR"

test.describe("M5 数据回流、实验与复盘（真实全链路）", () => {
  const ts = Date.now()
  const campaignName = `E2E M5 复盘战役 ${ts}`
  let approverApi: APIRequestContext | undefined
  let viewerApi: APIRequestContext | undefined

  test.beforeAll(async () => {
    await seedContentFactoryE2EFixtures()
    await seedM2ATemplateFixtures()
    await seedM2BCampaignFixtures()
    await seedM4PublishFixtures()
    await seedM5AnalyticsFixtures()
    // approver / viewer 独立 APIRequestContext：session cookie 互不覆盖；
    // Origin 头显式注入（独立 context 不继承 project 的 extraHTTPHeaders，P1-6 CSRF 需要它）
    approverApi = await pwRequest.newContext({
      baseURL: BASE_URL,
      extraHTTPHeaders: { Origin: BASE_URL },
    })
    viewerApi = await pwRequest.newContext({
      baseURL: BASE_URL,
      extraHTTPHeaders: { Origin: BASE_URL },
    })
    await loginViaNextAuthAs(approverApi, E2E_APPROVER_EMAIL, E2E_APPROVER_PASSWORD)
    await loginViaNextAuthAs(viewerApi, E2E_VIEWER_EMAIL, E2E_VIEWER_PASSWORD)
  })

  test.afterAll(async () => {
    await approverApi?.dispose()
    await viewerApi?.dispose()
    await cleanupContentFactoryE2EFixtures()
    await closeContentFactoryE2EPool()
  })

  test("指标回流→归因圈选→实验判定→三分离复盘→下一轮全链路", async ({ page }) => {
    // M5 全链路最重（双审批链+双发布+实验+next-round）；420s 实测不够 S22 收尾，提至 600s
    test.setTimeout(600_000)
    await loginViaNextAuth(page)

    // ── 闭包 helpers（requester = page.request）──
    const runScriptApprovalChain = async (briefId: string): Promise<ScriptPayload> => {
      // 生成脚本草案（mock provider 确定性 3 镜 [4,22,4]）
      const createRes = await page.request.post(`${BASE_URL}/api/growth/scripts`, {
        data: { briefId, targetDurationSec: 30 },
      })
      expect(createRes.status()).toBe(200)
      const created = (await createRes.json()) as { data: { result: { script: ScriptPayload } } }
      const script = created.data.result.script
      expect(script.storyboard).toHaveLength(3)

      // PUT storyboard 整表替换：补齐 generationPrompt
      const putRes = await page.request.put(`${BASE_URL}/api/growth/scripts/${script.id}/storyboard`, {
        data: {
          rows: script.storyboard.map((row, i) => ({ ...row, generationPrompt: `E2E M5 提示词 ${briefId.slice(-6)}-${i + 1}` })),
        },
      })
      expect(putRes.status()).toBe(200)
      const put = (await putRes.json()) as { data: { script: ScriptPayload } }
      expect(Number(put.data.script.version)).toBeGreaterThan(Number(script.version))

      // 逐镜批准（decideShot 仅限 draft 态）
      for (const row of put.data.script.storyboard) {
        const shotRes = await page.request.post(
          `${BASE_URL}/api/growth/scripts/${script.id}/shots/${row.shotId}/decision`,
          { data: { decision: "approved", reason: "E2E M5 批准镜头" } },
        )
        expect(shotRes.status()).toBe(200)
      }

      // 整体审批点（201；acp-script-{id}；decision=pending）
      const approvalRes = await page.request.post(`${BASE_URL}/api/growth/scripts/${script.id}/approval`)
      expect(approvalRes.status()).toBe(201)
      const approval = (await approvalRes.json()) as { data: { checkpoint: CheckpointDto } }
      expect(approval.data.checkpoint.checkpointId).toBe(`acp-script-${script.id}`)

      // 整体裁决 approved（ensure-then-decide）
      const decideRes = await page.request.post(`${BASE_URL}/api/growth/scripts/${script.id}/decision`, {
        data: { decision: "approved", reason: "E2E M5 整体批准" },
      })
      expect(decideRes.status()).toBe(200)

      // 复核终态 + 可生产探针（五门全过）
      const getRes = await page.request.get(`${BASE_URL}/api/growth/scripts/${script.id}`)
      expect(getRes.status()).toBe(200)
      const got = (await getRes.json()) as { data: { script: ScriptPayload } }
      expect(got.data.script.status).toBe("approved")
      const probeRes = await page.request.get(`${BASE_URL}/api/growth/scripts/${script.id}/generatability`)
      expect(probeRes.status()).toBe(200)
      const probe = (await probeRes.json()) as { data: { generatable: boolean; blockers: unknown[] } }
      expect(probe.data.generatable).toBe(true)
      expect(probe.data.blockers).toEqual([])
      return got.data.script
    }

    const createPublishedTask = async (scriptId: string, title: string): Promise<TaskDto> => {
      // 创建（DRAFT；campaignId+scriptId 归因挂链）
      const createRes = await page.request.post(`${BASE_URL}/api/growth/publishing`, {
        data: {
          title,
          caption: "E2E M5 数据回流验证文案，不含禁用词",
          hashtags: ["#e2e", "#m5"],
          channel: "mock",
          campaignId,
          scriptId,
          brandKitId: M4_BRAND_KIT_ID,
          contentAssetIds: [M4_ASSET_ID],
        },
      })
      expect(createRes.status()).toBe(201)
      const task = ((await createRes.json()) as TaskBody).data.task
      expect(task.status).toBe("DRAFT")

      // 发起审批（版本化审批点 acp-publish-{id}-r1）
      const approvalRes = await page.request.post(`${BASE_URL}/api/growth/publishing/${task.id}/approval`, { data: {} })
      expect(approvalRes.status()).toBe(201)
      const checkpoint = ((await approvalRes.json()) as CheckpointBody).data.checkpoint
      expect(checkpoint.checkpointId).toBe(`acp-publish-${task.id}-r1`)

      // 异人审批（approver 独立身份；PUBLISH_REVIEW 强制异人）
      const decideRes = await approverApi!.post(`${BASE_URL}/api/approvals/${checkpoint.checkpointId}/decide`, {
        data: { decision: "approved", comment: "E2E M5 异人审批通过", confirm: true },
      })
      expect(decideRes.status()).toBe(200)

      // mock-publish success → PUBLISHED
      const pubRes = await page.request.post(`${BASE_URL}/api/growth/publishing/${task.id}/mock-publish`, {
        data: { outcome: "success" },
      })
      expect(pubRes.status()).toBe(200)
      const published = ((await pubRes.json()) as TaskBody).data.task
      expect(published.status).toBe("PUBLISHED")
      expect(published.externalReference?.provider).toBe("MockPublisher")
      return published
    }

    // ══ S2 创建战役（DRAFT；M2A 三件套）══
    const createRes = await page.request.post(`${BASE_URL}/api/growth/campaigns`, {
      data: {
        brandKitId: M2A_BRAND_KIT_ID,
        industryPackId: M2A_PACK_ID,
        name: campaignName,
        businessGoal: "awareness",
        productIds: [M2A_PRODUCT_ID],
        targetAudience: "E2E M5 目标人群",
        channels: ["tiktok", "instagram"],
        locale: "zh-CN",
        budgetRange: "5000-10000 USD",
        description: "M5 数据回流、实验与复盘 E2E 验证战役",
      },
    })
    expect(createRes.status()).toBe(201)
    const created = (await createRes.json()) as { data: { campaign: { id: string; status: string } } }
    expect(created.data.campaign.status).toBe("DRAFT")
    const campaignId = created.data.campaign.id

    // ══ S3 一键生成 3 角度简报（显式 templateId；ANGLE_NAMES 确定性顺序）══
    const generateRes = await page.request.post(`${BASE_URL}/api/growth/campaigns/${campaignId}/briefs/generate`, {
      data: { templateId: M5_TEMPLATE_ID },
    })
    expect(generateRes.status()).toBe(200)
    const generated = (await generateRes.json()) as { data: { result: { status: string; briefs: BriefDto[] } } }
    expect(generated.data.result.status).toBe("generated")
    const briefs = generated.data.result.briefs
    expect(briefs).toHaveLength(3)
    expect(briefs[0]!.creativeAngle).toBe(ANGLE_A)
    expect(briefs[1]!.creativeAngle).toBe(ANGLE_B)
    expect(briefs[2]!.creativeAngle).toBe("信任背书")
    // M5 模板回填 brief（策略产物 → 模板归因环）
    expect(briefs[0]!.templateId).toBe(M5_TEMPLATE_ID)

    // ══ S4 批准双简报（双变体证据链）→ 流转 PLANNED→IN_PRODUCTION ══
    for (const brief of [briefs[0]!, briefs[1]!]) {
      const decisionRes = await page.request.post(`${BASE_URL}/api/growth/briefs/${brief.id}/decision`, {
        data: { decision: "approved", reason: `E2E M5 保留简报（${brief.creativeAngle}）` },
      })
      expect(decisionRes.status()).toBe(200)
      const decision = (await decisionRes.json()) as { data: { checkpoint: { decision: string } } }
      expect(decision.data.checkpoint.decision).toBe("approved")
    }
    for (const toStatus of ["PLANNED", "IN_PRODUCTION"]) {
      const transitionRes = await page.request.post(`${BASE_URL}/api/growth/campaigns/${campaignId}/transition`, {
        data: { toStatus },
      })
      expect(transitionRes.status()).toBe(200)
      const transitioned = (await transitionRes.json()) as { data: { campaign: { status: string } } }
      expect(transitioned.data.campaign.status).toBe(toStatus)
    }

    // ══ S5 脚本 A/B 全审批链 → generatable:true ×2 ══
    const scriptA = await runScriptApprovalChain(briefs[0]!.id)
    const scriptB = await runScriptApprovalChain(briefs[1]!.id)

    // ══ S6 发布任务 A/B：异人审批 → mock-publish → PUBLISHED ×2 ══
    const taskA = await createPublishedTask(scriptA.id, `E2E M5 发布A（${ANGLE_A}）${ts}`)
    const taskB = await createPublishedTask(scriptB.id, `E2E M5 发布B（${ANGLE_B}）${ts}`)
    expect(taskA.id).not.toBe(taskB.id)

    // ══ S7 CSV 导入 6 行控数 + 归因链断言先行 ══
    const csvText = [
      METRICS_CSV_HEADER,
      ...METRIC_DATES.map((d) => `${taskA.id},${d},10000,8000,0.55,0.32,1500,900,25,12,620.75`),
      ...METRIC_DATES.map((d) => `${taskB.id},${d},10000,6000,0.40,0.20,50,300,5,2,80.10`),
    ].join("\n")
    const importRes = await page.request.post(`${BASE_URL}/api/growth/factory/analytics/metrics/import`, {
      data: { csvText },
    })
    expect(importRes.status()).toBe(200)
    const importResult = (await importRes.json()) as { data: ImportResultDto }
    expect(importResult.data).toMatchObject({ totalRows: 6, imported: 6, overwritten: 0, failed: 0 })
    expect(importResult.data.errors).toEqual([])

    // 归因链断言先行：6 行指标全部四环完整（campaign→brief→template + task→script + task→assets）
    const overview0Res = await page.request.get(`${BASE_URL}/api/growth/campaigns/${campaignId}/analytics/overview`)
    expect(overview0Res.status()).toBe(200)
    const overview0 = (await overview0Res.json()) as { data: OverviewDto }
    expect(overview0.data.metrics.attributionChainComplete).toEqual({ complete: 6, total: 6 })
    expect(overview0.data.metrics.rows).toBe(6)

    // ══ S8 重复导入（confirmOverwrite 缺省）→ 行级 METRICS_DUPLICATE 不中断 ══
    const dupRes = await page.request.post(`${BASE_URL}/api/growth/factory/analytics/metrics/import`, {
      data: { csvText },
    })
    expect(dupRes.status()).toBe(200)
    const dupResult = (await dupRes.json()) as { data: ImportResultDto }
    expect(dupResult.data).toMatchObject({ totalRows: 6, imported: 0, overwritten: 0, failed: 6 })
    expect(dupResult.data.errors).toHaveLength(6)
    expect(dupResult.data.errors[0]!.code).toBe("METRICS_DUPLICATE")
    expect(dupResult.data.errors[0]!.publishTaskId).toBe(taskA.id)

    // ══ S9 异常行（impressions 负数）→ METRICS_FIELD_INVALID 行级报告 ══
    const badCsv = [
      METRICS_CSV_HEADER,
      `${taskA.id},2026-09-14,-5,8000,0.55,0.32,100,900,25,12,620.75`,
    ].join("\n")
    const badRes = await page.request.post(`${BASE_URL}/api/growth/factory/analytics/metrics/import`, {
      data: { csvText: badCsv },
    })
    expect(badRes.status()).toBe(200)
    const badResult = (await badRes.json()) as { data: ImportResultDto }
    expect(badResult.data).toMatchObject({ totalRows: 1, imported: 0, failed: 1 })
    expect(badResult.data.errors[0]!.code).toBe("METRICS_FIELD_INVALID")

    // ══ S10 mock-sync 正路径（publishTaskId 定向 + 独立日期）→ source="mock" ══
    const mockRes = await page.request.post(`${BASE_URL}/api/growth/factory/analytics/metrics/mock-sync`, {
      data: { publishTaskId: taskA.id, metricDate: MOCK_SYNC_DATE },
    })
    expect(mockRes.status()).toBe(200)
    const mockResult = (await mockRes.json()) as { data: ImportResultDto }
    expect(mockResult.data).toMatchObject({ totalRows: 1, imported: 1, failed: 0 })

    // ══ S11 mock-sync 无 PUBLISHED 任务 → 404 METRICS_NO_PUBLISHED_TASKS ══
    const noTaskRes = await page.request.post(`${BASE_URL}/api/growth/factory/analytics/metrics/mock-sync`, {
      data: { publishTaskId: "cm-e2e-m5-no-such-task", metricDate: MOCK_SYNC_DATE },
    })
    await expectAppErrorCode(noTaskRes, 404, "METRICS_NO_PUBLISHED_TASKS")

    // ══ S12 创建实验（creativeAngle 维度自动圈选，互斥校验）══
    const expRes = await page.request.post(`${BASE_URL}/api/growth/campaigns/${campaignId}/experiments`, {
      data: {
        campaignId,
        hypothesis: EXPERIMENT_HYPOTHESIS,
        primaryMetric: "ctr",
        variants: [
          { id: "vA", name: `变体 A（${ANGLE_A}）`, dimension: "creativeAngle", value: ANGLE_A },
          { id: "vB", name: `变体 B（${ANGLE_B}）`, dimension: "creativeAngle", value: ANGLE_B },
        ],
      },
    })
    expect(expRes.status()).toBe(201)
    const exp = ((await expRes.json()) as { data: ExperimentDto }).data
    expect(exp.status).toBe("DRAFT")
    expect(exp.primaryMetric).toBe("ctr")
    expect(exp.variants).toHaveLength(2)
    // 自动圈选落位：vA→taskA / vB→taskB（按归因快照 dimension=value 匹配）
    expect(exp.variants.find((v) => v.id === "vA")!.publishTaskIds).toContain(taskA.id)
    expect(exp.variants.find((v) => v.id === "vB")!.publishTaskIds).toContain(taskB.id)
    const experimentId = exp.id

    // ══ S13 圈选空集负测 → 400 VARIANT_EMPTY_SELECTION ══
    const emptySelRes = await page.request.post(`${BASE_URL}/api/growth/campaigns/${campaignId}/experiments`, {
      data: {
        campaignId,
        hypothesis: "E2E M5 空圈选负测",
        primaryMetric: "ctr",
        variants: [
          { id: "vA", name: "变体 A", dimension: "creativeAngle", value: "不存在的角度" },
          { id: "vB", name: "变体 B", dimension: "creativeAngle", value: ANGLE_B },
        ],
      },
    })
    await expectAppErrorCode(emptySelRes, 400, "VARIANT_EMPTY_SELECTION")

    // ══ S14 圈选重叠负测（vB 显式圈选 vA 的任务）→ 400 VARIANT_SELECTION_OVERLAP ══
    const overlapRes = await page.request.post(`${BASE_URL}/api/growth/campaigns/${campaignId}/experiments`, {
      data: {
        campaignId,
        hypothesis: "E2E M5 圈选重叠负测",
        primaryMetric: "ctr",
        variants: [
          { id: "vA", name: "变体 A", dimension: "creativeAngle", value: ANGLE_A },
          { id: "vB", name: "变体 B", dimension: "creativeAngle", value: ANGLE_B, publishTaskIds: [taskA.id] },
        ],
      },
    })
    await expectAppErrorCode(overlapRes, 400, "VARIANT_SELECTION_OVERLAP")

    // ══ S15 conclude：胜出判定 + 三分离复盘硬 schema ══
    // vA 样本 = 3 CSV + 1 mock = 4 行；vB = 3 行（均 ≥ minSamplePerVariant=3）
    // vA 聚合 ctr ∈ [12.3%, 14.2%] >> vB 0.5%（mock 行混入不翻盘）
    const concludeRes = await page.request.post(`${BASE_URL}/api/growth/experiments/${experimentId}/conclude`, {
      data: {},
    })
    expect(concludeRes.status()).toBe(200)
    const concluded = (await concludeRes.json()) as { data: ExperimentDto }
    expect(concluded.data.status).toBe("CONCLUDED")
    expect(concluded.data.winningVariantId).toBe("vA")
    // 胜出判定方法写入 decisionReason（注入 6：方法可复现）
    expect(concluded.data.decisionReason).toContain("胜出判定方法")
    expect(concluded.data.decisionReason).toContain("primaryMetric=ctr")

    // 三分离复盘：facts（可观测事实）/ inferences（系统推断）/ hypotheses（下轮假设）
    const retro = concluded.data.retrospective!
    expect(retro.facts.length).toBeGreaterThanOrEqual(2)
    expect(retro.facts[0]!.metric).toBe("primaryMetric:ctr")
    expect(retro.facts[0]!.values.vA).toBeGreaterThan(retro.facts[0]!.values.vB!)
    expect(retro.facts[0]!.sampleSizes).toEqual({ vA: 4, vB: 3 })
    expect(retro.inferences.length).toBeGreaterThanOrEqual(1)
    expect(retro.hypotheses.length).toBeGreaterThanOrEqual(1)
    expect(retro.generatedAt).toBeTruthy()

    // variants[].sampleSize 回填（结论时快照样本量）
    expect(concluded.data.variants.find((v) => v.id === "vA")!.sampleSize).toBe(4)
    expect(concluded.data.variants.find((v) => v.id === "vB")!.sampleSize).toBe(3)

    // ══ S16 重复 conclude → 409 EXPERIMENT_ALREADY_CONCLUDED ══
    const reConcludeRes = await page.request.post(`${BASE_URL}/api/growth/experiments/${experimentId}/conclude`, {
      data: {},
    })
    await expectAppErrorCode(reConcludeRes, 409, "EXPERIMENT_ALREADY_CONCLUDED")

    // ══ S17 看板总览：7 行指标（6 CSV + 1 mock）+ 归因链 7/7 + 成本面板 ══
    const overviewRes = await page.request.get(`${BASE_URL}/api/growth/campaigns/${campaignId}/analytics/overview`)
    expect(overviewRes.status()).toBe(200)
    const overview = (await overviewRes.json()) as { data: OverviewDto }
    expect(overview.data.campaign.id).toBe(campaignId)
    expect(overview.data.metrics.rows).toBe(7)
    expect(overview.data.metrics.attributionChainComplete).toEqual({ complete: 7, total: 7 })
    // mock 行数值由确定性生成器产出（seed=task+date，task id 逐轮变化）：
    // CSV 固定 60000 曝光 + mock impressions ∈ [1500, 11999]；4650 点击 + mock clicks ∈ [12, 720]
    expect(overview.data.metrics.totals.impressions).toBeGreaterThanOrEqual(61500)
    expect(overview.data.metrics.totals.impressions).toBeLessThanOrEqual(71999)
    expect(overview.data.metrics.totals.clicks).toBeGreaterThanOrEqual(4662)
    expect(overview.data.metrics.totals.clicks).toBeLessThanOrEqual(5370)
    expect(overview.data.metrics.overallCtr).toBeGreaterThan(0)
    expect(overview.data.tasks.total).toBe(2)
    expect(overview.data.tasks.byStatus.PUBLISHED).toBe(2)
    expect(overview.data.assets.referencedCount).toBeGreaterThanOrEqual(1)
    expect(overview.data.cost.jobCount).toBeGreaterThanOrEqual(0)

    // ══ S18 六维对比：creativeAngle 2 组 ctr 降序 + mock 行进维度聚合（4/3）══
    const dimRes = await page.request.get(`${BASE_URL}/api/growth/campaigns/${campaignId}/analytics/dimensions`)
    expect(dimRes.status()).toBe(200)
    const dims = (await dimRes.json()) as { data: DimensionDto[] }
    const angleDim = dims.data.find((d) => d.dimension === "creativeAngle")!
    expect(angleDim.groups).toHaveLength(2)
    expect(angleDim.groups[0]!.value).toBe(ANGLE_A)
    expect(angleDim.groups[0]!.ctr!).toBeGreaterThan(angleDim.groups[1]!.ctr!)
    expect(angleDim.groups[0]!.rows).toBe(4)
    expect(angleDim.groups[1]!.rows).toBe(3)
    expect(angleDim.groups[0]!.taskCount).toBe(1)

    // ══ S19 素材表现：单资产排名 + 双角度 possibleCauses 归因 ══
    const assetsRes = await page.request.get(`${BASE_URL}/api/growth/campaigns/${campaignId}/analytics/assets`)
    expect(assetsRes.status()).toBe(200)
    const assets = (await assetsRes.json()) as { data: AssetsDto }
    expect(assets.data.ranked).toHaveLength(1)
    expect(assets.data.ranked[0]!.assetId).toBe(M4_ASSET_ID)
    expect(assets.data.ranked[0]!.taskCount).toBe(2)
    expect(assets.data.ranked[0]!.metricRows).toBe(7)
    expect(assets.data.ranked[0]!.possibleCauses.creativeAngles).toEqual(expect.arrayContaining([ANGLE_A, ANGLE_B]))
    expect(assets.data.best?.assetId).toBe(M4_ASSET_ID)

    // ══ S20 下一轮一键创建（experiment 信号路径）══
    const nextRoundRes = await page.request.post(`${BASE_URL}/api/growth/campaigns/${campaignId}/next-round`, {
      data: { experimentId },
    })
    expect(nextRoundRes.status()).toBe(201)
    const nextRound = (await nextRoundRes.json()) as { data: NextRoundDto }
    // 复盘信号来自实验（非 overview 兜底路径）
    expect(nextRound.data.signal.source).toBe("experiment")
    expect(nextRound.data.signal.experimentId).toBe(experimentId)
    expect(nextRound.data.signal.text).toContain(ANGLE_A)
    // 下一轮战役：复制源上下文 → PLANNED（名 "· Round 2"），不自动生产
    expect(nextRound.data.nextCampaign.status).toBe("PLANNED")
    expect(nextRound.data.nextCampaign.name).toBe(`${campaignName} · Round 2`)
    // 复盘信号注入 Brief 派发（3 角度确定性；进人工确认流）
    expect(nextRound.data.briefsStatus).toBe("generated")
    expect(nextRound.data.briefs).toHaveLength(3)

    // ══ S21 RBAC 矩阵：viewer 读 200 / 写 403 ══
    const viewerOverviewRes = await viewerApi!.get(`${BASE_URL}/api/growth/campaigns/${campaignId}/analytics/overview`)
    expect(viewerOverviewRes.status()).toBe(200)
    // 403 来自 withRBAC 拦截层（RBAC_DENIED），响应结构 { success, error, message }，
    // 与业务 AppException 的 { success, code } 不同——沿用 M4 S10 惯例断言 status + error 码
    const viewerImportRes = await viewerApi!.post(`${BASE_URL}/api/growth/factory/analytics/metrics/import`, {
      data: { csvText: METRICS_CSV_HEADER },
    })
    expect(viewerImportRes.status()).toBe(403)
    const viewerImportBody = (await viewerImportRes.json()) as { success: boolean; error?: string }
    expect(viewerImportBody.success).toBe(false)
    expect(viewerImportBody.error).toBe("RBAC_DENIED")
    const viewerConcludeRes = await viewerApi!.post(`${BASE_URL}/api/growth/experiments/${experimentId}/conclude`, {
      data: {},
    })
    expect(viewerConcludeRes.status()).toBe(403)
    const viewerConcludeBody = (await viewerConcludeRes.json()) as { success: boolean; error?: string }
    expect(viewerConcludeBody.error).toBe("RBAC_DENIED")

    // ══ S22 UI /growth/insights：三 tab 复盘中心 ══
    await page.goto(`${BASE_URL}/growth/insights`)
    await expect(page.getByRole("heading", { name: "复盘中心" })).toBeVisible()

    // 战役切换到 M5 战役（默认选中列表首个，需显式切换）
    const campaignSelect = page.locator("select").first()
    await campaignSelect.selectOption(campaignId)

    // 看板 KPI：归因链 7/7 + 六维对比渲染
    await expect(page.getByText("归因链完整")).toBeVisible()
    await expect(page.getByText("7/7")).toBeVisible()
    await expect(page.getByText("六维归因对比")).toBeVisible()
    await page.screenshot({ path: `${SCREENSHOT_DIR}/m5-insights-board.png`, fullPage: true })

    // 指标回流 tab：CSV 列模板（11 列 chip）
    await page.getByRole("button", { name: "指标回流" }).click()
    await expect(page.getByText("CSV 列模板")).toBeVisible()
    await expect(page.getByText("publishTaskId").first()).toBeVisible()

    // 实验 tab：实验卡片终态（已结论 + 胜出变体 + decisionReason）
    await page.getByRole("button", { name: "实验", exact: true }).click()
    await expect(page.getByText("创建实验", { exact: false }).first()).toBeVisible()
    await expect(page.getByText(EXPERIMENT_HYPOTHESIS)).toBeVisible()
    await expect(page.getByText("已结论")).toBeVisible()
    await page.screenshot({ path: `${SCREENSHOT_DIR}/m5-insights-experiments.png`, fullPage: true })

    // reload 持久性：数据仍可复现（API 真实落库，非前端内存态）
    await page.reload()
    await expect(page.getByRole("heading", { name: "复盘中心" })).toBeVisible()
    await page.locator("select").first().selectOption(campaignId)
    await expect(page.getByText("7/7")).toBeVisible()
  })
})
