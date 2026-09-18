/**
 * M1 品牌上下文层 E2E（真实全链路，无 API mock）
 *
 * spec 原文（02-prompt-pack.md L233）：
 *   编写 Playwright：创建品牌→创建商品→上传/关联资产→刷新后仍可查看。
 *
 * 链路：真实浏览器 → (workspace)/layout auth() → NextAuth session →
 *       UI 操作 → /api/content-factory/* → PostgreSQL（DATABASE_URL_TEST）→
 *       刷新后从 DB 重新加载验证持久化。
 *
 * 运行前提：
 *   - dev server 已启动（pnpm dev，NODE_ENV=development）
 *   - 测试 DB 已 prisma migrate deploy（与 playwright.config.ts 加载的 DATABASE_URL_TEST 一致）
 *   - npx playwright install chromium
 *
 * 运行：npx playwright test --project=chromium-content-factory
 */
import { test, expect } from "@playwright/test"
import {
  seedContentFactoryE2EFixtures,
  cleanupContentFactoryE2EFixtures,
  closeContentFactoryE2EPool,
  loginViaNextAuth,
} from "./fixtures"

const BASE_URL = process.env.BASE_URL ?? "http://localhost:3000"
const SCREENSHOT_DIR = "test-results/content-factory"

// 时间戳后缀：防重跑残留数据干扰定位器
const ts = Date.now()
const BRAND_NAME = `E2E品牌Acme${ts}`
const PRODUCT_NAME = `E2E智能笔${ts}`
const PRODUCT_SKU = `SKU-E2E-${ts}`
const PRODUCT_PRICE = "$9.9-$19.9"
const ASSET_NAME = `e2e-demo-${ts}.mp4`

test.describe("M1 品牌上下文层 E2E（真实全链路）", () => {
  test.beforeAll(async () => {
    await seedContentFactoryE2EFixtures()
  })

  test.afterAll(async () => {
    await cleanupContentFactoryE2EFixtures()
    await closeContentFactoryE2EPool()
  })

  test("未登录访问 /growth/brand → 强制跳转 /login（页面层权限边界）", async ({
    page,
  }) => {
    await page.goto(`${BASE_URL}/growth/brand`)
    await expect(page).toHaveURL(/\/login/)
  })

  test("创建品牌→创建商品→登记素材→刷新后仍可查看", async ({ page }) => {
    test.setTimeout(120_000)

    // ── 0. NextAuth 真实登录（cookie 落入 browser context）──
    await loginViaNextAuth(page)

    // ── 1. 打开品牌 Kit 页 ──
    await page.goto(`${BASE_URL}/growth/brand`)
    await expect(page.getByRole("heading", { name: "品牌 Kit" })).toBeVisible()

    // ── 2. 创建 BrandKit ──
    await page.getByRole("button", { name: "新建 BrandKit" }).first().click()
    const bkDialog = page.getByRole("dialog", { name: "新建 BrandKit" })
    await expect(bkDialog).toBeVisible()
    await bkDialog.locator("#bk-name").fill(BRAND_NAME)
    await bkDialog.locator("#bk-desc").fill("E2E 全链路验证品牌")
    await bkDialog.getByRole("button", { name: "创建" }).click()

    const brandCard = page.locator("button").filter({ hasText: BRAND_NAME })
    await expect(brandCard).toBeVisible({ timeout: 15_000 })

    // ── 3. 打开详情 → 创建 Product（locked BrandKit）──
    await brandCard.click()
    const detailDialog = page.getByRole("dialog", { name: new RegExp(BRAND_NAME) })
    await expect(detailDialog.getByText("关联产品（Product）")).toBeVisible()

    await detailDialog.getByRole("button", { name: "新建产品" }).click()
    const pdDialog = page.getByRole("dialog", { name: "新建 Product" })
    await expect(pdDialog).toBeVisible()
    // Product 必须挂 BrandKit：从详情发起时 BrandKit 锁定为当前品牌
    await expect(pdDialog.locator("input[disabled]")).toHaveValue(BRAND_NAME)
    await pdDialog.locator("#pd-name").fill(PRODUCT_NAME)
    await pdDialog.locator("#pd-sku").fill(PRODUCT_SKU)
    await pdDialog.locator("#pd-price").fill(PRODUCT_PRICE)
    await pdDialog.getByRole("button", { name: "创建" }).click()

    const productRow = detailDialog.locator("li").filter({ hasText: PRODUCT_NAME })
    await expect(productRow).toBeVisible({ timeout: 15_000 })
    await expect(productRow).toContainText(PRODUCT_SKU)

    // ── 4. 登记素材（licenseStatus 默认 undecided → 「未声明」徽标）──
    await detailDialog.getByRole("button", { name: "登记素材" }).click()
    const asDialog = page.getByRole("dialog", { name: "登记素材" })
    await expect(asDialog).toBeVisible()
    await asDialog.locator("#as-name").fill(ASSET_NAME)
    await asDialog.locator("#as-url").fill("https://example.com/e2e-demo.mp4")
    await asDialog.getByRole("button", { name: "登记" }).click()

    const assetRow = detailDialog.locator("li").filter({ hasText: ASSET_NAME })
    await expect(assetRow).toBeVisible({ timeout: 15_000 })
    await expect(assetRow).toContainText("未声明")

    // ── 5. 刷新后持久化验证（spec 验收核心：从 DB 重新加载）──
    await page.reload()
    const brandCardAfter = page.locator("button").filter({ hasText: BRAND_NAME })
    await expect(brandCardAfter).toBeVisible({ timeout: 15_000 })
    await brandCardAfter.click()

    const detailAfter = page.getByRole("dialog", { name: new RegExp(BRAND_NAME) })
    await expect(
      detailAfter.locator("li").filter({ hasText: PRODUCT_NAME }),
    ).toBeVisible({ timeout: 15_000 })
    await expect(
      detailAfter.locator("li").filter({ hasText: ASSET_NAME }),
    ).toBeVisible({ timeout: 15_000 })

    await page.screenshot({
      path: `${SCREENSHOT_DIR}/m1-persisted.png`,
      fullPage: true,
    })
  })
})
