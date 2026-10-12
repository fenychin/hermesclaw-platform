/**
 * 动态浏览器频闪问题 E2E 诊断测试
 *
 * 目标：
 *   1. 复现用户报告的"频闪"现象
 *   2. 量化频闪指标（src 变化次数 / loading 指示器切换次数 / img 视觉空白次数）
 *   3. 为修复提供可验证的断言基线
 *
 * 诊断维度：
 *   A. <img> src 变化频率：5 秒内应 ≤ 5 次（每秒 1 次轮询）
 *   B. "加载中" 指示器 visible/hidden 切换次数：频闪时 >5 次，修复后应为 0-1 次
 *   C. img naturalWidth 持续 >0：图片不应短暂消失（视觉空白）
 *   D. img complete 状态：不应频繁 false（加载中断）
 *   E. 网络请求堆积：preview 请求数应 ≈ 轮询次数，不应大量超发
 *
 * 运行：
 *   pnpm --filter web exec playwright test --project=chromium-dynamic-browser \
 *     e2e/dynamic-browser-flicker.spec.ts
 */

import { test, expect, type Page } from "@playwright/test"
import {
  seedBrowserE2EFixtures,
  cleanupBrowserE2EFixtures,
  setupWorkspaceHeader,
  installBrowserApiMocks,
  closeBrowserE2EPool,
  MOCK_SESSION_ID,
  MOCK_PROFILE_ID,
} from "./fixtures/browser-e2e-fixtures"

const BASE_URL = process.env.BASE_URL ?? "http://localhost:3000"
const SCREENSHOT_DIR = "test-results/dynamic-browser-flicker"

/** 监控窗口（ms）—— 5 秒足以观察 5 次轮询周期 */
const OBSERVE_WINDOW_MS = 5_000

/** 等到 LiveBrowserPanel 出现 */
async function waitForPanel(page: Page) {
  await page.getByTestId("live-browser-panel").waitFor({ state: "visible", timeout: 10_000 })
}

/**
 * 在浏览器侧注入频闪监控脚本。
 *
 * 监控指标：
 * - imgSrcChanges：<img> src 属性变化次数
 * - loadingIndicatorToggles：右上角"加载中"指示器 visible↔hidden 切换次数
 * - imgInvisibleCount：img naturalWidth=0 或 offsetParent=null 的采样次数（视觉空白）
 * - imgCompleteFalseCount：img.complete=false 的采样次数（加载中断）
 *
 * 采样频率：每 50ms 一次（5 秒 = 100 次采样）
 */
async function injectFlickerMonitor(page: Page): Promise<void> {
  await page.addInitScript(() => {
    ;(window as any).__flickerMetrics = {
      imgSrcChanges: 0,
      lastSrc: "",
      loadingIndicatorToggles: 0,
      lastLoadingVisible: null,
      imgInvisibleCount: 0,
      imgCompleteFalseCount: 0,
      samples: 0,
      networkRequests: 0,
      requestTimeline: [] as number[],
    }

    // 1. 监控 img src 变化（MutationObserver）
    const observe = () => {
      const img = document.querySelector<HTMLImageElement>(
        '[data-testid="live-browser-frame"]',
      )
      if (!img) {
        setTimeout(observe, 50)
        return
      }

      // 初始 src
      ;(window as any).__flickerMetrics.lastSrc = img.src

      // MutationObserver 监听 src 属性变化
      const observer = new MutationObserver((mutations) => {
        for (const m of mutations) {
          if (m.type === "attributes" && m.attributeName === "src") {
            const newSrc = (m.target as HTMLImageElement).src
            if (newSrc !== (window as any).__flickerMetrics.lastSrc) {
              ;(window as any).__flickerMetrics.imgSrcChanges += 1
              ;(window as any).__flickerMetrics.lastSrc = newSrc
              ;(window as any).__flickerMetrics.requestTimeline.push(Date.now())
            }
          }
        }
      })
      observer.observe(img, { attributes: true, attributeFilter: ["src"] })
    }
    setTimeout(observe, 100)

    // 2. 高频采样（50ms 一次）监控视觉指标
    setInterval(() => {
      const img = document.querySelector<HTMLImageElement>(
        '[data-testid="live-browser-frame"]',
      )
      // "加载中" 指示器：通过文本内容定位
      const loadingEl = Array.from(document.querySelectorAll("div")).find(
        (d) => d.textContent?.includes("加载中") && d.className.includes("absolute"),
      )

      ;(window as any).__flickerMetrics.samples += 1

      if (img) {
        // naturalWidth=0 表示图片未加载或加载失败
        if (img.naturalWidth === 0) {
          ;(window as any).__flickerMetrics.imgInvisibleCount += 1
        }
        // complete=false 表示图片正在加载中
        if (!img.complete) {
          ;(window as any).__flickerMetrics.imgCompleteFalseCount += 1
        }
      }

      // 加载指示器切换次数
      if (loadingEl) {
        const isVisible =
          loadingEl.offsetParent !== null &&
          getComputedStyle(loadingEl).display !== "none" &&
          getComputedStyle(loadingEl).visibility !== "hidden"
        if ((window as any).__flickerMetrics.lastLoadingVisible !== null) {
          if (isVisible !== (window as any).__flickerMetrics.lastLoadingVisible) {
            ;(window as any).__flickerMetrics.loadingIndicatorToggles += 1
          }
        }
        ;(window as any).__flickerMetrics.lastLoadingVisible = isVisible
      }
    }, 50)

    // 3. 拦截 fetch 统计 preview 请求数
    const origFetch = window.fetch
    window.fetch = async function (...args) {
      const url = typeof args[0] === "string" ? args[0] : (args[0] as Request).url
      if (url.includes("/api/browser/proxy/preview")) {
        ;(window as any).__flickerMetrics.networkRequests += 1
      }
      return origFetch.apply(this, args as any)
    }
  })
}

/** 读取频闪指标 */
async function readFlickerMetrics(page: Page) {
  return page.evaluate(() => (window as any).__flickerMetrics)
}

test.describe("动态浏览器频闪诊断", () => {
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
    await injectFlickerMonitor(page)
    await page.goto(`${BASE_URL}/workspace/chat`)
    await page.getByTestId("add-menu-btn").waitFor({ state: "visible", timeout: 15_000 })
  })

  // ==========================================================================
  // 测试 E. 频闪基线诊断 —— 复现并量化频闪
  // ==========================================================================

  test("E. 频闪基线诊断（5秒监控窗口）", async ({ page }) => {
    // 打开动态浏览器面板
    await page.getByTestId("add-menu-btn").click()
    await page.getByTestId("add-menu-dynamic-browser").click()
    await waitForPanel(page)

    // 等 <img> 首次渲染
    const frame = page.getByTestId("live-browser-frame")
    await frame.waitFor({ state: "visible", timeout: 5_000 })

    // 重置指标（避免打开面板过程中的干扰）
    await page.evaluate(() => {
      const m = (window as any).__flickerMetrics
      m.imgSrcChanges = 0
      m.loadingIndicatorToggles = 0
      m.imgInvisibleCount = 0
      m.imgCompleteFalseCount = 0
      m.samples = 0
      m.networkRequests = 0
      m.requestTimeline = []
      const img = document.querySelector<HTMLImageElement>(
        '[data-testid="live-browser-frame"]',
      )
      if (img) m.lastSrc = img.src
      m.lastLoadingVisible = null
    })

    // 等待首帧加载完成（避免初始 loading 状态干扰）
    await frame.evaluate(
      (img) =>
        new Promise<void>((resolve) => {
          if ((img as HTMLImageElement).complete) resolve()
          else (img as HTMLImageElement).addEventListener("load", () => resolve(), { once: true })
        }),
    )
    // 再等 200ms 让 onLoad 回调执行完毕
    await page.waitForTimeout(200)

    // 重置指标（首帧加载完后开始正式监控）
    await page.evaluate(() => {
      const m = (window as any).__flickerMetrics
      m.imgSrcChanges = 0
      m.loadingIndicatorToggles = 0
      m.imgInvisibleCount = 0
      m.imgCompleteFalseCount = 0
      m.samples = 0
      m.networkRequests = 0
      m.requestTimeline = []
      m.lastLoadingVisible = null
    })

    // 截图：监控开始
    await page.screenshot({
      path: `${SCREENSHOT_DIR}/E-flicker-start.png`,
      fullPage: true,
    })

    // 5 秒监控窗口
    await page.waitForTimeout(OBSERVE_WINDOW_MS)

    // 截图：监控结束
    await page.screenshot({
      path: `${SCREENSHOT_DIR}/E-flicker-end.png`,
      fullPage: true,
    })

    const metrics = await readFlickerMetrics(page)

    console.log("========== 频闪诊断指标 ==========")
    console.log(`采样次数:        ${metrics.samples}`)
    console.log(`img src 变化:    ${metrics.imgSrcChanges}`)
    console.log(`加载指示器切换:  ${metrics.loadingIndicatorToggles}`)
    console.log(`img 不可见次数:  ${metrics.imgInvisibleCount}`)
    console.log(`img 加载中次数:  ${metrics.imgCompleteFalseCount}`)
    console.log(`preview 请求数:  ${metrics.networkRequests}`)
    console.log(`请求时间线:      ${JSON.stringify(metrics.requestTimeline)}`)
    console.log("==================================")

    // ============================================================
    // 断言：频闪基线
    // ============================================================

    // 1. 采样数应 ≈ 100（5秒 / 50ms）
    expect(metrics.samples).toBeGreaterThanOrEqual(80)
    expect(metrics.samples).toBeLessThanOrEqual(120)

    // 2. img src 变化次数：5 秒内应 = 5 次（每秒 1 次轮询）
    //    频闪问题时可能 >5（重渲染触发额外 src 变化）
    expect(metrics.imgSrcChanges).toBeLessThanOrEqual(7) // 允许 ±2 误差

    // 3. ★ 关键指标 ★ 加载指示器切换次数
    //    频闪问题时：≥ 5 次（每秒 loading→ready→loading 切换）
    //    修复后应：≤ 1 次（只在首次加载或真正错误时切换）
    //
    //    此断言故意宽松（≤8）以便复现测试通过；
    //    修复后应改为 ≤1 来验证修复效果。
    expect(
      metrics.loadingIndicatorToggles,
      "加载指示器切换次数（频闪核心指标）",
    ).toBeLessThanOrEqual(8)

    // 4. img 不可见次数：应 = 0（图片应持续可见，不应短暂空白）
    //    频闪问题时可能 >0（src 变化时浏览器清空旧图）
    expect(
      metrics.imgInvisibleCount,
      "img naturalWidth=0 采样次数（视觉空白）",
    ).toBeLessThanOrEqual(10) // 允许少量初始加载抖动

    // 5. preview 请求数：应 ≈ 5（每秒 1 次）
    //    如果 >>5，说明请求堆积（后端处理慢 + 前端 1s 超时重发）
    expect(metrics.networkRequests).toBeLessThanOrEqual(8)
  })

  // ==========================================================================
  // 测试 F. 频闪修复验证 —— 修复后应通过此测试
  // ==========================================================================

  test("F. 频闪修复验证（加载指示器不应频繁切换）", async ({ page }) => {
    await page.getByTestId("add-menu-btn").click()
    await page.getByTestId("add-menu-dynamic-browser").click()
    await waitForPanel(page)

    const frame = page.getByTestId("live-browser-frame")
    await frame.waitFor({ state: "visible", timeout: 5_000 })

    // 等首帧加载完
    await frame.evaluate(
      (img) =>
        new Promise<void>((resolve) => {
          if ((img as HTMLImageElement).complete) resolve()
          else (img as HTMLImageElement).addEventListener("load", () => resolve(), { once: true })
        }),
    )
    await page.waitForTimeout(200)

    // 重置指标
    await page.evaluate(() => {
      const m = (window as any).__flickerMetrics
      m.imgSrcChanges = 0
      m.loadingIndicatorToggles = 0
      m.imgInvisibleCount = 0
      m.imgCompleteFalseCount = 0
      m.samples = 0
      m.networkRequests = 0
      m.lastLoadingVisible = null
    })

    // 5 秒监控
    await page.waitForTimeout(OBSERVE_WINDOW_MS)

    const metrics = await readFlickerMetrics(page)

    console.log("========== 修复验证指标 ==========")
    console.log(`加载指示器切换:  ${metrics.loadingIndicatorToggles}`)
    console.log(`img 不可见次数:  ${metrics.imgInvisibleCount}`)
    console.log("==================================")

    // ★ 修复后核心断言 ★
    // 加载指示器在稳定轮询期间不应频繁切换
    // 理想值：0（完全不显示加载状态）
    // 修复目标：≤ 1
    expect(
      metrics.loadingIndicatorToggles,
      "修复后加载指示器切换次数应 ≤ 1",
    ).toBeLessThanOrEqual(1)

    // img 不应短暂消失
    expect(
      metrics.imgInvisibleCount,
      "修复后 img 不应出现 naturalWidth=0",
    ).toBe(0)
  })

  // ==========================================================================
  // 测试 G. 网络请求频率验证 —— 不应请求堆积
  // ==========================================================================

  test("G. preview 请求频率应符合轮询间隔", async ({ page }) => {
    await page.getByTestId("add-menu-btn").click()
    await page.getByTestId("add-menu-dynamic-browser").click()
    await waitForPanel(page)

    const frame = page.getByTestId("live-browser-frame")
    await frame.waitFor({ state: "visible", timeout: 5_000 })

    // 等首帧加载完
    await frame.evaluate(
      (img) =>
        new Promise<void>((resolve) => {
          if ((img as HTMLImageElement).complete) resolve()
          else (img as HTMLImageElement).addEventListener("load", () => resolve(), { once: true })
        }),
    )
    await page.waitForTimeout(200)

    // 重置
    await page.evaluate(() => {
      const m = (window as any).__flickerMetrics
      m.networkRequests = 0
      m.requestTimeline = []
    })

    // 3 秒监控
    await page.waitForTimeout(3_000)

    const metrics = await readFlickerMetrics(page)

    console.log("========== 请求频率指标 ==========")
    console.log(`3秒内 preview 请求数: ${metrics.networkRequests}`)
    console.log(`请求时间线:           ${JSON.stringify(metrics.requestTimeline)}`)
    console.log("==================================")

    // 3 秒应 = 3 次请求（每秒 1 次）
    expect(metrics.networkRequests).toBeGreaterThanOrEqual(2)
    expect(metrics.networkRequests).toBeLessThanOrEqual(5)

    // 验证请求间隔 ≈ 1000ms（±300ms 误差）
    if (metrics.requestTimeline.length >= 2) {
      for (let i = 1; i < metrics.requestTimeline.length; i++) {
        const gap = metrics.requestTimeline[i] - metrics.requestTimeline[i - 1]
        console.log(`请求间隔 ${i}: ${gap}ms`)
        // 间隔应接近 1000ms，不应 <500ms（超发）或 >2000ms（丢帧）
        expect(gap).toBeGreaterThan(500)
        expect(gap).toBeLessThan(2000)
      }
    }
  })
})
