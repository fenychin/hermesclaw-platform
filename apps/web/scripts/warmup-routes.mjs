#!/usr/bin/env node
/**
 * 预热脚本 — 触发 Next.js 生产模式路由冷编译缓存（v3.44.00-dev）
 *
 * 背景（CLAUDE.md §14.2 / §15.7）：
 *   生产模式 `next start` 本身无冷编译，但用户首次访问路由时 Next.js
 *   仍需要执行首次请求的 SSR 渲染 / RSC 拼接 + Prisma 查询。如果首次
 *   查询是重型聚合查询（如 /projects/[id] 的 getProjectContext 聚合
 *   读 4 张表），仍可能在生产模式下出现首访 1-3s 的白屏。
 *
 *   预热脚本在 next start 启动后并发 curl 一组核心路由，强制 Next.js
 *   完成首次 SSR 渲染并把结果缓存到内存，使真实用户首次访问 < 200ms。
 *
 * 使用：
 *   node scripts/warmup-routes.mjs                  # 默认预热 http://localhost:3000
 *   BASE_URL=http://localhost:4000 node scripts/... # 自定义 BASE_URL
 *   WARMUP_PROJECT_ID=<uuid> node scripts/...       # 指定项目 ID（替代硬编码默认）
 *
 * 退出码：
 *   0 - 全部路由预热成功（200/304/3xx）
 *   1 - 至少一个核心路由预热失败（持续 5xx）
 */

const BASE_URL = process.env.BASE_URL || "http://localhost:3000"
const PROJECT_ID = process.env.WARMUP_PROJECT_ID || "0c79bf54-80a6-448d-a485-e33679a857d6"
const TIMEOUT_MS = Number(process.env.WARMUP_TIMEOUT_MS || 30000)
const RETRY_COUNT = Number(process.env.WARMUP_RETRY || 2)

// 核心预热路由（按优先级排序：先预热轻量路由 + 工作台顶部路由）
const ROUTES = [
  // L0: 健康检查
  { path: "/api/health", weight: 1, critical: true },

  // L1: 工作台顶层路由（最常访问）
  { path: "/", weight: 1, critical: true },
  { path: "/projects", weight: 2, critical: true },
  { path: "/projects/" + PROJECT_ID, weight: 3, critical: true },

  // L2: 四个核心功能的 API 路由
  { path: "/api/projects/" + PROJECT_ID + "/context", weight: 2, critical: true },
  { path: "/api/projects/" + PROJECT_ID + "/files", weight: 2, critical: false },
  { path: "/api/projects/" + PROJECT_ID + "/connections", weight: 2, critical: false },
  { path: "/api/projects/" + PROJECT_ID + "/skill-bindings", weight: 2, critical: false },
  { path: "/api/projects/" + PROJECT_ID + "/workflow-runs", weight: 2, critical: true },

  // L3: 高频页面
  { path: "/workspace/chat", weight: 1, critical: false },
  { path: "/agents", weight: 1, critical: false },
]

async function curlRoute(route) {
  const url = BASE_URL + route.path
  const start = Date.now()
  try {
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), TIMEOUT_MS)
    const res = await fetch(url, {
      method: "GET",
      redirect: "manual",
      signal: controller.signal,
      headers: {
        "User-Agent": "warmup-routes/1.0",
        "X-Warmup": "true",
      },
    })
    clearTimeout(timeoutId)
    const elapsed = Date.now() - start
    // 2xx/3xx 视为成功；5xx 视为失败；4xx（鉴权失败）视为业务正常（说明路由已渲染）
    const ok = res.status < 500
    return { route, status: res.status, elapsed, ok }
  } catch (err) {
    return {
      route,
      status: 0,
      elapsed: Date.now() - start,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    }
  }
}

async function curlWithRetry(route) {
  let lastResult
  for (let attempt = 0; attempt <= RETRY_COUNT; attempt++) {
    lastResult = await curlRoute(route)
    if (lastResult.ok) return lastResult
    if (attempt < RETRY_COUNT) {
      const delay = Math.min(500 * Math.pow(2, attempt), 3000)
      await new Promise((r) => setTimeout(r, delay))
    }
  }
  return lastResult
}

async function main() {
  console.log(`[warmup] 开始预热 ${ROUTES.length} 条路由 → ${BASE_URL}`)
  console.log(`[warmup] 项目 ID = ${PROJECT_ID}`)
  console.log(`[warmup] 超时 ${TIMEOUT_MS}ms / 重试 ${RETRY_COUNT} 次`)

  const start = Date.now()
  const results = await Promise.all(
    ROUTES.map((route) =>
      curlWithRetry(route).then((r) => {
        const tag = r.ok ? "✅" : r.route.critical ? "❌" : "⚠️"
        console.log(
          `  ${tag} ${String(r.status).padStart(3)} ${String(r.elapsed + "ms").padStart(7)} ${r.route.path}`
        )
        return r
      }),
    ),
  )

  const elapsed = Date.now() - start
  const okCount = results.filter((r) => r.ok).length
  const failedCritical = results.filter((r) => !r.ok && r.route.critical)
  const failedOptional = results.filter((r) => !r.ok && !r.route.critical)

  console.log("")
  console.log(`[warmup] 完成：${okCount}/${ROUTES.length} 成功，耗时 ${elapsed}ms`)
  if (failedOptional.length > 0) {
    console.log(`[warmup] 可选路由失败 ${failedOptional.length} 条（非阻断）:`)
    failedOptional.forEach((r) => console.log(`  - ${r.route.path} → ${r.status}`))
  }
  if (failedCritical.length > 0) {
    console.error(`[warmup] 关键路由失败 ${failedCritical.length} 条（阻断）:`)
    failedCritical.forEach((r) =>
      console.error(`  - ${r.route.path} → ${r.status} ${r.error ?? ""}`),
    )
    process.exit(1)
  }
  process.exit(0)
}

main().catch((err) => {
  console.error("[warmup] 致命异常:", err)
  process.exit(2)
})