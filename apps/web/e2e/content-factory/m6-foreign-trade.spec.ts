/**
 * M6 外贸行业工作流 E2E（实跑 production server）
 *
 * 被测面（Prompt 8 · 外贸终验：注入② locale 贯通 / 注入③ e2e 入 CI 的本地实证）：
 * - S1  beforeAll 六连 seed（基础/M2A/M2B/M4/M5/M6）+ 三身份（requester page 登录 /
 *       approver 独立 context / viewer 独立 context，Origin 头过 P1-6 CSRF）
 * - S2  数据层自检（getM6Pool pg 直查）：industry_packs targetIndustry='foreign-trade' /
 *       brand_kits multiLanguageRules（en-US ×2 + zh-CN ×1）/ creative_templates
 *       policy.compliance.prohibitedFabrications 五禁逐字 / products 实测口径卖点
 * - S3  种子幂等二跑：seedM6ForeignTradeFixtures 重跑 → 五表行数不变（ON CONFLICT
 *       DO UPDATE 语义，无重复行；CI 可重复执行的前提）
 * - S4  campaigns POST（M6 三件套，locale=en-US，businessGoal=lead_generation）→ 201 DRAFT
 * - S5  模板库五禁可见：GET /api/content-factory/templates?packId=M6 → 命中 M6 模板
 *       且 policy.compliance.prohibitedFabrications 与种子常量逐字一致
 * - S6  briefs/generate {templateId: M6} → 3 角度确定性顺序 + templateId 回填 brief
 * - S7  批准 brief[0] → transition PLANNED→IN_PRODUCTION
 * - S8  生成脚本（显式 templateId；language 不传 → 从 campaign.locale="en-US" 贯通）
 *       → 3 镜 [4,22,4] + 每镜 generationPrompt 含 language_rule: en-US 两条逐字
 *       （注入② 编译留证）+ 不含 zh-CN 行（pickBrandKitLanguageRules 按 locale 精确选取）
 *       + tone_of_voice/brand/selling_point 注入 + script.language="en-US" + templateId 回填
 * - S9  审批链（不 PUT 覆盖 storyboard，保 language_rule 编译原文）：逐镜批准 →
 *       approval 201（acp-script-{id}）→ decision approved → generatable:true →
 *       GET 复核 approved 且 generationPrompt 仍含 language_rule（审批链不破坏编译产物）
 * - S10 发布链（M6 BrandKit 发布门禁三必填齐备）：publishing 201 DRAFT（挂 campaignId+
 *       scriptId+M6 BrandKit+M4 declared 素材）→ 异人审批 → mock-publish → PUBLISHED
 * - S11 CSV 导入 1 行控数 → imported:1 → overview 归因链 chainComplete 1/1
 *       （campaign→brief→template + task→script + task→assets 五环完整）
 * - S12 RBAC 矩阵：viewer 读 overview 200 / 写 import 403 RBAC_DENIED
 * - S13 UI 探针截图（/growth/campaigns 会话健康存证）
 *
 * 运行方式（与 M3-A/M4/M5 同）：BASE_URL=http://localhost:3010 npx playwright test
 *   --project=chromium-content-factory m6-foreign-trade.spec.ts
 */
import { expect, request as pwRequest, test, type APIRequestContext } from "@playwright/test"
import {
  E2E_APPROVER_EMAIL,
  E2E_APPROVER_PASSWORD,
  E2E_VIEWER_EMAIL,
  E2E_VIEWER_PASSWORD,
  M4_ASSET_ID,
  M6_BRAND_KIT_ID,
  M6_BRAND_NAME,
  M6_FIVE_PROHIBITIONS,
  M6_LANGUAGE_RULES,
  M6_PACK_CODE,
  M6_PACK_ID,
  M6_PRODUCT_ID,
  M6_TEMPLATE_ID,
  TEST_WORKSPACE_ID,
  cleanupContentFactoryE2EFixtures,
  closeContentFactoryE2EPool,
  getM6Pool,
  loginViaNextAuth,
  loginViaNextAuthAs,
  seedContentFactoryE2EFixtures,
  seedM2ATemplateFixtures,
  seedM2BCampaignFixtures,
  seedM4PublishFixtures,
  seedM5AnalyticsFixtures,
  seedM6ForeignTradeFixtures,
} from "./fixtures"

const BASE_URL = process.env.BASE_URL ?? "http://localhost:3000"
const SCREENSHOT_DIR = "test-results/content-factory"

// ── 响应 DTO（宽松面：只取断言所需字段，与 M5 spec 同模式）──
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
  language?: string
  templateId?: string | null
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
interface TemplateRowDto {
  id: string
  code: string
  name: string
  status: string
  policy: {
    compliance?: {
      prohibitedFabrications?: string[]
      notes?: string
    }
  } | null
}
interface ImportResultDto {
  totalRows: number
  imported: number
  overwritten: number
  failed: number
  errors: { row: number; code: string; message: string }[]
}
interface OverviewDto {
  campaign: { id: string; name: string; status: string }
  tasks: { total: number; byStatus: Record<string, number> }
  metrics: {
    rows: number
    attributionChainComplete: { complete: number; total: number }
  }
}

type TaskBody = { data: { task: TaskDto } }
type CheckpointBody = { data: { task: TaskDto; checkpoint: CheckpointDto } }

// CSV 控数（11 列固定顺序，首行表头；与 M5 同列序）
const METRICS_CSV_HEADER =
  "publishTaskId,metricDate,impressions,views,watch3sRate,completionRate,clicks,engagements,leads,conversions,revenue"
const METRIC_DATE = "2026-09-16"
const CAMPAIGN_NAME_PREFIX = "E2E M6 外贸获客战役"

test.describe("M6 外贸行业工作流（真实全链路）", () => {
  const ts = Date.now()
  const campaignName = `${CAMPAIGN_NAME_PREFIX} ${ts}`
  let approverApi: APIRequestContext | undefined
  let viewerApi: APIRequestContext | undefined

  test.beforeAll(async () => {
    // 六连 seed：M4 提供 declared 素材（asset-license 门禁），M6 提供外贸语义四件套
    await seedContentFactoryE2EFixtures()
    await seedM2ATemplateFixtures()
    await seedM2BCampaignFixtures()
    await seedM4PublishFixtures()
    await seedM5AnalyticsFixtures()
    await seedM6ForeignTradeFixtures()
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

  test("外贸种子→locale 贯通生成→审批→发布→归因→RBAC 全链路", async ({ page }) => {
    test.setTimeout(420_000)
    await loginViaNextAuth(page)

    // ══ S2 数据层自检（pg 直查 E2E 库，M6 种子四表形态）══
    {
      const client = await getM6Pool().connect()
      try {
        const pack = await client.query(
          `SELECT code, name, "targetIndustry", status FROM "industry_packs" WHERE id = $1`,
          [M6_PACK_ID],
        )
        expect(pack.rows).toHaveLength(1)
        expect(pack.rows[0]!.code).toBe(M6_PACK_CODE)
        expect(pack.rows[0]!.targetIndustry).toBe("foreign-trade")
        expect(pack.rows[0]!.status).toBe("active")

        const brandKit = await client.query(
          `SELECT name, "multiLanguageRules", "logoUrl", "toneOfVoice", "targetMarkets", "complianceNotes" FROM "brand_kits" WHERE id = $1`,
          [M6_BRAND_KIT_ID],
        )
        expect(brandKit.rows).toHaveLength(1)
        const rules = brandKit.rows[0]!.multiLanguageRules as Record<string, string[]>
        expect(rules["en-US"]).toEqual([...M6_LANGUAGE_RULES["en-US"]])
        expect(rules["zh-CN"]).toEqual([...M6_LANGUAGE_RULES["zh-CN"]])
        // 发布门禁三必填齐备（publish gate brand-info 门禁前提）
        expect(brandKit.rows[0]!.logoUrl).toBeTruthy()
        expect(brandKit.rows[0]!.toneOfVoice).toBe("professional")
        expect(brandKit.rows[0]!.targetMarkets).toEqual(["US", "DE"])

        const product = await client.query(
          `SELECT name, "sellingPoints" FROM "products" WHERE id = $1`,
          [M6_PRODUCT_ID],
        )
        expect(product.rows).toHaveLength(1)
        // 实测口径卖点（五禁红线外表述）
        expect(product.rows[0]!.sellingPoints).toHaveLength(2)
        expect(product.rows[0]!.sellingPoints[0]).toContain("实测")

        const template = await client.query(
          `SELECT status, policy FROM "creative_templates" WHERE id = $1`,
          [M6_TEMPLATE_ID],
        )
        expect(template.rows).toHaveLength(1)
        expect(template.rows[0]!.status).toBe("published")
        const policy = template.rows[0]!.policy as TemplateRowDto["policy"]
        expect(policy?.compliance?.prohibitedFabrications).toEqual([...M6_FIVE_PROHIBITIONS])
      } finally {
        client.release()
      }
    }

    // ══ S3 种子幂等二跑：五表行数不变（CI 可重复执行前提）══
    {
      await seedM6ForeignTradeFixtures()
      const client = await getM6Pool().connect()
      try {
        const counts = await client.query(
          `SELECT
             (SELECT COUNT(*)::int FROM "industry_packs" WHERE id = $1) AS "packs",
             (SELECT COUNT(*)::int FROM "IndustryPackInstallation" WHERE "packId" = $1 AND "workspaceId" = $2) AS "installations",
             (SELECT COUNT(*)::int FROM "brand_kits" WHERE id = $3) AS "brandKits",
             (SELECT COUNT(*)::int FROM "products" WHERE id = $4) AS "products",
             (SELECT COUNT(*)::int FROM "creative_templates" WHERE id = $5) AS "templates"`,
          [M6_PACK_ID, TEST_WORKSPACE_ID, M6_BRAND_KIT_ID, M6_PRODUCT_ID, M6_TEMPLATE_ID],
        )
        const row = counts.rows[0]!
        expect(row.packs).toBe(1)
        expect(row.installations).toBe(1)
        expect(row.brandKits).toBe(1)
        expect(row.products).toBe(1)
        expect(row.templates).toBe(1)
      } finally {
        client.release()
      }
    }

    // ══ S4 创建战役（M6 三件套；locale=en-US 驱动语言贯通；businessGoal=lead_generation）══
    const createRes = await page.request.post(`${BASE_URL}/api/growth/campaigns`, {
      data: {
        brandKitId: M6_BRAND_KIT_ID,
        industryPackId: M6_PACK_ID,
        name: campaignName,
        businessGoal: "lead_generation",
        productIds: [M6_PRODUCT_ID],
        targetAudience: "北美工业采购工程师 / 欧洲工厂设备维护负责人",
        channels: ["linkedin", "youtube"],
        locale: "en-US",
        budgetRange: "8000-15000 USD",
        description: "M6 外贸行业工作流 E2E 验证战役（气动蝶阀获客）",
      },
    })
    expect(createRes.status()).toBe(201)
    const created = (await createRes.json()) as { data: { campaign: { id: string; status: string } } }
    expect(created.data.campaign.status).toBe("DRAFT")
    const campaignId = created.data.campaign.id

    // ══ S5 模板库五禁可见（GET /api/content-factory/templates?packId=M6）══
    const tplRes = await page.request.get(
      `${BASE_URL}/api/content-factory/templates?packId=${M6_PACK_ID}&status=published`,
    )
    expect(tplRes.status()).toBe(200)
    const tplRows = (await tplRes.json()) as { data: TemplateRowDto[] }
    const m6Template = tplRows.data.find((t) => t.id === M6_TEMPLATE_ID)
    expect(m6Template).toBeTruthy()
    expect(m6Template!.status).toBe("published")
    expect(m6Template!.policy?.compliance?.prohibitedFabrications).toEqual([...M6_FIVE_PROHIBITIONS])
    expect(m6Template!.policy?.compliance?.notes).toContain("五禁清单")

    // ══ S6 一键生成 3 角度简报（显式 templateId=M6 模板）══
    const generateRes = await page.request.post(`${BASE_URL}/api/growth/campaigns/${campaignId}/briefs/generate`, {
      data: { templateId: M6_TEMPLATE_ID },
    })
    expect(generateRes.status()).toBe(200)
    const generated = (await generateRes.json()) as { data: { result: { status: string; briefs: BriefDto[] } } }
    expect(generated.data.result.status).toBe("generated")
    const briefs = generated.data.result.briefs
    expect(briefs).toHaveLength(3)
    expect(briefs[0]!.creativeAngle).toBe("痛点直击")
    expect(briefs[1]!.creativeAngle).toBe("场景演示")
    expect(briefs[2]!.creativeAngle).toBe("信任背书")
    // M6 模板回填 brief（策略产物 → 模板归因环）
    expect(briefs[0]!.templateId).toBe(M6_TEMPLATE_ID)

    // ══ S7 批准简报 → 流转 PLANNED→IN_PRODUCTION ══
    const decisionRes = await page.request.post(`${BASE_URL}/api/growth/briefs/${briefs[0]!.id}/decision`, {
      data: { decision: "approved", reason: "E2E M6 保留简报（痛点直击）" },
    })
    expect(decisionRes.status()).toBe(200)
    for (const toStatus of ["PLANNED", "IN_PRODUCTION"]) {
      const transitionRes = await page.request.post(`${BASE_URL}/api/growth/campaigns/${campaignId}/transition`, {
        data: { toStatus },
      })
      expect(transitionRes.status()).toBe(200)
      const transitioned = (await transitionRes.json()) as { data: { campaign: { status: string } } }
      expect(transitioned.data.campaign.status).toBe(toStatus)
    }

    // ══ S8 生成脚本：locale 贯通（不传 language → campaign.locale="en-US"）══
    // 显式传 templateId（服务层不回填 brief.templateId）→ mockPromptCompiler 编译 generationPrompt
    const createScriptRes = await page.request.post(`${BASE_URL}/api/growth/scripts`, {
      data: { briefId: briefs[0]!.id, targetDurationSec: 30, templateId: M6_TEMPLATE_ID },
    })
    expect(createScriptRes.status()).toBe(200)
    const createdScript = (await createScriptRes.json()) as { data: { result: { script: ScriptPayload } } }
    const script = createdScript.data.result.script
    expect(script.status).toBe("draft")
    expect(script.language).toBe("en-US")
    expect(script.templateId).toBe(M6_TEMPLATE_ID)
    // mock provider 确定性三镜 [4,22,4]
    expect(script.storyboard).toHaveLength(3)
    expect(script.storyboard.map((s) => s.durationSec)).toEqual([4, 22, 4])

    // 注入②核心断言：每镜 generationPrompt 含 en-US 语言规则逐字（language_rule: 行）
    for (const row of script.storyboard) {
      const prompt = row.generationPrompt ?? ""
      expect(prompt.length).toBeGreaterThan(0)
      expect(prompt).toContain(`language_rule: ${M6_LANGUAGE_RULES["en-US"][0]}`)
      expect(prompt).toContain(`language_rule: ${M6_LANGUAGE_RULES["en-US"][1]}`)
      // 按 locale 精确选取：zh-CN 规则不得混入
      expect(prompt).not.toContain(M6_LANGUAGE_RULES["zh-CN"][0]!)
      // 品牌上下文注入
      expect(prompt).toContain(`brand: ${M6_BRAND_NAME}`)
      expect(prompt).toContain("tone_of_voice: professional")
      // 实测口径卖点注入（brand context 层）
      expect(prompt).toContain("selling_point: 0.2 秒快速切断")
    }

    // ══ S9 审批链（不 PUT 覆盖，保 language_rule 编译原文）══
    // 逐镜批准（decideShot 仅限 draft 态）
    for (const row of script.storyboard) {
      const shotRes = await page.request.post(
        `${BASE_URL}/api/growth/scripts/${script.id}/shots/${row.shotId}/decision`,
        { data: { decision: "approved", reason: "E2E M6 批准镜头" } },
      )
      expect(shotRes.status()).toBe(200)
    }
    // 整体审批点（201；acp-script-{id}）
    const approvalRes = await page.request.post(`${BASE_URL}/api/growth/scripts/${script.id}/approval`)
    expect(approvalRes.status()).toBe(201)
    const approval = (await approvalRes.json()) as { data: { checkpoint: CheckpointDto } }
    expect(approval.data.checkpoint.checkpointId).toBe(`acp-script-${script.id}`)
    // 整体裁决 approved（ensure-then-decide）
    const decideRes = await page.request.post(`${BASE_URL}/api/growth/scripts/${script.id}/decision`, {
      data: { decision: "approved", reason: "E2E M6 整体批准" },
    })
    expect(decideRes.status()).toBe(200)
    // 复核终态 + language_rule 留证未破坏 + 可生产探针
    const getRes = await page.request.get(`${BASE_URL}/api/growth/scripts/${script.id}`)
    expect(getRes.status()).toBe(200)
    const got = (await getRes.json()) as { data: { script: ScriptPayload } }
    expect(got.data.script.status).toBe("approved")
    expect(got.data.script.storyboard[0]!.generationPrompt).toContain(
      `language_rule: ${M6_LANGUAGE_RULES["en-US"][0]}`,
    )
    const probeRes = await page.request.get(`${BASE_URL}/api/growth/scripts/${script.id}/generatability`)
    expect(probeRes.status()).toBe(200)
    const probe = (await probeRes.json()) as { data: { generatable: boolean; blockers: unknown[] } }
    expect(probe.data.generatable).toBe(true)
    expect(probe.data.blockers).toEqual([])

    // ══ S10 发布链（M6 BrandKit 三门禁齐备 + M4 declared 素材过 license 门禁）══
    const createTaskRes = await page.request.post(`${BASE_URL}/api/growth/publishing`, {
      data: {
        title: `E2E M6 发布（痛点直击）${ts}`,
        caption: "E2E M6 外贸发布验证文案，实测口径表述，不含禁用词",
        hashtags: ["#e2e", "#m6", "#export"],
        channel: "mock",
        campaignId,
        scriptId: script.id,
        brandKitId: M6_BRAND_KIT_ID,
        contentAssetIds: [M4_ASSET_ID],
      },
    })
    expect(createTaskRes.status()).toBe(201)
    const task = ((await createTaskRes.json()) as TaskBody).data.task
    expect(task.status).toBe("DRAFT")

    // 发起审批（版本化审批点 acp-publish-{id}-r1）
    const taskApprovalRes = await page.request.post(`${BASE_URL}/api/growth/publishing/${task.id}/approval`, { data: {} })
    expect(taskApprovalRes.status()).toBe(201)
    const taskCheckpoint = ((await taskApprovalRes.json()) as CheckpointBody).data.checkpoint
    expect(taskCheckpoint.checkpointId).toBe(`acp-publish-${task.id}-r1`)

    // 异人审批（approver 独立身份；PUBLISH_REVIEW 强制异人）
    const approveRes = await approverApi!.post(`${BASE_URL}/api/approvals/${taskCheckpoint.checkpointId}/decide`, {
      data: { decision: "approved", comment: "E2E M6 异人审批通过", confirm: true },
    })
    expect(approveRes.status()).toBe(200)

    // mock-publish success → PUBLISHED
    const pubRes = await page.request.post(`${BASE_URL}/api/growth/publishing/${task.id}/mock-publish`, {
      data: { outcome: "success" },
    })
    expect(pubRes.status()).toBe(200)
    const published = ((await pubRes.json()) as TaskBody).data.task
    expect(published.status).toBe("PUBLISHED")
    expect(published.externalReference?.provider).toBe("MockPublisher")

    // ══ S11 CSV 导入 1 行 → 归因链 chainComplete 1/1 ══
    const csvText = [
      METRICS_CSV_HEADER,
      `${published.id},${METRIC_DATE},12000,9000,0.50,0.30,600,400,18,8,450.00`,
    ].join("\n")
    const importRes = await page.request.post(`${BASE_URL}/api/growth/factory/analytics/metrics/import`, {
      data: { csvText },
    })
    expect(importRes.status()).toBe(200)
    const importResult = (await importRes.json()) as { data: ImportResultDto }
    expect(importResult.data).toMatchObject({ totalRows: 1, imported: 1, overwritten: 0, failed: 0 })
    expect(importResult.data.errors).toEqual([])

    const overviewRes = await page.request.get(`${BASE_URL}/api/growth/campaigns/${campaignId}/analytics/overview`)
    expect(overviewRes.status()).toBe(200)
    const overview = (await overviewRes.json()) as { data: OverviewDto }
    expect(overview.data.campaign.id).toBe(campaignId)
    expect(overview.data.metrics.rows).toBe(1)
    // 五环归因链完整（campaign→brief→template + task→script + task→assets）
    expect(overview.data.metrics.attributionChainComplete).toEqual({ complete: 1, total: 1 })
    expect(overview.data.tasks.total).toBe(1)
    expect(overview.data.tasks.byStatus.PUBLISHED).toBe(1)

    // ══ S12 RBAC 矩阵：viewer 读 200 / 写 403（M6 战役上下文）══
    const viewerOverviewRes = await viewerApi!.get(`${BASE_URL}/api/growth/campaigns/${campaignId}/analytics/overview`)
    expect(viewerOverviewRes.status()).toBe(200)
    // 403 来自 withRBAC 拦截层（RBAC_DENIED），与业务 AppException 的 { code } 结构不同
    const viewerImportRes = await viewerApi!.post(`${BASE_URL}/api/growth/factory/analytics/metrics/import`, {
      data: { csvText: METRICS_CSV_HEADER },
    })
    expect(viewerImportRes.status()).toBe(403)
    const viewerImportBody = (await viewerImportRes.json()) as { success: boolean; error?: string }
    expect(viewerImportBody.success).toBe(false)
    expect(viewerImportBody.error).toBe("RBAC_DENIED")

    // ══ S13 UI 探针截图（会话健康 + 全链路完成态存证）══
    await page.goto(`${BASE_URL}/growth/campaigns`)
    await page.screenshot({
      path: `${SCREENSHOT_DIR}/m6-foreign-trade.png`,
      fullPage: true,
    })
  })
})
