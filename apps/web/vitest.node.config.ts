import { defineConfig } from "vitest/config"
import path from "path"
import { config as loadEnv } from "dotenv"

/**
 * 临时测试配置：用于运行时验证 OpenClaw dispatchTask 证据链
 * （因 apps/web 的 vitest.config.ts 用 jsdom 环境，setup.ts 含 window 引用，
 *  对纯函数测试（如 dispatchTask）造成 false negative）。
 *
 * 此配置独立于 apps/web 的 vitest.config.ts；CI 修复完 setup.ts 后可删除。
 */

// 加载 env 用于 Prisma 集成测试
loadEnv({ path: path.resolve(__dirname, ".env.test.local") })
loadEnv({ path: path.resolve(__dirname, ".env.local") })
loadEnv({ path: path.resolve(__dirname, ".env") })
// 临时：使用 hermesclaw（db push 已同步）作为测试库
//   CI 环境应使用 hermesclaw_test + migrate deploy
process.env.DATABASE_URL = process.env.DATABASE_URL ?? "postgresql://postgres:postgres@localhost:5432/hermesclaw"

export default defineConfig({
  test: {
    environment: "node",
    include: [
      "src/lib/server/__tests__/openclaw-dispatch-task-evidence.test.ts",
      "src/lib/server/__tests__/recipient-crypto.test.ts",
      "src/lib/server/__tests__/scenario-pack-contract.test.ts",
      "src/lib/server/__tests__/e2e-invite-email-p1.test.ts",
    ],
    globals: true,
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
})