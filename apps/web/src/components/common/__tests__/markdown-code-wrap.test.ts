/**
 * v3.44.x-dev 回归测试：代码块英文自动换行
 *
 * 历史问题：AI 工作流（分析询盘/生成开发信/报价单/客户画像）生成的英文
 *   邮件模板/报价说明输出在 markdown code block 中,英文长行不自动换行,
 *   被截断为 "...Complia" 之类不完整字符,用户体验差。
 *
 * 根因:
 *   1. Streamdown 渲染的 <pre> 默认 white-space: pre,不换行
 *   2. .markdown-code-pre 的旧 CSS 只设了 scrollbar 样式,没设 white-space
 *   3. globals.css 中的样式没覆盖到 Streamdown 实际渲染的 pre 元素
 *
 * 修复:
 *   1. streamdown-renderer.tsx 外层 wrapper 加 .markdown-code class
 *   2. globals.css 用后代选择器 .markdown-code pre 应用
 *      white-space: pre-wrap + overflow-wrap: anywhere
 *   3. 保留 .markdown-code-pre 作为历史兼容 selector
 *
 * 严禁:
 *   - 把 white-space: pre 改回,否则英文长行再次溢出
 *   - 删除 .markdown-code wrapper class,否则样式无法穿透到 Streamdown
 *   - 在 Streamdown 的 pre 元素上设 overflow-x: hidden 暴力裁切
 */
import { describe, it, expect } from "vitest"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"

const GLOBALS_CSS_PATH = resolve(__dirname, "../../../app/globals.css")
const STREAMDOWN_RENDERER_PATH = resolve(__dirname, "../streamdown-renderer.tsx")

describe("代码块英文自动换行 (v3.44.x-dev 回归)", () => {
  const css = readFileSync(GLOBALS_CSS_PATH, "utf-8")
  const rendererSource = readFileSync(STREAMDOWN_RENDERER_PATH, "utf-8")

  it("globals.css 必须包含 .markdown-code 后代选择器", () => {
    expect(css).toMatch(/\.markdown-code\s+pre/)
  })

  it("globals.css 必须设置 white-space: pre-wrap", () => {
    expect(css).toMatch(/white-space:\s*pre-wrap/)
  })

  it("globals.css 必须设置 overflow-wrap: anywhere 让超长单词可断行", () => {
    expect(css).toMatch(/overflow-wrap:\s*anywhere/)
  })

  it("streamdown-renderer.tsx 外层 div 必须带 markdown-code class", () => {
    // 用于穿透 Streamdown 的 pre 元素应用换行样式
    expect(rendererSource).toMatch(/markdown-code/)
  })

  it(".markdown-code-pre 历史 selector 仍应保留（向后兼容）", () => {
    // 旧组件可能仍引用 .markdown-code-pre,不能直接删除
    expect(css).toMatch(/\.markdown-code-pre/)
  })
})
