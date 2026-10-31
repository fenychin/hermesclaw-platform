/**
 * M2-B 战役与策略编排 E2E（真实全链路，无 API mock）
 *
 * spec 原文（02-prompt-pack.md §6 Prompt 3 验证第 2 条）：
 *   E2E：Campaign 创建 → 一键生成 3 角度简报 → 人工裁决（保留/驳回）→
 *        状态推进至 IN_PRODUCTION。
 *
 * 链路：真实登录 → POST /api/growth/campaigns（createCampaignSchema 契约校验
 *       落库 + 审计，初始 DRAFT）→ UI /growth/campaigns 打开详情 Dialog →
 *       「一键生成 3 角度」（window.confirm accept → generateBriefs → 落
 *       creative_briefs + 审计）→ 人工裁决保留 1 条（BRIEF_DECISION_REVIEW
 *       审批留痕）→「转入计划」（DRAFT→PLANNED）→「进入生产」（PLANNED→
 *       IN_PRODUCTION，生成窗口期关闭）→ GET /api/growth/campaigns/[id]
 *       复核 DB 真实状态。
 *
 * Mock/真实边界：strategy-service 默认 provider=mockStrategyProvider（P9-1
 * 接 LLM）——生成结果为确定性输出，非假实现（Prompt 2 同款显式 MVP 决策）。
 *
 * 运行前提：
 *   - dev server 已启动且连测试库（复用 M1 长跑 server）
 *   - 测试 DB 已 prisma migrate deploy（含 M2-B campaigns/creative_briefs 迁移）
 *   - npx playwright install chromium
 *
 * 运行：npx playwright test --project=chromium-content-factory m2b-campaign-strategy.spec.ts
 */
import { test, expect } from "@playwright/test"
import {
  M2A_BRAND_KIT_ID,
  M2A_PACK_ID,
  M2A_PRODUCT_ID,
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
const CAMPAIGN_NAME = `E2E战役M2B-${ts}`

test.describe("M2-B 战役与策略编排 E2E（真实全链路）", () => {
  test.beforeAll(async () => {
    await seedContentFactoryE2EFixtures()
    await seedM2ATemplateFixtures()
    await seedM2BCampaignFixtures()
  })

  test.afterAll(async () => {
    await cleanupContentFactoryE2EFixtures()
    await closeContentFactoryE2EPool()
  })

  test("创建 Campaign→生成 3 简报→保留→转入计划→进入生产", async ({
    page,
  }) => {
    test.setTimeout(120_000)

    // ── 0. NextAuth 真实登录（cookie 落入 browser context）──
    await loginViaNextAuth(page)

    // ── 1. API 创建 Campaign（真实走 createCampaignSchema 契约校验 + DB 落库 + 审计）──
    const createRes = await page.request.post(
      `${BASE_URL}/api/growth/campaigns`,
      {
        data: {
          brandKitId: M2A_BRAND_KIT_ID,
          industryPackId: M2A_PACK_ID,
          name: CAMPAIGN_NAME,
          businessGoal: "awareness",
          productIds: [M2A_PRODUCT_ID],
          targetAudience: "E2E 目标人群",
          channels: ["tiktok", "instagram"],
          locale: "zh-CN",
          budgetRange: "5000-10000 USD",
          description: "M2-B E2E 全链路验证战役",
        },
      },
    )
    expect(createRes.status()).toBe(201)
    const created = (await createRes.json()) as {
      data: { campaign: { id: string; status: string } }
    }
    expect(created.data.campaign.status).toBe("DRAFT")
    const campaignId = created.data.campaign.id

    // ── 2. UI：列表卡片 → 详情 Dialog（状态徽章「草案」）──
    await page.goto(`${BASE_URL}/growth/campaigns`)
    await page
      .locator("button")
      .filter({ hasText: CAMPAIGN_NAME })
      .first()
      .click()
    const dialog = page.getByRole("dialog")
    await expect(dialog).toBeVisible()
    const title = dialog.locator('[data-slot="dialog-title"]')
    await expect(title).toContainText(CAMPAIGN_NAME)
    await expect(title).toContainText("草案")

    // ── 3. 一键生成 3 角度（window.confirm：Playwright 默认 dismiss，
    //       必须先挂 accept handler 再点击，否则 confirm 返回 false 直接 return）──
    const generateResPromise = page.waitForResponse(
      (r) =>
        r.url().includes("/briefs/generate") &&
        r.request().method() === "POST",
    )
    page.once("dialog", (d) => void d.accept())
    await dialog
      .locator("button")
      .filter({ hasText: "一键生成 3 角度" })
      .click()
    const generateRes = await generateResPromise
    expect(generateRes.status()).toBe(200)
    // mockStrategyProvider 确定性产出 3 条 draft 简报（briefNo 1/2/3）
    await expect(dialog.getByText("#1", { exact: true })).toBeVisible()
    await expect(dialog.getByText("#2", { exact: true })).toBeVisible()
    await expect(dialog.getByText("#3", { exact: true })).toBeVisible()

    await page.screenshot({
      path: `${SCREENSHOT_DIR}/m2b-briefs-generated.png`,
      fullPage: true,
    })

    // ── 4. 人工裁决：保留 1 条（approved；走 BRIEF_DECISION_REVIEW 审批留痕）──
    await dialog.locator('button[title="保留（approved）"]').first().click()
    await expect(dialog.getByText("已保留")).toBeVisible()

    // ── 5. 状态流转 DRAFT→PLANNED（window.confirm accept）──
    page.once("dialog", (d) => void d.accept())
    await dialog
      .locator("button")
      .filter({ hasText: "转入计划" })
      .click()
    await expect(title).toContainText("已计划")

    // ── 6. 状态流转 PLANNED→IN_PRODUCTION（生成窗口期关闭）──
    page.once("dialog", (d) => void d.accept())
    await dialog
      .locator("button")
      .filter({ hasText: "进入生产" })
      .click()
    await expect(title).toContainText("生产中")
    // IN_PRODUCTION 非 GENERATABLE_STATUSES：生成按钮卸载
    await expect(dialog.getByText("一键生成 3 角度")).toHaveCount(0)

    // ── 7. API 复核 DB 真实落库状态（真实全链路证据链）──
    const verifyRes = await page.request.get(
      `${BASE_URL}/api/growth/campaigns/${campaignId}`,
    )
    expect(verifyRes.status()).toBe(200)
    const verify = (await verifyRes.json()) as {
      data: { campaign: { status: string; name: string } }
    }
    expect(verify.data.campaign.status).toBe("IN_PRODUCTION")
    expect(verify.data.campaign.name).toBe(CAMPAIGN_NAME)

    await page.screenshot({
      path: `${SCREENSHOT_DIR}/m2b-campaign-strategy.png`,
      fullPage: true,
    })
  })
})
