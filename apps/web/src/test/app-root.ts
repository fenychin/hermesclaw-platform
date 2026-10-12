import path from "node:path"

/**
 * 可移植的 web 应用根目录解析（测试基建修复）。
 *
 * 背景：monorepo 下部分存量测试失败根因是测试用 `process.cwd()`
 * 拼接源码路径。从仓库根跑 web 测试（turbo / 根 `vitest.config.ts`
 * 的 projects 聚合，如 `vitest run --project '@hermesclaw/web'`）时
 * cwd = 仓库根，缺 `apps/web` 前缀导致 `src/app/...` ENOENT；
 * 从 `apps/web` 目录内跑则通过——即行为依赖调用目录。
 *
 * 修复：以本文件自身位置为锚点推导 web 根，与调用 cwd 无关。
 * 本文件位于 `apps/web/src/test/` → web 根 = 上两级。
 *
 * 用法：`path.resolve(WEB_ROOT, "src/app/...")`
 */
export const WEB_ROOT = path.resolve(import.meta.dirname, "..", "..")