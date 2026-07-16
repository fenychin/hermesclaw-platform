import { defineConfig } from "tsup";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    gateway: "src/gateway/index.ts",
    executor: "src/executor/index.ts",
    browser: "src/browser/index.ts",
    "browser/engines": "src/browser/engines/index.ts",
    // PR-4A: Artifact 生成与持久化执行层（OpenClaw 唯一文件写入入口）
    artifacts: "src/artifacts/index.ts",
  },
  format: ["esm", "cjs"],
  dts: true,
  sourcemap: true,
  clean: true,
  target: "es2020",
  external: [
    "@hermesclaw/event-contracts",
    "playwright-core",
    "playwright-extra",
    "playwright-extra-plugin-stealth",
    "patchright",
  ],
  noExternal: [],
});
