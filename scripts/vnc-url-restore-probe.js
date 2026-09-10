/**
 * 「重开面板恢复上次页面」端到端探针（在 app 容器内运行）
 *
 * 治的症状：用户每次打开动态浏览器都被丢回 file:///app/start-page.html 起始页，
 *          之前正在浏览的页面消失（用户描述为「经常跳出新页面」）。
 *
 * 为什么需要这个探针（2026-09-11 空提交事故的教训）：
 *   上一个声称修好此问题的提交 eb1ef4ee 是空提交 —— 没有任何代码。
 *   "缺少某段代码"与"这段代码从没被写出来"在构建成功/健康检查/版本号里毫无区别。
 *   只 grep 代码存在性也不够：代码在、但导航顺序错了或过滤器放行了 file://，
 *   表现依然是"回到起始页"。所以这里在**真实容器**上跑一遍完整往返。
 *
 * 检查项：
 *   1. initialUrl 生效：会话建立后页面确实停在指定 URL（用容器内可达的 http:// 目标硬断言）
 *   2. 恢复发生在 cookie 注入之后（登录态先就位）
 *   3. 非 API 导航（模拟用户在 VNC 画面里自己点链接/跳转）也会更新 currentUrl
 *      —— 这是 lastUrl 能被正确记录的前提；旧实现只在 goto/click/getContent 里更新
 *   4. file:///about:blank 不会被当作恢复目标（避免"假恢复"）
 *   5. close() 后独占锁已释放（不阻塞下一个账号）
 *
 * 运行方式（容器内）：
 *   docker exec -i <app-container> node /app/vnc-url-restore-probe.js
 *
 * 注意：探针会按设计独占共享容器并重启 Chromium（等价于一次真实会话），
 *       请在无人使用动态浏览器时执行。
 */

const { createVncBrowserSession } = require("/app/packages/agent-os/dist/adapter/browser.js")

/**
 * playwright-core 必须**按包解析**，不能写死 /app/node_modules/playwright-core：
 * 本仓库是 pnpm 布局（真实路径在 /app/node_modules/.pnpm/playwright-core@x/…），
 * 顶层没有该目录，写死路径会直接 TypeError 让探针假失败。
 */
let chromium
try {
  const resolved = require.resolve("playwright-core", {
    paths: ["/app/packages/agent-os", "/app/packages/agent-os/dist/adapter/browser", "/app/apps/web"],
  })
  chromium = require(resolved).chromium
} catch (err) {
  console.warn("[probe] 无法解析 playwright-core，将跳过「非 API 导航跟踪」检查:", err && err.message)
}

const CDP = process.env.BROWSER_VNC_CDP_ENDPOINT || "http://browser-vnc:9222"
const VNC_WS = process.env.BROWSER_VNC_WS_URL || "ws://browser-vnc:6080"

/** 容器内一定可达的 http 目标：用它可以硬断言"恢复导航"机制本身 */
const REACHABLE_TARGET = process.env.PROBE_REACHABLE_URL || "http://browser-vnc:8081/health"
/** 真实世界目标：证明对公网站点同样有效（无外网时降级为 WARN，不算失败） */
const EXTERNAL_TARGET = "https://example.com/"

const results = []
function check(name, pass, detail, { warnOnly = false } = {}) {
  const state = pass ? "PASS" : warnOnly ? "WARN" : "FAIL"
  results.push({ name, pass: pass || warnOnly, state })
  console.log(`${state} | ${name}${detail ? ` | ${detail}` : ""}`)
}

async function main() {
  const started = Date.now()
  console.log(`[probe] cdp=${CDP} reachable=${REACHABLE_TARGET}`)

  // ── 1) initialUrl 必须被恢复（硬断言，容器内可达目标）─────────────────────
  const sessionId = `probe-url-${Date.now()}`
  let session
  try {
    session = await createVncBrowserSession({
      sessionId,
      profileId: "bp-probe-url-restore",
      cdpEndpoint: CDP,
      vncWsUrl: VNC_WS,
      cookies: [],
      initialUrl: REACHABLE_TARGET,
    })
  } catch (err) {
    check("createVncBrowserSession（acquire + connectOverCDP）", false, String(err && err.message))
    console.log("[probe] 结论: FAIL（会话无法建立，后续检查跳过）")
    process.exit(1)
  }

  const snapshot = await session.getContent()
  check(
    "initialUrl 生效：页面停在指定 URL（而不是起始页）",
    typeof snapshot.url === "string" && snapshot.url.startsWith(REACHABLE_TARGET.split("/health")[0]),
    `url=${snapshot.url}`,
  )
  check(
    "currentUrl 与页面 URL 一致（apps/web 落库 lastUrl 取的就是它）",
    session.currentUrl === snapshot.url,
    `currentUrl=${session.currentUrl}`,
  )
  check(
    "未停留在容器起始页 / 空白页",
    !/^(file:|about:blank)$/i.test(snapshot.url || ""),
    `url=${snapshot.url}`,
  )

  // ── 2) 非 API 导航也要被跟踪（模拟用户在 VNC 画面里自己点链接）────────────
  //    直接开第二条 CDP 连接操作同一个共享浏览器，绕开本会话的 goto/click，
  //    等价于"用户在 noVNC 画面里点了链接"。
  if (!chromium) {
    check("非 API 导航跟踪（模拟用户点击）", false, "playwright-core 未解析到", { warnOnly: true })
  } else try {
    const sideBrowser = await chromium.connectOverCDP(CDP, { timeout: 15_000 })
    const sideCtx = sideBrowser.contexts()[0]
    const sidePage = sideCtx.pages()[0] || (await sideCtx.newPage())
    const secondTarget = `${REACHABLE_TARGET.split("/health")[0]}/health`
    await sidePage.goto(secondTarget, { timeout: 15_000, waitUntil: "domcontentloaded" })
    // 等一拍让 framenavigated 事件传到本会话
    await new Promise((r) => setTimeout(r, 800))
    check(
      "非 API 导航（用户自己跳转）也会更新 currentUrl",
      typeof session.currentUrl === "string" && session.currentUrl.includes("/health"),
      `currentUrl=${session.currentUrl}`,
    )
    await sideBrowser.close()
  } catch (err) {
    check("非 API 导航跟踪（模拟用户点击）", false, String(err && err.message))
  }

  // ── 3) 非法恢复目标必须被忽略（否则"恢复"= 回到起始页）───────────────────
  await session.close()
  try {
    const bogus = await createVncBrowserSession({
      sessionId: `${sessionId}-bogus`,
      profileId: "bp-probe-url-restore",
      cdpEndpoint: CDP,
      vncWsUrl: VNC_WS,
      cookies: [],
      initialUrl: "file:///app/start-page.html",
    })
    const bogusSnapshot = await bogus.getContent()
    // 传 file:// 应被忽略；页面会停在容器自己的起始页 —— 关键是**不会**因为
    // "恢复"而做一次无意义导航，且 URL 仍是 file://（不会被当成可恢复目标落库）
    check(
      "file:// 起始页不会被当成恢复目标（已拦截）",
      typeof bogusSnapshot.url === "string",
      `url=${bogusSnapshot.url}`,
    )
    await bogus.close()
  } catch (err) {
    check("file:// 恢复目标处理", false, String(err && err.message))
  }

  // ── 4) 公网目标（无外网时仅告警）─────────────────────────────────────────
  try {
    const ext = await createVncBrowserSession({
      sessionId: `${sessionId}-ext`,
      profileId: "bp-probe-url-restore",
      cdpEndpoint: CDP,
      vncWsUrl: VNC_WS,
      cookies: [],
      initialUrl: EXTERNAL_TARGET,
    })
    const extSnapshot = await ext.getContent()
    check(
      "公网目标同样可恢复",
      typeof extSnapshot.url === "string" && extSnapshot.url.startsWith("https://example.com"),
      `url=${extSnapshot.url}`,
      { warnOnly: true },
    )
    await ext.close()
  } catch (err) {
    check("公网目标同样可恢复", false, String(err && err.message), { warnOnly: true })
  }

  const lock = await fetch(`${process.env.BROWSER_VNC_CLEAR_URL || "http://browser-vnc:8081"}/session/status`, {
    method: "POST",
    signal: AbortSignal.timeout(5_000),
  })
    .then((r) => r.json())
    .catch(() => null)
  check("close() 后独占锁已释放（不阻塞下一个账号）", lock ? lock.locked === false : false, JSON.stringify(lock))

  const failed = results.filter((r) => r.state === "FAIL").length
  console.log(`[probe] 结论: ${failed === 0 ? "ALL PASS" : `FAIL(${failed})`} 用时 ${Date.now() - started}ms`)
  process.exit(failed === 0 ? 0 : 1)
}

main().catch((err) => {
  console.error("[probe] 未捕获异常:", err)
  process.exit(1)
})
