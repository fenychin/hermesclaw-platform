// 直接验证 page-client.tsx 是否在浏览器中产生死循环
// 不需要登录：直接看未登录时的状态机（应该停在 AUTH_REQUIRED 卡片上）
import { chromium } from "../../../node_modules/.pnpm/node_modules/playwright-core/index.mjs"
import { writeFileSync } from "node:fs"

const log = []
function step(msg, data) {
  const t = new Date().toISOString().slice(11, 23)
  const line = `[${t}] ${msg}`
  console.log(line, data ?? "")
  log.push(line + (data ? " " + JSON.stringify(data) : ""))
}

const browser = await chromium.launch({ headless: true, args: ["--no-sandbox"] })
const ctx = await browser.newContext()
const page = await ctx.newPage()

const apiCalls = []
page.on("request", (req) => {
  if (req.url().includes("/api/governance/invite-tokens/redeem")) {
    apiCalls.push({ id: apiCalls.length, method: req.method(), url: req.url(), time: Date.now() })
    step("→ API request", { id: apiCalls.length - 1 })
  }
})
page.on("response", async (res) => {
  if (res.url().includes("/api/governance/invite-tokens/redeem")) {
    let body = null
    try { body = await res.text() } catch {}
    const idx = apiCalls.findIndex((c) => !c.responded)
    if (idx >= 0) apiCalls[idx].responded = true
    step("← API response", { status: res.status(), body: body?.slice(0, 150) })
  }
})
page.on("pageerror", (err) => step("pageerror", err.message))
page.on("console", (msg) => {
  if (msg.type() === "error" || msg.type() === "warning") {
    step(`console.${msg.type()}`, msg.text().slice(0, 250))
  }
})

// 用 dummy token 测试未登录场景
const url = "http://localhost:3000/invite/redeem?token=" + encodeURIComponent("dummy_test_token_for_diag")
step("访问 redeem 页", { url })
await page.goto(url, { waitUntil: "domcontentloaded" })
step("DOMContentLoaded", {})

// 等待并轮询
let result = null
for (let i = 0; i < 20; i++) {
  await page.waitForTimeout(500)
  result = await page.evaluate(() => {
    const text = document.body.innerText
    return {
      hasLoading: /正在兑换邀约|正在为您创建/.test(text),
      hasAuthPrompt: /您收到一份测试邀约|登录账户|注册新账户/.test(text),
      hasError: /邮箱未验证|邀约链接无效|邀约已使用|邮箱不匹配|兑换失败/.test(text),
      hasSuccess: /邀约兑换成功|跳转到测试中心/.test(text),
      sample: text.slice(0, 120).replace(/\s+/g, " "),
    }
  })
  step(`t=${(i + 1) * 0.5}s`, result)
  if (result.hasSuccess || result.hasError || result.hasAuthPrompt) break
}

step("==> 总结", {
  final: result,
  apiCallCount: apiCalls.length,
  apiCalls: apiCalls.map((c) => ({ id: c.id, method: c.method, responded: c.responded })),
})

await page.screenshot({ path: "d:/tmp/redeem-diagnose.png", fullPage: true })
writeFileSync("d:/tmp/redeem-diagnose.json", JSON.stringify({ log, apiCalls, result }, null, 2))

await browser.close()
step("Done")
