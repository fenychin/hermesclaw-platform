// @vitest-environment node
/**
 * 「恢复上次页面」URL 合法性单测（2026-09-11）
 *
 * 背景：动态浏览器每次建立 VNC 会话都会 /session/acquire —— 物理删除 Cookie 文件并
 * `pkill chromium`，容器随后按 `--start-url=file:///app/start-page.html` 重新拉起。
 * 于是用户每次打开面板都被丢回起始页（用户描述为「经常跳出新页面」）。
 * 修复依赖把一个"上次停留的页面 URL"传给会话并在注入 cookie 后导航回去。
 *
 * 这个判定的正确性直接决定修复是否真的生效：
 *   - 放行 file:///app/start-page.html → 恢复动作等于把用户导回起始页，问题依旧；
 *   - 放行 about:blank → 用户看到空白页，比起始页更糟；
 *   - 放行超长/畸形字符串 → 会被当作导航目标，产生无意义的失败导航。
 */

import { describe, it, expect } from "vitest"
import { isRestorableUrl } from "../vnc-session"

describe("isRestorableUrl", () => {
  it.each([
    "https://example.com",
    "https://www.google.com/search?q=hermesclaw",
    "http://localhost:3000/dashboard",
    "https://mail.qq.com/cgi-bin/frame_html?sid=abc#hash",
  ])("放行可恢复的 http(s) 页面：%s", (url) => {
    expect(isRestorableUrl(url)).toBe(true)
  })

  it.each([
    ["容器起始页", "file:///app/start-page.html"],
    ["隔离清理后的空白页", "about:blank"],
    ["chrome 内部页", "chrome://newtab"],
    ["data URL", "data:text/html,<h1>hi</h1>"],
    ["javascript 伪协议", "javascript:alert(1)"],
    ["相对路径", "/dashboard"],
    ["空字符串", ""],
    ["仅空白", "   "],
  ])("拦截不可恢复的值：%s", (_label, url) => {
    expect(isRestorableUrl(url)).toBe(false)
  })

  it.each([[null], [undefined]])("拦截空值：%s", (url) => {
    expect(isRestorableUrl(url as unknown as string | null | undefined)).toBe(false)
  })

  it("拦截超长 URL（>2048，避免用畸形值当导航目标）", () => {
    expect(isRestorableUrl(`https://example.com/${"a".repeat(2049)}`)).toBe(false)
    // 边界：正好 2048 仍放行
    const exact = `https://example.com/${"a".repeat(2048 - "https://example.com/".length)}`
    expect(exact.length).toBe(2048)
    expect(isRestorableUrl(exact)).toBe(true)
  })
})
