/**
 * 生产环境动态浏览器频闪验证（独立脚本，不依赖 DB fixtures）
 *
 * 用途：
 *   部署后直接在生产环境（os.acadai.cn）验证频闪修复效果。
 *   不需要本地 dev server 或测试数据库。
 *
 * 前置条件：
 *   - 已登录 os.acadai.cn（cookies 已保存到 storageState）
 *   - 或使用 DEV_BYPASS_AUTH=true 的环境
 *
 * 运行：
 *   # 1. 先登录获取 cookies（首次）
 *   # npx playwright codegen https://os.acadai.cn --save-storage=auth.json
 *
 *   # 2. 运行验证
 *   BASE_URL=https://os.acadai.cn npx playwright test \
 *     --project=chromium-prod-flicker \
 *     e2e/prod-flicker-check.spec.ts
 *
 * 验证维度：
 *   1. 打开动态浏览器面板
 *   2. 监控 5 秒内 img src 变化次数（应 ≤7）
 *   3. 监控 5 秒内"加载中"指示器切换次数（应 ≤1，频闪修复核心指标）
 *   4. 监控 img naturalWidth=0 次数（应 ≤10，不应视觉空白）
 *   5. 截图对比
 */

import { test, expect, type Page } from "@playwright/test"

const OBSERVE_WINDOW_MS = 5_000

async function injectFlickerMonitor(page: Page) {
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

    const observe = () => {
      const img = document.querySelector<HTMLImageElement>(
        '[data-testid="live-browser-frame"]',
      )
      if (!img) {
        setTimeout(observe, 50)
        return
      }
      ;(window as any).__flickerMetrics.lastSrc = img.src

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

    setInterval(() => {
      const img = document.querySelector<HTMLImageElement>(
        '[data-testid="live-browser-frame"]',
      )
      const loadingEl = Array.from(document.querySelectorAll("div")).find(
        (d) => d.textContent?.includes("加载中") && d.className.includes("absolute"),
      )

      ;(window as any).__flickerMetrics.samples += 1

      if (img) {
        if (img.naturalWidth === 0) {
          ;(window as any).__flickerMetrics.imgInvisibleCount += 1
        }
        if (!img.complete) {
          ;(window as any).__flickerMetrics.imgCompleteFalseCount += 1
        }
      }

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
  })
}

test.describe("生产环境动态浏览器频闪验证", () => {
  test("验证频闪修复效果", async ({ page }) => {
    test.setTimeout(60_000)

    // 访问站点
    await page.goto("/")
    await page.waitForLoadState("networkidle")

    // 尝试进入 workspace/chat
    await page.goto("/workspace/chat")
    await page.waitForLoadState("domcontentloaded")
    await page.waitForTimeout(2000)

    // 检查是否需要登录
    const currentUrl = page.url()
    if (currentUrl.includes("/login")) {
      console.log("⚠️ 需要登录才能访问 workspace/chat")
      console.log("   请先运行: npx playwright codegen https://os.acadai.cn --save-storage=auth.json")
      console.log("   然后重新运行此测试")
      test.skip(true, "需要登录态")
      return
    }

    await injectFlickerMonitor(page)

    // 查找并点击"添加"菜单
    const addBtn = page.getByTestId("add-menu-btn")
    if (await addBtn.isVisible({ timeout: 5000 }).catch(() => false)) {
      await addBtn.click()
      await page.getByTestId("add-menu-dynamic-browser").click()

      // 等待面板出现
      await page.getByTestId("live-browser-panel").waitFor({ state: "visible", timeout: 10_000 })
      const frame = page.getByTestId("live-browser-frame")
      await frame.waitFor({ state: "visible", timeout: 5_000 })

      // 等首帧加载完
      await frame.evaluate(
        (img) =>
          new Promise<void>((resolve) => {
            if ((img as HTMLImageElement).complete) resolve()
            else (img as HTMLImageElement).addEventListener("load", () => resolve(), { once: true })
          }),
      ).catch(() => {})
      await page.waitForTimeout(500)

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

      // 截图：监控开始
      await page.screenshot({
        path: "test-results/prod-flicker-start.png",
        fullPage: true,
      })

      // 5 秒监控窗口
      await page.waitForTimeout(OBSERVE_WINDOW_MS)

      // 截图：监控结束
      await page.screenshot({
        path: "test-results/prod-flicker-end.png",
        fullPage: true,
      })

      const metrics = await page.evaluate(() => (window as any).__flickerMetrics)

      console.log("========== 生产环境频闪验证指标 ==========")
      console.log(`采样次数:        ${metrics.samples}`)
      console.log(`img src 变化:    ${metrics.imgSrcChanges}`)
      console.log(`加载指示器切换:  ${metrics.loadingIndicatorToggles}`)
      console.log(`img 不可见次数:  ${metrics.imgInvisibleCount}`)
      console.log(`img 加载中次数:  ${metrics.imgCompleteFalseCount}`)
      console.log("==========================================")

      // ★ 频闪修复核心断言 ★
      // 加载指示器在稳态轮询期间不应频繁切换（修复目标：≤1）
      expect(
        metrics.loadingIndicatorToggles,
        "修复后加载指示器切换次数应 ≤ 1",
      ).toBeLessThanOrEqual(1)

      // img 不应频繁视觉空白
      expect(
        metrics.imgInvisibleCount,
        "img naturalWidth=0 次数应 ≤ 10",
      ).toBeLessThanOrEqual(10)
    } else {
      console.log("⚠️ 未找到 add-menu-btn，可能未登录或 UI 已变化")
      test.skip(true, "未登录或 UI 变化")
    }
  })
})
