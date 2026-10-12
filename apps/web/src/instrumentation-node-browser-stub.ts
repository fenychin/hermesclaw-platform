/**
 * 客户端 bundle 的 instrumentation-node 占位 stub
 *
 * 2026-07-27 修复：
 *   instrumentation.ts 用静态 import("./instrumentation-node") 让 webpack 在服务端 bundle
 *   正常编译 instrumentation-node.ts。但 Next.js 16 webpack 模式默认在所有 runtime 都编译
 *   instrumentation.ts，导致客户端 bundle 也编译 instrumentation-node.ts 及其依赖
 *   （prisma 等 Node 专用模块），触发 node:path 等模块找不到错误。
 *
 *   方案：用 NormalModuleReplacementPlugin 在客户端 bundle 中把 instrumentation-node
 *   替换为本 stub（空实现）。客户端永远不会执行到 registerNode()（NEXT_RUNTIME !== "nodejs" 已 return）。
 */

export async function registerNode(): Promise<void> {
  // 客户端 bundle 永远不会执行到此函数
}
