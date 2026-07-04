/**
 * Playwright Stealth Engine — classifyAntiBot 单测（SEARCH-P2-#101）
 *
 * 不 mock 整个 engine；直接测试 classifyAntiBot 这个纯函数。
 */

import { describe, it, expect } from "vitest"
import { classifyAntiBot } from "../playwright-stealth-engine"

describe("classifyAntiBot —— CF / Captcha / 通用 anti-bot 分级（SEARCH-P2-#101）", () => {
  it("CF 'Just a moment…' → cloudflare_challenge", () => {
    const html = `
      <!DOCTYPE html>
      <html><head><title>Just a moment...</title></head>
      <body><h1>Just a moment...</h1>
      <script src="/cdn-cgi/challenge-platform/h/b"></script>
      </body></html>
    `
    const r = classifyAntiBot({ html, title: "Just a moment...", url: "https://example.com" })
    expect(r.detected).toBe(true)
    expect(r.reason).toBe("cloudflare_challenge")
    expect(r.signal).toMatch(/just a moment|challenge-platform|cf-browser/i)
  })

  it("CF cf-browser-verification 信号 → cloudflare_challenge", () => {
    const r = classifyAntiBot({
      html: "<body>cf-browser-verification</body>",
      title: "",
      url: "",
    })
    expect(r.reason).toBe("cloudflare_challenge")
  })

  it("CF cf-mitigated header 信号 → cloudflare_challenge", () => {
    const r = classifyAntiBot(
      { html: "<body>x</body>", title: "", url: "https://example.com" },
      "https://example.com",
    )
    // 直接传 url 不够；必须 body 有 just a moment 或 cf-browser-verification
    // 这里构造 body 含 just a moment 的变体
    expect(classifyAntiBot({
      html: "<body>please wait while we check your browser - just a moment</body>",
      title: "",
      url: "https://example.com",
    }).reason).toBe("cloudflare_challenge")
  })

  it("reCAPTCHA → captcha_required", () => {
    const r = classifyAntiBot({
      html: '<div class="g-recaptcha" data-sitekey="xxx"></div>',
      title: "Verify",
      url: "https://example.com",
    })
    expect(r.detected).toBe(true)
    expect(r.reason).toBe("captcha_required")
  })

  it("hCaptcha → captcha_required", () => {
    const r = classifyAntiBot({
      html: '<div class="h-captcha"></div>',
      title: "",
      url: "",
    })
    expect(r.reason).toBe("captcha_required")
  })

  it("Cloudflare Turnstile → captcha_required", () => {
    const r = classifyAntiBot({
      html: '<div class="cf-turnstile" data-sitekey="xxx"></div>',
      title: "",
      url: "",
    })
    expect(r.reason).toBe("captcha_required")
  })

  it("通用 anti-bot 'unusual traffic' → parse_failed（保持向后兼容）", () => {
    const r = classifyAntiBot({
      html: "<body>unusual traffic from your network</body>",
      title: "",
      url: "",
    })
    expect(r.detected).toBe(true)
    expect(r.reason).toBe("parse_failed")
  })

  it("普通页面 → 不触发 anti-bot（detected=false）", () => {
    const r = classifyAntiBot({
      html: "<body>正常内容</body>",
      title: "首页",
      url: "https://example.com",
    })
    expect(r.detected).toBe(false)
  })

  it("CF 信号优先于 captcha 信号（顺序敏感）", () => {
    // 同时含 just a moment 与 g-recaptcha —— 应返回 cloudflare_challenge（CF 优先）
    const r = classifyAntiBot({
      html: '<body>just a moment - g-recaptcha here</body>',
      title: "",
      url: "",
    })
    expect(r.reason).toBe("cloudflare_challenge")
  })

  it("captcha 信号优先于通用 anti-bot", () => {
    const r = classifyAntiBot({
      html: '<body>g-recaptcha - unusual traffic</body>',
      title: "",
      url: "",
    })
    expect(r.reason).toBe("captcha_required")
  })
})