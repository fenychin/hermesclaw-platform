import { defineConfig } from "vitest/config"
import path from "path"
import { config as loadEnv } from "dotenv"

/**
 * 路由级 e2e 套件专用配置（需真实 PG，G1+G2 release gate / 本地显式运行）
 *
 * 与 vitest.config.ts 的关系：
 * - 主配置 exclude 了 src/test/e2e/**（EX-1 豁免：无 PG 的「全局测试」不跑 e2e）
 * - 本配置 include 且仅 include src/test/e2e/**，node 环境 + e2e 专用 setup
 * - 运行：pnpm exec vitest run -c vitest.e2e.config.ts
 *
 * 与 vitest.node.config.ts 的关系：那个是单文件临时配置；本配置是 e2e 目录的
 * 长期入口（mvp-routes-smoke / knowledge-lifecycle 等路由级 e2e 统一走这里）。
 */

loadEnv({ path: path.resolve(__dirname, ".env.test.local") })
loadEnv({ path: path.resolve(__dirname, ".env.local") })
loadEnv({ path: path.resolve(__dirname, ".env") })

// E2E 套件必须使用独立测试库：显式配置 DATABASE_URL_TEST 时覆盖默认值。
process.env.DATABASE_URL = process.env.DATABASE_URL_TEST ?? process.env.DATABASE_URL

export default defineConfig({
  test: {
    environment: "node",
    setupFiles: ["./src/test/e2e/setup.ts"],
    globals: true,
    include: ["src/test/e2e/**/*.test.ts"],
    pool: "forks",
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
      "@foreign-trade": path.resolve(__dirname, "../../industry-packs/foreign-trade/src"),
      "@hermesclaw/event-contracts": path.resolve(__dirname, "../../packages/event-contracts/src"),
      "@hermesclaw/hermes-kernel": path.resolve(__dirname, "../../packages/hermes-kernel/src"),
      "@hermesclaw/openclaw-adapter": path.resolve(__dirname, "../../packages/openclaw-adapter/src"),
      "@hermesclaw/industry-pack-sdk": path.resolve(__dirname, "../../packages/industry-pack-sdk/src"),
      "@hermesclaw/hermes-runtime-pool": path.resolve(__dirname, "../../packages/hermes-runtime-pool/src"),
      "@hermesclaw/shared-types": path.resolve(__dirname, "../../packages/shared-types/src"),
      bcryptjs: path.resolve(__dirname, "./node_modules/bcryptjs"),
      "server-only": path.resolve(__dirname, "./src/test/stubs/server-only.ts"),
    },
  },
})
