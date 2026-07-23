/**
 * Browser Tools E2E（Phase 5.8）
 *
 * 覆盖 list_inputs / list_clickables / input_text / click 四个工具的前端闭环：
 *   - 真实 /workspace/chat 页面 + 真实 LiveBrowserPanel
 *   - 用 page.route mock /api/agent/browser-tools/* 响应
 *   - 验证扫描 → 下拉选择 → 输入/点击的完整用户路径
 *
 * 测试用例：
 *   A. list_inputs：扫描按钮 → 下拉出现 2 个输入框 → 选择 #email
 *   B. input_text：选择 #email 后输入文本 → 验证 fetch 请求体
 *   C. list_clickables：扫描按钮 → 下拉出现 2 个可点击元素 → 选择 Sign in
 *   D. click：选择 Sign in 后点击 → 验证 fetch 请求体
 *   E. 错误降级：list_inputs 返回空数组 → 显示 toast 提示
 *   F. 人工介入模式：切换 controlMode=human → 工具仍可用（人工模式下用工具点击）
 *
 * 运行前提：
 *   - dev server 已启动：DEV_BYPASS_AUTH=true NODE_ENV=development pnpm dev
 *   - 测试 DB：pnpm exec prisma db push
 *   - chromium 已装：pnpm --filter web exec playwright install chromium
 */

import { test, expect, type Page } from "@playwright/test"
import {
  seedBrowserE2EFixtures,
  cleanupBrowserE2EFixtures,
  setupWorkspaceHeader,
  installBrowserApiMocks,
  installBrowserToolsApiMocks,
  closeBrowserE2EPool,
  MOCK_SESSION_ID,
} from "./fixtures/browser-e2e-fixtures"

const BASE_URL = process.env.BASE_URL ?? "http://localhost:3000"

/** 等到 LiveBrowserPanel 出现 */
async function waitForPanel(page: Page) {
  await page.getByTestId("live-browser-panel").waitFor({ state: "visible", timeout: 10_000 })
}

/** 打开 LiveBrowserPanel（点 + 菜单 → 动态浏览器） */
async function openLiveBrowserPanel(page: Page) {
  await page.goto(`${BASE_URL}/workspace/chat`)
  // 等 + 按钮渲染
  await page.getByTestId("add-menu-btn").waitFor({ state: "visible", timeout: 15_000 })
  await page.getByTestId("add-menu-btn").click()
  await page.getByTestId("add-menu-dynamic-browser").click()
  await waitForPanel(page)
}

/** 展开手动输入表单（点 Hand 图标按钮，aria-label="手动输入"） */
async function expandManualForm(page: Page) {
  const btn = page.getByRole("button", { name: "手动输入" })
  await btn.click({ timeout: 5_000 })
}

// ============================================================
// Test Suite
// ============================================================

test.describe("Browser Tools E2E (Phase 5.8)", () => {
  test.beforeAll(async () => {
    await seedBrowserE2EFixtures()
  })

  test.afterAll(async () => {
    await cleanupBrowserE2EFixtures()
    await closeBrowserE2EPool()
  })

  test.beforeEach(async ({ page }) => {
    await setupWorkspaceHeader(page)
    await installBrowserApiMocks(page)
    await installBrowserToolsApiMocks(page)
  })

  // ─── A. list_inputs：扫描输入框 ───
  test("A. list_inputs 扫描输入框 → 下拉出现 2 个选项", async ({ page }) => {
    await openLiveBrowserPanel(page)
    await expandManualForm(page)

    // 点"扫描"按钮（aria-label="扫描输入框"）
    const scanBtn = page.getByRole("button", { name: "扫描输入框" })
    await scanBtn.click({ timeout: 5_000 })

    // 等待下拉框出现
    const selectLocator = page.locator("select").first()
    await expect(selectLocator).toBeVisible({ timeout: 5_000 })
    // 验证下拉包含 #email 和 #password（用 allTextContents 避免 option visibility 问题）
    const text = await selectLocator.evaluate((el: HTMLSelectElement) =>
      Array.from(el.options).map((o) => o.textContent ?? "").join("|"),
    )
    expect(text).toContain("邮箱")
    expect(text).toContain("密码")
  })

  // ─── B. input_text：选择输入框并输入文本 ───
  test("B. input_text 选择 #email 后输入文本 → 验证请求体", async ({ page }) => {
    await openLiveBrowserPanel(page)
    await expandManualForm(page)

    // 先扫描
    await page.getByRole("button", { name: "扫描输入框" }).click()
    await page.locator("select").first().waitFor({ state: "visible", timeout: 5_000 })

    // 选择 #email
    await page.locator("select").first().selectOption("#email")

    // 监听 input_text 请求
    const inputTextRequest = page.waitForRequest(
      (req) => req.url().includes("/api/agent/browser-tools/input_text") && req.method() === "POST",
      { timeout: 10_000 },
    )

    // 在 value 输入框输入文本
    const valueInput = page.locator('input[placeholder="要输入的文本"]')
    await valueInput.fill("test@example.com")

    // 点"输入"提交按钮（aria-label="提交输入"）
    await page.getByRole("button", { name: "提交输入" }).click()

    const req = await inputTextRequest
    const body = req.postDataJSON()
    expect(body.sessionId).toBe(MOCK_SESSION_ID)
    expect(body.selector).toBe("#email")
    expect(body.value).toBe("test@example.com")
  })

  // ─── C. list_clickables：扫描可点击元素 ───
  test("C. list_clickables 扫描按钮/链接 → 下拉出现 Sign in", async ({ page }) => {
    await openLiveBrowserPanel(page)
    await expandManualForm(page)

    // 监听 list_clickables 请求完成
    const listClickablesResponse = page.waitForResponse(
      (resp) => resp.url().includes("/api/agent/browser-tools/list_clickables") && resp.status() === 200,
      { timeout: 10_000 },
    )

    // 点"扫描按钮"按钮（aria-label="扫描按钮/链接"）
    await page.getByRole("button", { name: "扫描按钮/链接" }).click()
    await listClickablesResponse

    // 扫描后点击元素表单的 select 出现（输入框表单未扫描，显示 input，所以只有 1 个 select）
    const clickableSelect = page.locator("select").first()
    await expect(clickableSelect).toBeVisible({ timeout: 5_000 })

    // 验证下拉包含 Sign in（用 evaluate 避免 option visibility 问题）
    const text = await clickableSelect.evaluate((el: HTMLSelectElement) =>
      Array.from(el.options).map((o) => o.textContent ?? "").join("|"),
    )
    expect(text).toContain("Sign in")
    expect(text).toContain("提交")
  })

  // ─── D. click：选择 Sign in 后点击 ───
  test("D. click 选择 Sign in 后点击 → 验证请求体", async ({ page }) => {
    await openLiveBrowserPanel(page)
    await expandManualForm(page)

    // 先扫描可点击元素
    const listClickablesResponse = page.waitForResponse(
      (resp) => resp.url().includes("/api/agent/browser-tools/list_clickables") && resp.status() === 200,
      { timeout: 10_000 },
    )
    await page.getByRole("button", { name: "扫描按钮/链接" }).click()
    await listClickablesResponse

    // 扫描后只有 1 个 select（点击元素表单）
    const clickableSelect = page.locator("select").first()
    await expect(clickableSelect).toBeVisible({ timeout: 5_000 })
    await clickableSelect.selectOption('a[href="/login"]')

    // 监听 click 请求
    const clickRequest = page.waitForRequest(
      (req) => req.url().includes("/api/agent/browser-tools/click") && req.method() === "POST",
      { timeout: 10_000 },
    )

    // 点"点击"按钮（aria-label="点击元素"）
    await page.getByRole("button", { name: "点击元素" }).click()

    const req = await clickRequest
    const body = req.postDataJSON()
    expect(body.sessionId).toBe(MOCK_SESSION_ID)
    expect(body.selector).toBe('a[href="/login"]')
  })

  // ─── E. 错误降级：list_inputs 返回空 ───
  test("E. list_inputs 返回空数组 → 显示 toast 提示", async ({ page }) => {
    // 覆盖 list_inputs mock 返回空数组
    await installBrowserToolsApiMocks(page, {
      list_inputs: { success: true, data: { ok: true, url: "https://example.com", inputs: [] } },
    })

    await openLiveBrowserPanel(page)
    await expandManualForm(page)

    // 点扫描
    await page.getByRole("button", { name: "扫描输入框" }).click()

    // 等 toast 出现（含"未发现"文字）
    const toast = page.locator('[data-sonner-toast]').filter({ hasText: "未发现" })
    await expect(toast).toBeVisible({ timeout: 5_000 })
  })

  // ─── F. list_clickables 返回空 ───
  test("F. list_clickables 返回空数组 → 显示 toast 提示", async ({ page }) => {
    await installBrowserToolsApiMocks(page, {
      list_clickables: { success: true, data: { ok: true, url: "https://example.com", clickables: [] } },
    })

    await openLiveBrowserPanel(page)
    await expandManualForm(page)

    await page.getByRole("button", { name: "扫描按钮/链接" }).click()

    const toast = page.locator('[data-sonner-toast]').filter({ hasText: "未发现" })
    await expect(toast).toBeVisible({ timeout: 5_000 })
  })
})
