// @vitest-environment jsdom
/**
 * MarkdownRenderer 渲染质量回归测试（react-markdown 替代方案）
 *
 * 覆盖 3 个用户报告的渲染问题：
 *   1. 列表项 marker 未对齐 —— globals.css .markdown-renderer ul/ol/li 对齐修复
 *   2. 代码框长行不自动换行 —— globals.css .markdown-renderer pre white-space 修复
 *   3. 代码块换行符丢失 —— 核心 bug 修复：从 Streamdown 迁移到 react-markdown
 *
 * 测试策略：
 *   - 渲染 MarkdownRenderer（包装 StreamdownRenderer）
 *   - 用 querySelector 检查 DOM 结构与 className
 *
 * 注意：jsdom 不渲染 CSS（不会计算样式），所以样式断言用 DOM 结构 + className 检查，
 *      而非 getComputedStyle。CSS 规则本身由 globals.css 提供，浏览器渲染时生效。
 */
import { describe, it, expect, afterEach } from "vitest"
import { render, cleanup, waitFor } from "@testing-library/react"
import { MarkdownRenderer } from "../markdown-renderer"

afterEach(() => cleanup())

const WAIT_TIMEOUT = { timeout: 15000 } as const

describe("MarkdownRenderer 渲染质量回归 — 用户报告问题", () => {
  describe("问题 1：列表项 marker 对齐", () => {
    it("渲染嵌套有序/无序列表时，列表在 .markdown-renderer 容器内（globals.css 选择器命中前提）", async () => {
      const md = `
- 外层无序 1
  - 内层无序 1
  - 内层无序 2
- 外层无序 2

1. 外层有序 1
   1. 内层有序 1
   2. 内层有序 2
2. 外层有序 2
`
      const { container } = render(<MarkdownRenderer content={md} />)

      await waitFor(() => {
        expect(container.querySelector("ul")).toBeTruthy()
        expect(container.querySelector("ol")).toBeTruthy()
      }, WAIT_TIMEOUT)

      const renderer = container.querySelector(".markdown-renderer")
      expect(renderer).toBeTruthy()

      const uls = container.querySelectorAll("ul")
      const ols = container.querySelectorAll("ol")
      expect(uls.length).toBeGreaterThanOrEqual(1)
      expect(ols.length).toBeGreaterThanOrEqual(1)
    })

    it("嵌套列表层级结构正确：外层 ul 内含 li，li 内含 ul", async () => {
      const md = `
- 外层
  - 内层
`
      const { container } = render(<MarkdownRenderer content={md} />)

      await waitFor(() => {
        expect(container.querySelector("ul li ul")).toBeTruthy()
      }, WAIT_TIMEOUT)

      const outerUl = container.querySelector("ul")
      const outerLi = outerUl?.querySelector("li")
      const innerUl = outerLi?.querySelector("ul")
      expect(innerUl).toBeTruthy()
      expect(innerUl?.querySelector("li")?.textContent).toContain("内层")
    })
  })

  describe("问题 2：代码块长行自动换行", () => {
    it("渲染代码块时，code.hljs 在 .markdown-renderer 容器内（globals.css 选择器命中前提）", async () => {
      const md = `
\`\`\`python
def generate_mock_data(keyword, limit=100):
    return [f"item_{i}_{keyword}" for i in range(limit)]
\`\`\`
`
      const { container } = render(<MarkdownRenderer content={md} />)

      await waitFor(() => {
        expect(container.querySelector("code.hljs")).toBeTruthy()
      }, WAIT_TIMEOUT)

      const renderer = container.querySelector(".markdown-renderer")
      expect(renderer).toBeTruthy()
      const code = renderer?.querySelector("code.hljs")
      expect(code).toBeTruthy()
    })

    it("超长单行代码不丢失内容（验证不被横向滚动截断）", async () => {
      const longLine = "x".repeat(500)
      const md = `
\`\`\`text
${longLine}
\`\`\`
`
      const { container } = render(<MarkdownRenderer content={md} />)

      await waitFor(() => {
        expect(container.querySelector("code")).toBeTruthy()
      }, WAIT_TIMEOUT)

      const code = container.querySelector("code")
      expect(code?.textContent).toContain(longLine)
    })
  })

  describe("问题 3：代码块换行符保留（核心 bug 修复）", () => {
    it("python 代码块保留所有换行符（Streamdown 丢失换行的 bug 修复验证）", async () => {
      const codeLines = [
        "def calculate_fob():",
        '    print("=== FOB 价格计算器 ===")',
        "    try:",
        '        goods_cost = float(input("货物成本 (出厂价)："))',
        '        inland_freight = float(input("内陆运费："))',
        '        customs_fee = float(input("报关费："))',
        "        fob_price = goods_cost + inland_freight + customs_fee",
        '        print(f"\\nFOB 价格：{fob_price:.2f}")',
        "    except ValueError:",
        '        print("输入无效，请输入数字。")',
        "",
        'if __name__ == "__main__":',
        "    calculate_fob()",
      ]
      const code = codeLines.join("\n")
      const md = `\`\`\`python\n${code}\n\`\`\``
      const { container } = render(<MarkdownRenderer content={md} />)

      await waitFor(() => {
        const codeEl = container.querySelector("code")
        expect(codeEl).toBeTruthy()
        const newlines = (codeEl!.textContent?.match(/\n/g) || []).length
        expect(newlines).toBeGreaterThanOrEqual(codeLines.length - 1)
      }, WAIT_TIMEOUT)
    })

    it("代码块内容完整：关键字、字符串、缩进都保留", async () => {
      const md = `
\`\`\`python
def hello():
    """Docstring."""
    name = "world"
    print(f"Hello, {name}!")
    return True
\`\`\`
`
      const { container } = render(<MarkdownRenderer content={md} />)

      await waitFor(() => {
        const code = container.querySelector("code")
        expect(code?.textContent).toContain("def hello():")
        expect(code?.textContent).toContain('"""Docstring."""')
        expect(code?.textContent).toContain('name = "world"')
        expect(code?.textContent).toContain("return True")
      }, WAIT_TIMEOUT)
    })
  })
})

// ============================================================
// 补充测试：DOM 结构 + 选区属性集合
// ============================================================

describe("MarkdownRenderer DOM 结构回归", () => {
  it("snapshot：嵌套列表 DOM 结构稳定（ul > li > ul > li 层级）", async () => {
    const md = `
- 外层
  - 内层
`
    const { container } = render(<MarkdownRenderer content={md} />)

    let outerUl: Element | null = null
    await waitFor(() => {
      outerUl = container.querySelector("ul")
      expect(outerUl).toBeTruthy()
    }, WAIT_TIMEOUT)

    expect(outerUl?.tagName).toBe("UL")
    const li = outerUl?.querySelector(":scope > li")
    expect(li).toBeTruthy()
    const innerUl = li?.querySelector(":scope > ul")
    expect(innerUl).toBeTruthy()
  })

  it("snapshot：代码块 DOM 结构稳定（pre 或 code-block 容器 + code.hljs）", async () => {
    const md = `
\`\`\`python
def hello():
    print("hi")
\`\`\`
`
    const { container } = render(<MarkdownRenderer content={md} />)

    let code: Element | null = null
    await waitFor(() => {
      code = container.querySelector("code.hljs")
      expect(code).toBeTruthy()
    }, WAIT_TIMEOUT)

    expect(code?.tagName).toBe("CODE")
    expect(code?.className).toContain("hljs")
    expect(code?.className).toContain("language-python")
  })
})

describe("MarkdownRenderer 选区属性集合回归", () => {
  it("选区属性：根容器必须挂 .markdown-renderer 类（globals.css 选择器命中前提）", async () => {
    const md = `段落文本

- 列表项 1
- 列表项 2
`
    const { container } = render(<MarkdownRenderer content={md} />)

    await waitFor(() => {
      expect(container.querySelector(".markdown-renderer")).toBeTruthy()
    }, WAIT_TIMEOUT)
  })

  it("选区属性：列表元素祖先链必须有 .markdown-renderer（globals.css .markdown-renderer ul 选择器命中）", async () => {
    const md = `
1. 第一项
2. 第二项
`
    const { container } = render(<MarkdownRenderer content={md} />)

    await waitFor(() => {
      expect(container.querySelector("ol")).toBeTruthy()
    }, WAIT_TIMEOUT)

    const ol = container.querySelector("ol")
    expect(ol).toBeTruthy()

    let node: Element | null = ol
    let foundRenderer = false
    while (node) {
      if (node.classList?.contains("markdown-renderer")) {
        foundRenderer = true
        break
      }
      node = node.parentElement
    }
    expect(foundRenderer).toBe(true)
  })

  it("选区属性：代码块在 .markdown-renderer 容器内（globals.css .markdown-renderer pre 命中）", async () => {
    const md = `
\`\`\`typescript
const x: number = 1
\`\`\`
`
    const { container } = render(<MarkdownRenderer content={md} />)

    let code: Element | null = null
    await waitFor(() => {
      code = container.querySelector("code.hljs")
      expect(code).toBeTruthy()
    }, WAIT_TIMEOUT)

    let node: Element | null = code
    let foundRenderer = false
    while (node) {
      if (node.classList?.contains("markdown-renderer")) {
        foundRenderer = true
        break
      }
      node = node.parentElement
    }
    expect(foundRenderer).toBe(true)
  })

  it("选区属性：嵌套列表每个 ul/ol 祖先链都有 .markdown-renderer（子列表也命中 globals.css）", async () => {
    const md = `
- 外层
  - 内层 1
  - 内层 2
- 外层 2
`
    const { container } = render(<MarkdownRenderer content={md} />)

    await waitFor(() => {
      expect(container.querySelectorAll("ul").length).toBeGreaterThanOrEqual(2)
    }, WAIT_TIMEOUT)

    const allUls = container.querySelectorAll("ul")
    allUls.forEach((ul) => {
      let node: Element | null = ul
      let found = false
      while (node) {
        if (node.classList?.contains("markdown-renderer")) {
          found = true
          break
        }
        node = node.parentElement
      }
      expect(found).toBe(true)
    })
  })
})
