import { defineConfig } from "tsup";

export default defineConfig({
  entry: {
    index: "src/index.ts",
    gateway: "src/gateway/index.ts",
    executor: "src/executor/index.ts",
    browser: "src/browser/index.ts",
    "browser/engines": "src/browser/engines/index.ts",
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
