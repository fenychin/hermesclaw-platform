import { defineConfig, type Options } from "tsup"

const SHARED: Options = {
  format: ["esm", "cjs"],
  dts: true,
  sourcemap: true,
  clean: true,
  treeshake: true,
  target: "es2022",
  splitting: false,
}

// 对外发布包 @orrix/agent-os：单个包内含 kernel/sdk/adapter/event-contracts/runtime-pool
// 五个子入口（通过 exports 映射到 dist/<name>）。第三方 runtime 依赖（zod/yaml/gray-matter/
// playwright-core）保持 external，@orrix/agent-os 自包含（不依赖任何 @hermesclaw/*）。
const EXTERNAL = [
  "zod",
  "yaml",
  "gray-matter",
  "playwright-core",
  "playwright-extra",
  "playwright-extra-plugin-stealth",
  "patchright",
]

export default defineConfig({
  entry: {
    index: "src/index.ts",
    "event-contracts": "src/event-contracts/index.ts",
    kernel: "src/kernel/index.ts",
    sdk: "src/sdk/index.ts",
    adapter: "src/adapter/index.ts",
    // 消费者使用的子路径导出（对齐旧包 openclaw-adapter/browser、hermes-kernel/policy、orchestration）
    "adapter/browser": "src/adapter/browser/index.ts",
    "kernel/policy": "src/kernel/policy/index.ts",
    "kernel/orchestration": "src/kernel/orchestration/index.ts",
    "runtime-pool": "src/runtime-pool/index.ts",
  },
  ...SHARED,
  external: EXTERNAL,
})