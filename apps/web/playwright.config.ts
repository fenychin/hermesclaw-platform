/**
 * Playwright 配置（仅用于批次 1+ 浏览器 perf 测试）
 *
 * 设计原则（v3.45 批次 1 子步骤 1）：
 * 1. **不替代 vitest**：vitest 跑单元 + 集成测试；playwright 仅跑浏览器端 perf/memtest。
 * 2. **不侵入现有测试结构**：playwright 跑测试位置 `apps/web/src/__tests__/perf/**`
 *    （与现有 `__tests__/` 同级，由 playwright 单独 exclude vitest）。
 * 3. **单 worker**：避免多 worker 跑同一路由相互干扰（§14 死亡螺旋风险）。
 * 4. **复用生产模式基线**：`pnpm build && pnpm start` 起本地 server，playwright 跑 perf。
 *
 * 不在此配置 runner 集成（不写到 vitest.config），仅 standalone。
 * 子步骤 3 接入测试时用 `npx playwright test` 直接调用。
 */
import { defineConfig, devices } from "@playwright/test"

/**
 * 注意：此文件位于 apps/web/ 下，使用 apps/web 的 Node 环境。
 * 与根 tsconfig.scripts.json 正交——后者覆盖 scripts/perf/，本配置覆盖 playwright test。
 */
export default defineConfig({
  testDir: "./src/__tests__/perf",
  // perf/memtest 测试运行时间较长（每个测试 30s-数分钟），默认 30s 不够
  timeout: 120_000,
  expect: {
    timeout: 10_000,
  },
  // 单 worker：避免并发跑同一 SSE 端点触发 §14 死亡螺旋
  fullyParallel: false,
  workers: 1,
  // 仅 chromium：批次 1 跨浏览器覆盖率不是目标
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },
  ],
  // 不自动起 server——批次 1 用 production mode 由调用方 `pnpm build && pnpm start` 起
  // 这里只声明 baseURL
  use: {
    baseURL: process.env.BASE_URL ?? "http://localhost:3000",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  // 不开 reporter JSON（CI 阶段再开），本地用 line
  reporter: process.env.CI ? "github" : "list",
})