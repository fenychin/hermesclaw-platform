import { defineConfig } from "vitest/config"
import { resolve } from "path"

// @orrix/agent-os 单包测试配置：利用包自引用（package name 即 @orrix/agent-os）
// 解析各子入口；测试内对子入口的 import 使用相对路径（../kernel 等）。
export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/__tests__/**/*.test.ts", "src/**/*.test.ts"],
    globals: true,
    pool: "forks",
  },
  resolve: {
    alias: {
      "@orrix/agent-os/event-contracts": resolve(__dirname, "./src/event-contracts/index.ts"),
      "@orrix/agent-os/kernel": resolve(__dirname, "./src/kernel/index.ts"),
      "@orrix/agent-os/sdk": resolve(__dirname, "./src/sdk/index.ts"),
      "@orrix/agent-os/adapter": resolve(__dirname, "./src/adapter/index.ts"),
      "@orrix/agent-os/runtime-pool": resolve(__dirname, "./src/runtime-pool/index.ts"),
    },
  },
})