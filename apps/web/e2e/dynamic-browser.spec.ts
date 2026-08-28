/**
 * Dynamic Browser Playwright UI E2E（Phase 5.5）
 *
 * 用户路径：
 *   1. 打开【新对话】页面
 *   2. 点击输入框左侧 [+] 按钮 → 弹出菜单
 *   3. 点击"动态浏览器"菜单项
 *   4. 验证右栏 LiveBrowserPanel 出现 + <img> 元素 src 指向 viewer URL
 *   5. （可选）点击"停止接管" → 面板关闭 + 调 DELETE
 *
 * 真实链路（浏览器 → fetch → API → 渲染器 → DOM）：
 *   - 真实 /workspace/chat 页面加载
 *   - 真实 + 菜单弹出
 *   - 真实点击"动态浏览器"
 *   - 真实调 /api/browser/profiles/[id]/session（page.route mock 响应）
 *   - 真实调 /api/browser/proxy/preview（page.route mock 响应 PNG）
 *   - 真实 <img> src 属性读取
 *
 * 4 条用例：
 *   A. 入口可见性（+ 菜单含「动态浏览器」）
 *   B. 打开面板（点击后右栏出现）
 *   C. iframe 渲染（<img> src 指向 viewer URL）
 *   D. 停止接管（DELETE + 面板关闭）
 *
 * 运行前提（与 projection E2E 一致）：
 *   - dev server 已启动：DEV_BYPASS_AUTH=true NODE_ENV=development pnpm dev
 *   - 测试 DB：pnpm exec prisma db push
 *   - chromium 已装：pnpm --filter web exec playwright install chromium
 */

import { test, expect, type Page, type Response } from "@playwright/test"
import {
  seedBrowserE2EFixtures,
  cleanupBrowserE2EFixtures,
  setupWorkspaceHeader,
  installBrowserApiMocks,
  closeBrowserE2EPool,
  MOCK_SESSION_ID,
  MOCK_PROFILE_ID,
} from "./fixtures/browser-e2e-fixtures"

const SCREENSHOT_DIR = "test-results/dynamic-browser"
const BASE_URL = process.env.BASE_URL ?? "http://localhost:3000"

/** 截屏 */
async function screenshot(page: Page, name: string) {
  await page.screenshot({
    path: `${SCREENSHOT_DIR}/${name}.png`,
    fullPage: true,
  })
}

/** 等到 LiveBrowserPanel 出现 */
async function waitForPanel(page: Page) {
  await page.getByTestId("live-browser-panel").waitFor({ state: "visible", timeout: 10_000 })
}

// ============================================================
// Test Suite
// ============================================================

test.describe("动态浏览器 E2E", () => {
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
    await page.goto(`${BASE_URL}/workspace/chat`)
    // 等 + 按钮渲染
    await page.getByTestId("add-menu-btn").waitFor({ state: "visible", timeout: 15_000 })
  })

  // ==========================================================================
  // A. 入口可见性
  // ==========================================================================

  test("A. 点击 + → 弹出菜单含「动态浏览器」", async ({ page }) => {
    await page.getByTestId("add-menu-btn").click()
    // 等菜单项出现
    const dynamicBrowserItem = page.getByTestId("add-menu-dynamic-browser")
    await dynamicBrowserItem.waitFor({ state: "visible", timeout: 5_000 })

    // 菜单项可见 + 文本正确
    await expect(dynamicBrowserItem).toBeVisible()
    await expect(dynamicBrowserItem).toContainText("动态浏览器")

    await screenshot(page, "A-menu-visible")
  })

  // ==========================================================================
  // B. 打开面板
  // ==========================================================================

  test("B. 点击「动态浏览器」→ 右栏出现 LiveBrowserPanel", async ({ page }) => {
    // 拦截 POST /api/browser/profiles/[id]/session 用于断言
    const sessionResponsePromise = page.waitForResponse(
      (resp) =>
        resp.url().includes("/api/browser/profiles/") &&
        resp.url().endsWith("/session"),
      { timeout: 10_000 },
    )

    await page.getByTestId("add-menu-btn").click()
    await page.getByTestId("add-menu-dynamic-browser").click()

    // 等 session POST 响应
    const sessionResponse = await sessionResponsePromise
    expect(sessionResponse.status()).toBe(200)

    // 等右栏出现
    await waitForPanel(page)

    // 头部有"实时浏览器"标题
    await expect(page.getByTestId("live-browser-panel")).toContainText("实时浏览器")

    // 头部有 sessionId 短码
    await expect(page.getByTestId("live-browser-panel")).toContainText(MOCK_SESSION_ID.slice(0, 12))

    // 头部有"已用你的账户登录"徽标（cookiesInjected=true）
    await expect(page.getByTestId("live-browser-cookies-badge")).toBeVisible()

    await screenshot(page, "B-panel-open")
  })

  // ==========================================================================
  // C. iframe 渲染（实际是 <img>，Phase 1 已确认）
  // ==========================================================================

  test("C. LiveBrowserPanel 内 <img> src 指向 viewer URL", async ({ page }) => {
    await page.getByTestId("add-menu-btn").click()
    await page.getByTestId("add-menu-dynamic-browser").click()
    await waitForPanel(page)

    // 等 <img> 渲染（frame 轮询 1s 一次，1.5s 后稳定）
    const frame = page.getByTestId("live-browser-frame")
    await frame.waitFor({ state: "visible", timeout: 5_000 })

    const src = await frame.getAttribute("src")
    expect(src).not.toBeNull()
    // src 应包含 preview 端点 + mock sessionId + 时间戳缓存破坏参数
    expect(src).toContain(`/api/browser/proxy/preview`)
    expect(src).toContain(`sessionId=${MOCK_SESSION_ID}`)
    expect(src).toMatch(/[?&]t=\d+/)

    // 等 <img> 真的加载完（onLoad 触发；page.route mock 立即返回）
    await frame.evaluate(
      (img) => new Promise<void>((resolve) => {
        if ((img as HTMLImageElement).complete) resolve()
        else img.addEventListener("load", () => resolve(), { once: true })
        img.addEventListener("error", () => resolve(), { once: true })
      }),
    )

    await screenshot(page, "C-frame-render")
  })

  // ==========================================================================
  // D. 停止接管
  // ==========================================================================

  test("D. 点击「停止接管」→ 调 DELETE + 面板关闭", async ({ page }) => {
    // 拦截 DELETE 用于断言
    const deleteResponsePromise = page.waitForResponse(
      (resp) =>
        resp.url().includes(`/api/browser/sessions/`) &&
        resp.request().method() === "DELETE",
      { timeout: 10_000 },
    )

    await page.getByTestId("add-menu-btn").click()
    await page.getByTestId("add-menu-dynamic-browser").click()
    await waitForPanel(page)

    // 等 panel 内"停止接管"按钮渲染
    const stopButton = page.getByRole("button", { name: "停止接管" })
    await stopButton.waitFor({ state: "visible", timeout: 5_000 })
    await stopButton.click()

    // 等 DELETE 响应
    const deleteResponse = await deleteResponsePromise
    expect(deleteResponse.status()).toBe(200)

    // 面板应消失（zustand store closeViewer → isOpen=false → 不渲染）
    await expect(page.getByTestId("live-browser-panel")).not.toBeVisible({ timeout: 5_000 })

    await screenshot(page, "D-after-stop")
  })

  // ==========================================================================
  // E. 创建配置文件入口（hover 展开子菜单 → 点击跳转浏览器画像设置页）
  // ==========================================================================

  test("E. hover「动态浏览器」→ 子菜单含 active 画像 + 点击「创建配置文件」跳转", async ({ page }) => {
    await page.getByTestId("add-menu-btn").click()
    const dynamicBrowserItem = page.getByTestId("add-menu-dynamic-browser")
    await dynamicBrowserItem.waitFor({ state: "visible", timeout: 5_000 })

    // hover 展开浏览器子菜单
    await dynamicBrowserItem.hover()
    const createButton = page.getByTestId("add-menu-create-browser-profile")
    await createButton.waitFor({ state: "visible", timeout: 5_000 })

    // 子菜单应同时展示 active 画像
    await expect(page.getByTestId(`add-menu-browser-profile-${MOCK_PROFILE_ID}`)).toBeVisible()
    await expect(page.getByTestId("add-menu-browser-profile-list")).toContainText("E2E Test Profile")

    await screenshot(page, "E-browser-submenu")

    // 点击创建配置文件 → 跳转 settings 页
    await createButton.click()
    await expect(page).toHaveURL(/\/settings\/system\?section=browser-profiles/, {
      timeout: 10_000,
    })

    // 设置页渲染浏览器画像表单
    await expect(page.getByText("浏览器画像", { exact: true })).toBeVisible()
    await expect(page.getByTestId("browser-profile-create-btn")).toBeVisible()

    await screenshot(page, "E-settings-page")
  })
})