/**
 * P10 门面 E2E（真实全链路，无 API mock）
 *
 * spec 原文（02-prompt-pack.md §13 Prompt 10 10-2 验证）：
 *   旧链路退役后 /growth 恒渲染新首页；发起任务 → Job 推进 →
 *   产物下载全链路可验证复盘。
 *
 * 两场景：
 *   1. 恒渲染：缺省 /growth → 新首页骨架（Hero / 六预设 chips / 任务类型
 *      chips / Command Bar pills 缺省态 / 空意图 CTA 禁用 / 最近任务空态）；
 *      legacy 4-Agent 工作台占位符不再出现（P10-2 退役后无 flag 分流）
 *   2. 全链路：点「商品上新」预设 chip（意图模板 + 比例/语言联动）
 *      → 覆写意图 → 选 Campaign/Product pill（Base UI Select）→ CTA「发起生成」
 *      → role=status「任务已入队」→ 最近任务列表出现意图文本 → 4s 轮询自动推进
 *      → SUCCEEDED「产物 N」→ 详情 API 核验（inputSnapshot 定稿 campaignId/
 *        providerOptions + 回执 hashValid）→ asset 详情 → fileUrl GET 200（下载链路）
 *      → 生成队列页可见该任务 → 新首页完成态截图存证
 *
 * Mock/真实边界：无 mock。provider=deterministic-mock（真实产出落
 * media-storage + createAsset）；页面渲染为真实组件树（无 flag 分支）。
 *
 * 运行前提：
 *   - dev server 已启动且连测试库（DATABASE_URL=DATABASE_URL_TEST，复用 M1 惯例）
 *   - 测试 DB 已 prisma migrate deploy
 *   - npx playwright install chromium
 *
 * 运行：npx playwright test --project=chromium-content-factory p10-facade.spec.ts
 */
import { test, expect } from "@playwright/test"
import {
  M2A_BRAND_KIT_ID,
  M2A_PACK_ID,
  M2A_PRODUCT_ID,
  M2A_PRODUCT_NAME,
  cleanupContentFactoryE2EFixtures,
  closeContentFactoryE2EPool,
  loginViaNextAuth,
  seedContentFactoryE2EFixtures,
  seedM2ATemplateFixtures,
  seedM2BCampaignFixtures,
} from "./fixtures"

const BASE_URL = process.env.BASE_URL ?? "http://localhost:3000"
const SCREENSHOT_DIR = "test-results/content-factory"

// 时间戳后缀：防重跑残留数据干扰定位器
const ts = Date.now()
const INTENT = `E2E P10 门面 Command Bar 上新意图 ${ts}`
const CAMPAIGN_NAME = `E2E P10 门面战役 ${ts}`

const PRESET_LABELS = ["商品上新", "广告测试", "爆款改编", "创始人IP", "海外获客", "活动传播"]
const JOB_TYPE_CHIPS = ["分镜图片", "封面图", "配音", "字幕", "分镜视频", "成片合成"]

const V2_HERO = "今天要产出什么内容？"

interface GenerationJobRow {
  id: string
  status: string
  jobType: string
  outputAssetIds: string[] | null
  inputSnapshot: Record<string, unknown>
}

interface ReceiptView {
  receiptId: string
  receiptHash: string | null
  hashValid: boolean
  outcome: string
}

test.describe("P10 门面：legacy 退役后新首页全链路", () => {
  test.beforeAll(async () => {
    await seedContentFactoryE2EFixtures()
    await seedM2ATemplateFixtures()
    await seedM2BCampaignFixtures()
  })

  test.afterAll(async () => {
    await cleanupContentFactoryE2EFixtures()
    await closeContentFactoryE2EPool()
  })

  test("缺省 /growth 恒渲染新首页骨架（legacy 已退役）", async ({ page }) => {
    test.setTimeout(120_000)

    // ── 0. NextAuth 真实登录 ──
    await loginViaNextAuth(page)

    // ── 1. 缺省入口 → 恒渲染新首页（P10-2 退役后无 flag 分流）──
    await page.goto(`${BASE_URL}/growth`)
    await expect(page.getByRole("heading", { name: V2_HERO })).toBeVisible()
    await expect(page.getByPlaceholder(/输入文字或 @ 参考内容/)).toHaveCount(0)

    // 六任务预设 chips
    for (const label of PRESET_LABELS) {
      await expect(
        page
          .getByRole("group", { name: "任务预设" })
          .getByRole("button", { name: label }),
      ).toBeVisible()
    }

    // 任务类型 chips（六枚举）
    for (const label of JOB_TYPE_CHIPS) {
      await expect(
        page
          .getByRole("group", { name: "任务类型" })
          .getByRole("button", { name: label }),
      ).toBeVisible()
    }

    // Command Bar pills 缺省值（Campaign/Product/比例/语言）
    await expect(page.getByRole("combobox", { name: "选择 Campaign" })).toBeVisible()
    await expect(page.getByRole("combobox", { name: "选择产品" })).toBeVisible()
    await expect(page.getByRole("combobox", { name: "选择比例" })).toBeVisible()
    await expect(page.getByRole("combobox", { name: "选择语言" })).toBeVisible()

    // 意图为空 → CTA 禁用（空意图不可发起）
    await expect(page.getByRole("button", { name: "发起生成" })).toBeDisabled()

    // 最近任务空态
    await expect(page.locator('section[aria-label="最近任务"]')).toBeVisible()
  })

  test("Command Bar 发起 → Job 推进 → 产物下载全链路", async ({ page }) => {
    test.setTimeout(180_000)

    await loginViaNextAuth(page)

    // ── 0. 准备 Campaign（MEMBER API，供 Campaign pill 选择）──
    const createRes = await page.request.post(`${BASE_URL}/api/growth/campaigns`, {
      data: {
        brandKitId: M2A_BRAND_KIT_ID,
        industryPackId: M2A_PACK_ID,
        name: CAMPAIGN_NAME,
        businessGoal: "awareness",
        productIds: [M2A_PRODUCT_ID],
        targetAudience: "E2E P10 门面目标人群",
        channels: ["tiktok"],
        locale: "zh-CN",
        budgetRange: "5000-10000 USD",
        description: "P10-1 门面 Command Bar E2E 验证战役",
      },
    })
    expect(createRes.status()).toBe(201)
    const campaign = (
      (await createRes.json()) as { data: { campaign: { id: string } } }
    ).data.campaign

    // ── 1. 打开新首页，点「商品上新」预设 chip（意图模板 + pill 联动）──
    await page.goto(`${BASE_URL}/growth`)
    await expect(page.getByRole("heading", { name: V2_HERO })).toBeVisible()
    await page
      .getByRole("group", { name: "任务预设" })
      .getByRole("button", { name: "商品上新" })
      .click()
    const intentBox = page.getByPlaceholder(/描述本次生成意图/)
    await expect(intentBox).not.toHaveValue("")
    await page.getByRole("combobox", { name: "选择比例" }).click()
    await expect(page.getByRole("option", { name: "9:16 竖版" })).toHaveAttribute(
      "aria-selected",
      "true",
    )
    await page.keyboard.press("Escape")
    await page.getByRole("combobox", { name: "选择语言" }).click()
    await expect(page.getByRole("option", { name: "中文" })).toHaveAttribute("aria-selected", "true")
    await page.keyboard.press("Escape")

    // ── 2. 覆写为本次意图 ──
    await intentBox.fill(INTENT)

    // ── 3. 选 Campaign / Product pill（Base UI Select：点 trigger → 点 option）──
    await page.getByRole("combobox", { name: "选择 Campaign" }).click()
    await page.getByRole("option", { name: CAMPAIGN_NAME }).click()
    await page.getByRole("combobox", { name: "选择产品" }).click()
    await page.getByRole("option", { name: M2A_PRODUCT_NAME }).click()

    // ── 4. CTA 发起 → role=status「任务已入队」──
    await page.getByRole("button", { name: "发起生成" }).click()
    await expect(page.locator('[role="status"]')).toContainText("任务已入队", {
      timeout: 30_000,
    })

    // ── 5. 最近任务列表出现意图文本（promptOf 从 inputSnapshot 取出）──
    const recentSection = page.locator('section[aria-label="最近任务"]')
    await expect(recentSection).toContainText(INTENT)

    // ── 6. 4s 轮询自动推进：SUCCEEDED 徽标 +「产物 N」（R1 前端只订阅不编排）──
    await expect(recentSection).toContainText(/产物 \d+/, { timeout: 90_000 })

    // ── 7. 详情 API 核验：inputSnapshot 定稿（pills 上下文随快照落库）+ 回执链 ──
    const listRes = await page.request.get(`${BASE_URL}/api/growth/generation-jobs?limit=20`)
    expect(listRes.status()).toBe(200)
    const jobs = ((await listRes.json()) as { data: { jobs: GenerationJobRow[] } }).data.jobs
    const target = jobs.find(
      (job) =>
        job.inputSnapshot &&
        typeof job.inputSnapshot === "object" &&
        (job.inputSnapshot as Record<string, unknown>).prompt === INTENT,
    )
    expect(target).toBeDefined()
    expect(target!.jobType).toBe("video")
    expect(target!.status).toBe("SUCCEEDED")

    const detailRes = await page.request.get(
      `${BASE_URL}/api/growth/generation-jobs/${target!.id}`,
    )
    expect(detailRes.status()).toBe(200)
    const detail = (
      (await detailRes.json()) as {
        data: { job: GenerationJobRow; receipts: ReceiptView[] }
      }
    ).data
    expect(detail.job.inputSnapshot).toMatchObject({
      jobType: "video",
      campaignId: campaign.id,
      providerOptions: { aspect: "9:16", locale: "zh", productId: M2A_PRODUCT_ID },
    })
    expect(detail.receipts.length).toBeGreaterThanOrEqual(1)
    expect(detail.receipts.every((r) => r.hashValid)).toBe(true)
    const outputAssetIds = detail.job.outputAssetIds ?? []
    expect(outputAssetIds.length).toBeGreaterThan(0)

    // ── 8. 产物下载链路：asset 详情 → fileUrl 溯源 → 权限化下载端点 GET 200 ──
    // （不走 /uploads/ 静态路径：prod 静态服务只 serve build 时已存在的 public 文件）
    const assetRes = await page.request.get(
      `${BASE_URL}/api/content-factory/assets/${outputAssetIds[0]}`,
    )
    expect(assetRes.status()).toBe(200)
    const asset = (
      (await assetRes.json()) as { data: { fileUrl: string | null; fileName: string } }
    ).data
    expect(asset.fileUrl).toBeTruthy()
    const fileRes = await page.request.get(
      `${BASE_URL}/api/content-factory/assets/${outputAssetIds[0]}/file`,
    )
    expect(fileRes.status()).toBe(200)

    // ── 9. 生成队列页可见该任务（列表行以短 id 展示，旧入口并存 R1 队列页继续可用）──
    await page.goto(`${BASE_URL}/growth/generation-jobs`)
    await expect(page.getByText(`#${target!.id.slice(-8)}`)).toBeVisible()

    // ── 截图存证（新首页完成态）──
    await page.goto(`${BASE_URL}/growth`)
    await expect(page.getByRole("heading", { name: V2_HERO })).toBeVisible()
    await page.screenshot({ path: `${SCREENSHOT_DIR}/p10-facade.png`, fullPage: true })
  })
})
