#!/usr/bin/env node
/**
 * 以固定 V8 堆上限执行指定命令（跨平台：Windows 开发机 / Linux CI 通用，零依赖）。
 *
 * 背景（2026-10-30 生产部署前审查实测）：
 *   Next.js 16 的 TypeScript 编译阶段在 2GB 堆下 OOM（exit 134，根 package.json
 *   build/typecheck 裸跑会继承宿主环境 NODE_OPTIONS）。Docker 构建路径已用 4096
 *   （docker/Dockerfile），本地与 CI 必须对齐同一堆基线，否则同一份代码在 CI 随机红。
 *
 * 用法：node scripts/with-node-heap.mjs <heapMB> <command...>
 *   例：node scripts/with-node-heap.mjs 4096 turbo build
 */
import { spawnSync } from "node:child_process";

const heapArg = process.argv[2];
const rest = process.argv.slice(3);
if (!/^\d+$/.test(heapArg ?? "") || rest.length === 0) {
  console.error("用法: node scripts/with-node-heap.mjs <heapMB> <command...>");
  process.exit(2);
}

// 剥离宿主环境已有的堆参数（重复 --max-old-space-size 语义依实现而异），
// 本脚本的值为唯一真相，避免「继承 2048 又追加 4096」的歧义。
const cleaned = (process.env.NODE_OPTIONS ?? "")
  .split(/\s+/)
  .filter(Boolean)
  .filter((flag) => !/^--max-old-space-size=/i.test(flag));
cleaned.push(`--max-old-space-size=${heapArg}`);
process.env.NODE_OPTIONS = cleaned.join(" ");

const result = spawnSync(rest[0], rest.slice(1), {
  stdio: "inherit",
  env: process.env,
  // Windows 下 pnpm/turbo 是 .cmd shim，需经 shell 解析；Linux 下等价透传
  shell: process.platform === "win32",
});
process.exit(result.status ?? 1);
