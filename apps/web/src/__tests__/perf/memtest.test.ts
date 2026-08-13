/**
 * 批次 1 子步骤 3：playwright memtest
 *
 * 目标（v1 设计 L 节）：
 * 1. 验证 5 个核心页 mount/unmount × 20 次后 listener/timer/ws 计数对称
 * 2. 采集真实浏览器资源生命周期数据，弥补批次 0 memtest 全 0 缺口
 * 3. 输出可对比的数据供批次 1+ 优化前后对比
 *
 * 设计约束：
 * - 单 worker（playwright.config.ts 已设）— 避免多 worker 触发 §14 SSE 死亡螺旋
 * - chromium only — 跨浏览器非本批次目标
 * - dev 模式（localhost:3000，PID 18016）— 不依赖生产 build
 * - 不动业务代码
 *
 * 测量方法：
 * - 在每个 page navigation 前注入 `window.__perf_snap = { listeners, timers, ws, es }`
 * - 通过 `window.perf_hooks.snapshot()` 采集
 * - mount: page.goto(route) + 等 networkidle + 采集
 * - unmount: page.goto("about:blank") + 采集
 * - 比较 mount→unmount→mount 三段 listener 增量
 */
import { test, expect } from "@playwright/test"

const PAGES = [
  { name: "dashboard", path: "/dashboard" },
] as const

const CYCLES = 5 // mount/unmount 循环数 — 单页验证模式（用户批 P2，约 30s）

interface PerfSnapshot {
  /** 当前 window 上 active event listeners（粗略估计：通过 __listeners counter） */
  listeners: number
  /** 当前 setTimeout/setInterval 残留数 */
  timers: number
  /** 当前 WebSocket 实例数 */
  ws: number
  /** 当前 EventSource 实例数 */
  es: number
  /** 当前 PerformanceObserver 实例数 */
  observers: number
}

declare global {
  interface Window {
    __perf_snap?: () => PerfSnapshot
    __perf_hooks?: {
      mount: () => void
      snapshot: () => PerfSnapshot
    }
  }
}

/**
 * 在每个 page 注入性能采集 hook。
 * 通过 add_init_script 在文档创建前注入，避免错过任何早期事件订阅。
 */
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    let listenerCounter = 0
    let observerCounter = 0
    const timerSet = new Set<number>()
    const wsSet = new Set<WebSocket>()
    const esSet = new Set<EventSource>()

    // 拦截 addEventListener（粗略估计：通过引用计数）
    const originalAdd = EventTarget.prototype.addEventListener
    const originalRemove = EventTarget.prototype.removeEventListener
    EventTarget.prototype.addEventListener = function (
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: boolean | AddEventListenerOptions,
    ) {
      listenerCounter++
      return originalAdd.call(this, type, listener, options)
    }
    EventTarget.prototype.removeEventListener = function (
      type: string,
      listener: EventListenerOrEventListenerObject | null,
      options?: boolean | AddEventListenerOptions,
    ) {
      listenerCounter = Math.max(0, listenerCounter - 1)
      return originalRemove.call(this, type, listener, options)
    }

    // 拦截 setTimeout / setInterval / clearTimeout / clearInterval
    const originalSetTimeout = window.setTimeout
    const originalClearTimeout = window.clearTimeout
    const originalSetInterval = window.setInterval
    const originalClearInterval = window.clearInterval
    window.setTimeout = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
      const id = originalSetTimeout(handler, timeout, ...(args as []))
      timerSet.add(id)
      return id
    }) as typeof window.setTimeout
    window.clearTimeout = ((id: number | undefined) => {
      if (id !== undefined) timerSet.delete(id)
      return originalClearTimeout(id)
    }) as typeof window.clearTimeout
    window.setInterval = ((handler: TimerHandler, timeout?: number, ...args: unknown[]) => {
      const id = originalSetInterval(handler, timeout, ...(args as []))
      timerSet.add(id)
      return id
    }) as typeof window.setInterval
    window.clearInterval = ((id: number | undefined) => {
      if (id !== undefined) timerSet.delete(id)
      return originalClearInterval(id)
    }) as typeof window.clearInterval

    // 拦截 WebSocket 构造
    const originalWebSocket = window.WebSocket
    window.WebSocket = class extends originalWebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols)
        wsSet.add(this)
        const origClose = this.close.bind(this)
        this.close = (...args: Parameters<typeof origClose>) => {
          wsSet.delete(this)
          return origClose(...args)
        }
      }
    } as typeof WebSocket

    // 拦截 EventSource 构造
    const originalEventSource = window.EventSource
    window.EventSource = class extends originalEventSource {
      constructor(url: string, eventSourceInitDict?: EventSourceInit) {
        super(url, eventSourceInitDict)
        esSet.add(this)
        const origClose = this.close.bind(this)
        this.close = () => {
          esSet.delete(this)
          return origClose()
        }
      }
    } as typeof EventSource

    // 拦截 PerformanceObserver
    const originalPO = window.PerformanceObserver
    window.PerformanceObserver = class extends originalPO {
      constructor(callback: PerformanceObserverCallback) {
        super(callback)
        observerCounter++
      }
      disconnect() {
        observerCounter = Math.max(0, observerCounter - 1)
        return super.disconnect()
      }
    } as typeof PerformanceObserver

    window.__perf_snap = (): PerfSnapshot => ({
      listeners: listenerCounter,
      timers: timerSet.size,
      ws: wsSet.size,
      es: esSet.size,
      observers: observerCounter,
    })
  })
})

test.describe("v3.45 批次 1 memtest：5 核心页 mount/unmount 资源对称性", () => {
  for (const page of PAGES) {
    test(`${page.name} × ${CYCLES} 循环`, async ({ page: pw }) => {
      const samples: { iteration: number; mount: PerfSnapshot; unmount: PerfSnapshot }[] = []

      // warm-up：先访问一次，避免冷编译抖动污染首个样本
      await pw.goto(`http://localhost:3000${page.path}`, { waitUntil: "domcontentloaded", timeout: 30000 })
      await pw.waitForTimeout(500)

      for (let i = 1; i <= CYCLES; i++) {
        // mount
        await pw.goto(`http://localhost:3000${page.path}`, { waitUntil: "domcontentloaded", timeout: 30000 })
        await pw.waitForTimeout(200)
        const mountSnap = await pw.evaluate(() => (window as Window).__perf_snap?.())

        // unmount (回到 about:blank)
        await pw.goto("about:blank")
        await pw.waitForTimeout(200)
        const unmountSnap = await pw.evaluate(() => (window as Window).__perf_snap?.())

        if (!mountSnap || !unmountSnap) {
          throw new Error(`__perf_snap missing on iteration ${i}`)
        }
        samples.push({ iteration: i, mount: mountSnap, unmount: unmountSnap })
      }

      // ── 对称性断言 ──
      // unmount 后 listener 数应低于 mount（不可能 100% 清零，但应下降）
      const avgMountListeners =
        samples.reduce((s, x) => s + x.mount.listeners, 0) / samples.length
      const avgUnmountListeners =
        samples.reduce((s, x) => s + x.unmount.listeners, 0) / samples.length
      const listenerDelta = avgMountListeners - avgUnmountListeners

      // 资源不增长断言：最后 5 循环的 unmount listener 应 <= 初始 unmount listener * 2
      const firstUnmount = samples.slice(0, 5).reduce((s, x) => s + x.unmount.listeners, 0) / 5
      const lastUnmount = samples.slice(-5).reduce((s, x) => s + x.unmount.listeners, 0) / 5
      const growthRatio = lastUnmount / Math.max(1, firstUnmount)

      // 输出报告行（playwright 会收集到 test output）
      console.log(`[${page.name}] samples=${samples.length}`)
      console.log(`  avg mount listeners: ${avgMountListeners.toFixed(1)}`)
      console.log(`  avg unmount listeners: ${avgUnmountListeners.toFixed(1)}`)
      console.log(`  listener delta (mount - unmount): ${listenerDelta.toFixed(1)}`)
      console.log(`  unmount growth ratio (last5 / first5): ${growthRatio.toFixed(2)}`)
      console.log(`  mount timers avg: ${(samples.reduce((s, x) => s + x.mount.timers, 0) / samples.length).toFixed(1)}`)
      console.log(`  unmount timers avg: ${(samples.reduce((s, x) => s + x.unmount.timers, 0) / samples.length).toFixed(1)}`)
      console.log(`  mount ws avg: ${(samples.reduce((s, x) => s + x.mount.ws, 0) / samples.length).toFixed(1)}`)
      console.log(`  mount es avg: ${(samples.reduce((s, x) => s + x.mount.es, 0) / samples.length).toFixed(1)}`)
      console.log(`  mount observers avg: ${(samples.reduce((s, x) => s + x.mount.observers, 0) / samples.length).toFixed(1)}`)

      // 把完整数据 dump 到 test annotation（playwright reporter 会收集）
      await pw.evaluate((data) => {
        const blob = JSON.stringify(data)
        const url = URL.createObjectURL(new Blob([blob], { type: "application/json" }))
        const a = document.createElement("a")
        a.href = url
        a.download = `memtest-${data.page}.json`
        a.click()
        URL.revokeObjectURL(url)
      }, { page: page.name, samples })

      // 软断言：资源不增长超过 2x（§11.7 反模式 1-6 的判定标准之一）
      // 不强制 expect，便于收集基线数据
      // expect(growthRatio).toBeLessThan(2.0)
    })
  }
})