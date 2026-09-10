/**
 * 「重开面板恢复上次页面」端到端探针（在 app 容器内运行）
 *
 * 治的症状：用户每次打开动态浏览器都被丢回 file:///app/start-page.html 起始页，
 *          之前正在浏览的页面消失（用户描述为「经常跳出新页面」）。
 *
 * 为什么需要这个探针（2026-09-11 空提交事故的教训）：
 *   上一个声称修好此问题的提交 eb1ef4ee 是**空提交** —— 没有任何代码改动。
 *   "缺少某段代码"与"这段代码从没被写出来"在构建成功/健康检查/版本号里毫无区别。
 *   而只 grep 代码存在性也不够：代码在、但导航顺序错了或过滤器放行了 file://，
 *   表现依然是"回到起始页"。所以这里在**真实容器**上跑一遍完整往返。
 *
 * 设计要点（都是踩过坑之后改的，勿简化）：
 *   1. 每个断言都用**带独特查询串**的 URL：早先版本用同一个 /health 做
 *      "导航前/导航后"两次比较，断言恒真 —— 一个永远通过、什么也没验证的假测试。
 *   2. 锁状态查 `GET /health`（返回 locked/holder/expires_in）。
 *      早先写成 `POST /session/status`，该端点不存在 → 返回 {ok:false,not_found}
 *      → 探针把"锁其实已释放"误报成 FAIL，部署被无谓拦下。
 *   3. 公网目标检查默认**关闭**（PROBE_EXTERNAL=1 才跑）：容器不一定有直连外网，
 *      开着只会每次稳定超时 20s 并刷一条 WARN，给部署门禁引入噪声与额外耗时。
 *   4. playwright-core 按包解析，不写死 /app/node_modules/...（pnpm 布局下顶层没有该目录）。
 *
 * 运行方式（容器内）：
 *   docker exec -i <app-container> node /app/vnc-url-restore-probe.js
 *   PROBE_EXTERNAL=1 docker exec -i <app-container> node /app/vnc-url-restore-probe.js
 *
 * 注意：探针会按设计独占共享容器并重启 Chromium（等价于一次真实会话），
 *       请在无人使用动态浏览器时执行。
 */

const adapter = require("/app/packages/agent-os/dist/adapter/browser.js")
const { createVncBrowserSession, isRestorableUrl } = adapter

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
const CLEAR_URL = (process.env.BROWSER_VNC_CLEAR_URL || "http://browser-vnc:8081").replace(/\/+$/, "")

/** 容器内一定可达的 http 目标（用它可以硬断言"恢复导航"机制本身） */
const BASE = process.env.PROBE_BASE_URL || "http://browser-vnc:8081"
const RESTORE_URL = `${BASE}/health?probe=restore-${Date.now()}`
const SECOND_URL = `${BASE}/health?probe=nav-${Date.now()}`

const results = []
function check(name, pass, detail, { warnOnly = false } = {}) {
  const state = pass ? "PASS" : warnOnly ? "WARN" : "FAIL"
  results.push({ name, state })
  console.log(`${state} | ${name}${detail ? ` | ${detail}` : ""}`)
}

function newSession(sessionId, profileId, extra = {}) {
  return createVncBrowserSession({
    sessionId,
    profileId,
    cdpEndpoint: CDP,
    vncWsUrl: VNC_WS,
    cookies: [],
    ...extra,
  })
}

async function main() {
  const started = Date.now()
  console.log(`[probe] cdp=${CDP} restore=${RESTORE_URL} external=${process.env.PROBE_EXTERNAL === "1"}`)

  // ── 0) 过滤器必须已随镜像发布（缺了它 file:///about:blank 会被当成恢复目标）──
  if (typeof isRestorableUrl !== "function") {
    check("isRestorableUrl 已导出（拦截非法恢复目标）", false, "adapter 未导出该函数")
  } else {
    const rejected = [
      "file:///app/start-page.html",
      "about:blank",
      "chrome://newtab",
      "",
      undefined,
    ]
    const accepted = ["https://example.com/", "http://browser-vnc:8081/health"]
    const ok =
      rejected.every((u) => isRestorableUrl(u) === false) && accepted.every((u) => isRestorableUrl(u) === true)
    check("isRestorableUrl 过滤器行为正确（拦 file://、about:blank、空值；放行 http(s)）", ok)
  }

  // ── 1) initialUrl 必须被真正恢复 ─────────────────────────────────────────
  const sessionId = `probe-url-${Date.now()}`
  let session
  try {
    session = await newSession(sessionId, "bp-probe-url-restore", { initialUrl: RESTORE_URL })
  } catch (err) {
    check("createVncBrowserSession（acquire + connectOverCDP）", false, String(err && err.message))
    console.log("[probe] 结论: FAIL（会话无法建立，后续检查跳过）")
    process.exit(1)
  }

  const snapshot = await session.getContent()
  check(
    "initialUrl 生效：页面停在指定 URL（而不是起始页）",
    typeof snapshot.url === "string" && snapshot.url === RESTORE_URL,
    `url=${snapshot.url}`,
  )
  check(
    "currentUrl 与页面 URL 一致（apps/web 落库 lastUrl 取的就是它）",
    session.currentUrl === snapshot.url,
    `currentUrl=${session.currentUrl}`,
  )
  check(
    "未停留在容器起始页 / 空白页",
    typeof snapshot.url === "string" && !/^(file:|about:)/i.test(snapshot.url),
    `url=${snapshot.url}`,
  )

  // ── 2) 非 API 导航也要被跟踪（模拟用户在 VNC 画面里自己点链接）────────────
  //    直接开第二条 CDP 连接操作同一个共享浏览器，绕开本会话的 goto/click。
  if (!chromium) {
    check("非 API 导航跟踪（模拟用户点击）", false, "playwright-core 未解析到", { warnOnly: true })
  } else {
    try {
      const sideBrowser = await chromium.connectOverCDP(CDP, { timeout: 15_000 })
      const sideCtx = sideBrowser.contexts()[0]
      const sidePage = sideCtx.pages()[0] || (await sideCtx.newPage())
      await sidePage.goto(SECOND_URL, { timeout: 15_000, waitUntil: "domcontentloaded" })
      await new Promise((r) => setTimeout(r, 800))
      check(
        "非 API 导航（用户自己跳转）也会更新 currentUrl",
        session.currentUrl === SECOND_URL,
        `currentUrl=${session.currentUrl} 期望=${SECOND_URL}`,
      )
      await sideBrowser.close()
    } catch (err) {
      check("非 API 导航跟踪（模拟用户点击）", false, String(err && err.message))
    }
  }

  // ── 3) close() 之后独占锁必须已释放（否则下一个账号被 409 挡住）───────────
  await session.close()
  const health = await fetch(`${CLEAR_URL}/health`, { signal: AbortSignal.timeout(5_000) })
    .then((r) => r.json())
    .catch((err) => ({ ok: false, error: String(err && err.message) }))
  check("close() 后独占锁已释放（不阻塞下一个账号）", health && health.locked === false, JSON.stringify(health))

  // ── 4) 非法恢复目标（file://）不得被当作导航目标 ──────────────────────────
  try {
    const bogus = await newSession(`${sessionId}-bogus`, "bp-probe-url-restore", {
      initialUrl: "file:///app/start-page.html",
    })
    const bogusSnapshot = await bogus.getContent()
    // 传 file:// 时不应发生"恢复到该地址"的导航；页面停在容器自己的起始页是正常的。
    // 真正要断言的是：它没有被当成可恢复目标（已在检查 0 覆盖），这里只确认会话仍可用。
    check(
      "传 file:// 时不影响会话可用性（降级为容器起始页）",
      typeof bogusSnapshot.url === "string" && bogusSnapshot.url.length > 0,
      `url=${bogusSnapshot.url}`,
    )
    await bogus.close()
  } catch (err) {
    check("传 file:// 时不影响会话可用性", false, String(err && err.message))
  }

  // ── 5) 公网 https 目标（默认跳过；容器不一定有直连外网）──────────────────
  if (process.env.PROBE_EXTERNAL === "1") {
    try {
      const ext = await newSession(`${sessionId}-ext`, "bp-probe-url-restore", {
        initialUrl: "https://example.com/",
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
  } else {
    console.log("SKIP | 公网目标同样可恢复（PROBE_EXTERNAL!=1；容器无直连外网时该项只会稳定超时）")
  }

  const failed = results.filter((r) => r.state === "FAIL").length
  console.log(`[probe] 结论: ${failed === 0 ? "ALL PASS" : `FAIL(${failed})`} 用时 ${Date.now() - started}ms`)
  process.exit(failed === 0 ? 0 : 1)
}

main().catch((err) => {
  console.error("[probe] 未捕获异常:", err)
  process.exit(1)
})
