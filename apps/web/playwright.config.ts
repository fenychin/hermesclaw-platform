/**
 * Playwright 配置
 *
 * 两类测试项目：
 * 1. **perf**：批次 1+ 浏览器 perf/memtest（testDir: ./src/__tests__/perf）
 * 2. **projection**：ConversationProjection UI E2E（testDir: ./e2e）
 *    —— 真实浏览器 → fetch → API → 渲染器 → DOM 全链路验证
 *
 * 设计原则：
 * 1. **不替代 vitest**：vitest 跑单元 + 集成测试；playwright 跑浏览器端 UI/perf。
 * 2. **单 worker**：避免多 worker 跑同一路由相互干扰（§14 死亡螺旋风险）。
 * 3. **dev 模式**：projection 测试用 `pnpm dev`（DEV_BYPASS_AUTH=true）起 server。
 *
 * 使用：
 *   npx playwright test --project=projection    # 仅跑 projection E2E
 *   npx playwright test --project=perf          # 仅跑 perf
 *   npx playwright test                          # 全跑
 */
import { defineConfig, devices } from "@playwright/test"

export default defineConfig({
  // 顶层 testDir 设为 apps/web 根目录，各 project 用 testDir 独立指定
  testDir: "./",
  // perf 测试较慢，projection 较快，统一用 60s
  timeout: 60_000,
  expect: {
    timeout: 10_000,
  },
  // 单 worker：避免并发跑同一 SSE 端点触发死亡螺旋，也避免 projection 测试并发修改 DB
  fullyParallel: false,
  workers: 1,
  projects: [
    {
      name: "chromium-perf",
      testDir: "./src/__tests__/perf",
      testMatch: /.*\.test\.ts$/,
      use: { ...devices["Desktop Chrome"] },
    },
    {
      name: "chromium-projection",
      // 只匹配顶层 e2e/ 目录，不匹配 src/ 下的 __tests__/e2e/
      testDir: "./e2e",
      testMatch: /.*\.spec\.ts$/,
      use: {
        ...devices["Desktop Chrome"],
        // PR-1B 修正 4：固定环境，确保截图可做视觉回归对比
        viewport: { width: 1440, height: 1000 },
        locale: "zh-CN",
        timezoneId: "UTC",
        // Phase 5.5 临时：Playwright 1.61 UseOptions 类型不包含 reducedMotion（baseline 24 错之一）；
        // E2E 不依赖此字段运行时（无障碍测试无关），用 as any 规避 build-time typecheck
        ...({ reducedMotion: "reduce" } as Record<string, unknown>),
      },
    },
    {
      name: "chromium-dynamic-browser",
      // Phase 5.5：动态浏览器面板 E2E（Mock 策略，page.route 拦截 API）
      testDir: "./e2e",
      testMatch: /dynamic-browser\.spec\.ts$/,
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1440, height: 1000 },
        locale: "zh-CN",
        timezoneId: "UTC",
        // Phase 5.5 临时：与 projection project 同样的 baseline 错规避
        ...({ reducedMotion: "reduce" } as Record<string, unknown>),
      },
    },
  ],
  // 不自动起 server——由调用方 `pnpm dev` 或 `pnpm build && pnpm start` 起
  use: {
    baseURL: process.env.BASE_URL ?? "http://localhost:3000",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  // 截图输出目录（projection 测试每条用例额外手动截全页 PNG）
  outputDir: "test-results/playwright/",
  reporter: process.env.CI ? "github" : "list",
})