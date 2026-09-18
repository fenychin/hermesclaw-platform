/**
 * M2-A 模板契约与绑定校验 E2E（真实全链路，无 API mock）
 *
 * spec 原文（02-prompt-pack.md §5 Prompt 2 验证第 2 条）：
 *   E2E：创建/选择模板→绑定 Product 与 BrandKit→校验缺失槽位提示。
 *
 * 链路：真实登录 → POST /api/content-factory/templates（后端契约校验落库 +
 *       审计）→ publish（乐观锁）→ UI /growth/templates 选择模板卡片 →
 *       详情 Dialog 选择 Product（base-ui Select）→ 「校验槽位」→
 *       断言「未就绪 + 缺失必填槽位」报告。
 *
 * 缺失设计：seedM2ATemplateFixtures 预埋 BrandKit/Product 槽位源全空
 * （toneOfVoice/defaultLocale/cta = NULL、sellingPoints/targetUsers = []、
 * 无 declared Asset）→ 六个 auto 必填槽全部 missing；
 * optional hook 无 auto 源 → 人工补齐，不进缺失列表。
 *
 * 运行前提：
 *   - dev server 已启动且连测试库（复用 M1 长跑 server）
 *   - 测试 DB 已 prisma migrate deploy（含 M2 模板迁移）
 *   - npx playwright install chromium
 *
 * 运行：npx playwright test --project=chromium-content-factory
 */
import { test, expect } from "@playwright/test"
import {
  M2A_BRAND_NAME,
  M2A_PACK_ID,
  M2A_PRODUCT_NAME,
  cleanupContentFactoryE2EFixtures,
  closeContentFactoryE2EPool,
  loginViaNextAuth,
  seedContentFactoryE2EFixtures,
  seedM2ATemplateFixtures,
} from "./fixtures"

const BASE_URL = process.env.BASE_URL ?? "http://localhost:3000"
const SCREENSHOT_DIR = "test-results/content-factory"

// 时间戳后缀：防重跑残留数据干扰定位器（creative_templates workspaceId+code 唯一）
const ts = Date.now()
const TEMPLATE_CODE = `e2e-m2a-${ts}`
const TEMPLATE_NAME = `E2E模板M2A-${ts}`

test.describe("M2-A 模板契约与绑定校验 E2E（真实全链路）", () => {
  test.beforeAll(async () => {
    await seedContentFactoryE2EFixtures()
    await seedM2ATemplateFixtures()
  })

  test.afterAll(async () => {
    await cleanupContentFactoryE2EFixtures()
    await closeContentFactoryE2EPool()
  })

  test("创建/发布模板→UI 选择→绑定 Product→校验缺失槽位提示", async ({
    page,
  }) => {
    test.setTimeout(120_000)

    // ── 0. NextAuth 真实登录（cookie 落入 browser context）──
    await loginViaNextAuth(page)

    // ── 1. API 创建模板（真实走 createTemplateSchema 契约校验 + DB 落库 + 审计）──
    const createRes = await page.request.post(
      `${BASE_URL}/api/content-factory/templates`,
      {
        data: {
          industryPackId: M2A_PACK_ID,
          code: TEMPLATE_CODE,
          name: TEMPLATE_NAME,
          category: "ugc_video",
          objective: "E2E 验证绑定校验缺失槽位提示",
          channels: ["tiktok", "instagram"],
          aspectRatio: "9:16",
          durationSec: 30,
          contract: {
            requiredSlots: [
              { key: "product_asset", label: "产品素材" },
              { key: "product_benefit", label: "核心卖点" },
              { key: "target_audience", label: "目标人群" },
              { key: "cta", label: "行动号召" },
              { key: "brand_voice", label: "品牌语气" },
              { key: "locale", label: "输出语言" },
            ],
            optionalSlots: [{ key: "hook", label: "开头钩子" }],
            outputContract: {
              deliverables: ["video_mp4"],
              resolution: "1080p",
              subtitle: "optional",
            },
            policy: {
              copyright: {
                noReferenceReplication: true,
                notes: "E2E 版权基线",
              },
              brandPresence: { product_logo_visible: true },
              humanReviewRequired: true,
            },
          },
        },
      },
    )
    expect(createRes.status()).toBe(201)
    const created = (await createRes.json()) as {
      data: { id: string; version: number; status: string }
    }
    expect(created.data.version).toBe(1)
    expect(created.data.status).toBe("draft")

    // ── 2. 发布（draft → published；乐观锁 expectedVersion）──
    const publishRes = await page.request.post(
      `${BASE_URL}/api/content-factory/templates/${created.data.id}/publish`,
      { data: { expectedVersion: 1 } },
    )
    expect(publishRes.status()).toBe(200)
    const published = (await publishRes.json()) as {
      data: { status: string; version: number }
    }
    expect(published.data.status).toBe("published")
    expect(published.data.version).toBe(2)

    // ── 3. UI：模板库选择模板卡片 → 详情 Dialog ──
    await page.goto(`${BASE_URL}/growth/templates`)
    await page
      .locator("button")
      .filter({ hasText: TEMPLATE_NAME })
      .first()
      .click()
    const dialog = page.getByRole("dialog")
    await expect(dialog).toBeVisible()
    await expect(dialog.getByText(TEMPLATE_NAME)).toBeVisible()

    // ── 4. 绑定校验：选择 Product（base-ui Select：点 trigger → 点 item 文本，
    //       无原生 combobox role，不能用 getByRole）──
    await dialog.locator("button").filter({ hasText: "选择 Product" }).click()
    await page.getByText(M2A_PRODUCT_NAME, { exact: true }).click()
    await dialog.locator("button").filter({ hasText: "校验槽位" }).click()

    // ── 5. 断言缺失槽位提示（六个 auto 必填槽全 missing）──
    await expect(dialog.getByText(/未就绪：6 个必填槽位缺失/)).toBeVisible()
    await expect(
      dialog.getByText(
        /缺失必填槽位：product_asset、product_benefit、target_audience、cta、brand_voice、locale/,
      ),
    ).toBeVisible()
    // BrandKit 名仅出现在校验报告（validateTemplateBinding 反查 product.brandKitId 的链路证据）
    await expect(
      dialog.getByText(/BrandKit：E2E品牌M2A/),
    ).toBeVisible()
    // optional hook 无 auto 源 → 人工补齐，不进缺失列表（missingOptional 为空）
    await expect(dialog.getByText("人工补齐").first()).toBeVisible()
    await expect(
      dialog.getByText("就绪：必填槽位全部满足"),
    ).toHaveCount(0)

    await page.screenshot({
      path: `${SCREENSHOT_DIR}/m2a-binding-report.png`,
      fullPage: true,
    })
  })
})
