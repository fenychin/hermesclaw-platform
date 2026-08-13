// @ts-nocheck
// 验证：分析询盘工作流完成后不再显示 "执行详情暂不可用" 和 "推理链路加载失败" 提示
import { chromium } from "@playwright/test"

const BASE_URL = "http://localhost:3000"

async function main() {
  const browser = await chromium.launch({ headless: true })
  const context = await browser.newContext({
    locale: "zh-CN",
    viewport: { width: 1280, height: 800 },
  })
  const page = await context.newPage()

  // 登录
  await page.goto(`${BASE_URL}/login`, { waitUntil: "domcontentloaded" })
  await page.waitForSelector('input[type="email"]', { state: "visible", timeout: 30000 })
  await page.fill('input[type="email"]', "admin@hermesclaw.ai")
  await page.fill('input[type="password"]', "admin123456")
  await Promise.all([
    page.waitForURL(/\/workspace/, { timeout: 30000 }),
    page.click('button[type="submit"]'),
  ])

  // 进入 chat
  await page.goto(`${BASE_URL}/workspace/chat`, { waitUntil: "domcontentloaded" })
  await page.waitForTimeout(3000)

  // 点击「分析询盘」卡片
  const cardBtn = page.getByRole("button", { name: /分析询盘/ }).first()
  await cardBtn.waitFor({ state: "visible", timeout: 15000 })
  await cardBtn.click()
  await page.waitForTimeout(1500)

  // 填询盘原文
  await page.locator("textarea[placeholder*='询盘邮件']").first().fill(
    "HI, we are looking for solar inverters 5kW and 10kW hybrid. We need 500 units for our initial trial order."
  )

  // 启动工作流
  await page.locator("button:has-text('启动工作流')").first().click({ force: true })

  // 等待 LLM 完成
  let llmCompleted = false
  for (let i = 0; i < 30; i++) {
    await page.waitForTimeout(5000)
    const status = await page.evaluate(() => {
      const submitBtn = document.querySelector("button[type='button']")
      // 检查 LLM 是否还在流式 (通过查找 input 是否处于 readOnly 状态)
      const textarea = document.querySelector("textarea")
      const isStreaming = textarea?.hasAttribute("readonly")
      const proseCount = document.querySelectorAll(".prose.prose-sm").length
      const proseText = Array.from(document.querySelectorAll(".prose.prose-sm")).map(d => d.innerText).join(" | ")
      return { isStreaming, proseCount, proseTextLength: proseText.length, proseTextEnd: proseText.slice(-200) }
    })
    console.log(`  [${(i + 1) * 5}s] streaming=${status.isStreaming}, proseCount=${status.proseCount}, len=${status.proseTextLength}`)
    if (!status.isStreaming && status.proseTextLength > 500) {
      llmCompleted = true
      break
    }
  }

  // 等额外 5s 确保 projection / trace API 都返回 404
  await page.waitForTimeout(8000)

  // 截图
  await page.screenshot({ path: "test-results/foldable-warnings-test.png", fullPage: false })

  // 检查关键 DOM
  const result = await page.evaluate(() => {
    const fallbackNotices = document.querySelectorAll("[data-testid='projection-fallback-notice']")
    const fallbackTexts = Array.from(fallbackNotices).map(n => n.innerText.trim())
    // 找推理链路面板的错误信息
    const reasoningPanel = document.querySelector("[data-testid='ai-message-reasoning']")
    const reasoningError = reasoningPanel?.querySelector(".text-danger")?.innerText || null
    const reasoningEmpty = reasoningPanel?.innerText.match(/暂无完整推理链路|暂无/g) || []
    return {
      fallbackCount: fallbackNotices.length,
      fallbackTexts,
      reasoningError,
      reasoningEmptyMatches: reasoningEmpty,
    }
  })

  console.log("\n=== 检查结果 ===")
  console.log(`  投影降级提示 (执行详情暂不可用): ${result.fallbackCount} 个`)
  if (result.fallbackCount > 0) {
    for (const t of result.fallbackTexts) console.log(`    - ${t}`)
  }
  console.log(`  推理链路错误: ${result.reasoningError || "(无)"}`)
  console.log(`  推理链路"暂无"匹配: ${result.reasoningEmptyMatches.join(" | ") || "(无)"}`)

  const pass1 = result.fallbackCount === 0
  const pass2 = !result.reasoningError
  const pass3 = result.reasoningEmptyMatches.length > 0 || !result.reasoningError

  console.log(`\n  ${pass1 ? "✅" : "❌"} 投影降级提示已隐藏`)
  console.log(`  ${pass2 ? "✅" : "❌"} 推理链路不再显示"加载失败"`)
  console.log(`  ${pass3 ? "✅" : "❌"} 推理链路空态正确(显示"暂无"或不显示)`)

  await browser.close()
  if (pass1 && pass2 && pass3) {
    console.log("\n✅ 全部通过")
    process.exit(0)
  } else {
    console.log("\n❌ 存在未修复项")
    process.exit(1)
  }
}

main().catch((err) => {
  console.error("错误:", err)
  process.exit(1)
})
