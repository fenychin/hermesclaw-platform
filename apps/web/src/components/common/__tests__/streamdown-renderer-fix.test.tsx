// @vitest-environment jsdom
/**
 * StreamdownRenderer 渲染能力修复回归测试（react-markdown 替代方案）
 *
 * 覆盖用户报告的 2 个问题：
 *   1. Streamdown 渲染器没有正常处理未闭合 Markdown、流式块、GFM 表格、
 *      代码高亮、数学公式和基础安全限制
 *   2. Streamdown 渲染器代码框内没有正确生成 python 等代码块交互
 *
 * 修复方案：
 *   - 从 @streamdown/streamdown 迁移到 react-markdown + remark-gfm +
 *     remark-math + rehype-katex + rehype-highlight
 *   - 根因：Streamdown 2.5.0 代码块换行符丢失 bug（content 有 34 个换行符，
 *     DOM pre/code 只剩 1 个），确认是库本身问题
 *
 * 测试策略：
 *   - 渲染 MarkdownRenderer（包装 StreamdownRenderer）
 *   - 用 querySelector 检查 DOM 属性与结构
 */
import { describe, it, expect, afterEach } from "vitest"
import { render, cleanup, waitFor } from "@testing-library/react"
import { MarkdownRenderer } from "../markdown-renderer"

afterEach(() => cleanup())

const WAIT_TIMEOUT = { timeout: 15000 } as const

// ============================================================
// 问题 1：数学公式渲染（remark-math + rehype-katex）
// ============================================================
describe("StreamdownRenderer 数学公式渲染", () => {
  it("块级公式 $$...$$ 渲染为 KaTeX 容器（.katex 或 .katex-display）", async () => {
    const md = `
$$
E = mc^2
$$
`
    const { container } = render(<MarkdownRenderer content={md} />)

    await waitFor(() => {
      const katex = container.querySelector(".katex, .katex-display")
      expect(katex).toBeTruthy()
    }, WAIT_TIMEOUT)
  }, 20000)

  it("行内公式 $...$ 渲染为 KaTeX", async () => {
    const md = `当 $a \\ne 0$ 时，方程 $ax^2 + bx + c = 0$ 的解为`
    const { container } = render(<MarkdownRenderer content={md} />)

    await waitFor(() => {
      const katex = container.querySelector(".katex")
      expect(katex).toBeTruthy()
    }, WAIT_TIMEOUT)
  })

  it("复杂公式（矩阵、求和）不崩溃且渲染为 KaTeX", async () => {
    const md = `
$$
\\begin{bmatrix} 1 & 2 \\\\ 3 & 4 \\end{bmatrix}
\\sum_{i=1}^{n} i = \\frac{n(n+1)}{2}
$$
`
    const { container } = render(<MarkdownRenderer content={md} />)

    await waitFor(() => {
      const katex = container.querySelector(".katex")
      expect(katex).toBeTruthy()
    }, WAIT_TIMEOUT)
  })
})

// ============================================================
// 问题 2：代码块换行符保留（核心修复）
// ============================================================
describe("StreamdownRenderer 代码块换行符保留", () => {
  it("python 代码块保留所有换行符（核心 bug 修复验证）", async () => {
    const codeLines = [
      "def calculate_fob():",
      '    print("=== FOB 价格计算器 ===")',
      "    try:",
      '        goods_cost = float(input("货物成本 (出厂价)："))',
      '        inland_freight = float(input("内陆运费："))',
      "        fob_price = goods_cost + inland_freight",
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
      expect(codeEl!.textContent).toContain("def calculate_fob():")
      expect(codeEl!.textContent).toContain('print("=== FOB 价格计算器 ===")')
      expect(codeEl!.textContent).toContain("if __name__")
    }, WAIT_TIMEOUT)
  })

  it("多行代码块行数与输入一致（不丢失换行）", async () => {
    const code = "line1\nline2\nline3\nline4\nline5"
    const md = `\`\`\`javascript\n${code}\n\`\`\``
    const { container } = render(<MarkdownRenderer content={md} />)

    await waitFor(() => {
      const codeEl = container.querySelector("code")
      expect(codeEl).toBeTruthy()
      const newlines = (codeEl!.textContent?.match(/\n/g) || []).length
      expect(newlines).toBeGreaterThanOrEqual(4)
    }, WAIT_TIMEOUT)
  })
})

// ============================================================
// 问题 2：代码块语法高亮（rehype-highlight）
// ============================================================
describe("StreamdownRenderer 代码块语法高亮", () => {
  it("python 代码块产生 highlight.js 高亮（.hljs 类", async () => {
    const md = `
\`\`\`python
def hello():
    return "world"
\`\`\`
`
    const { container } = render(<MarkdownRenderer content={md} />)

    await waitFor(() => {
      const code = container.querySelector("code.hljs")
      expect(code).toBeTruthy()
      const spans = code!.querySelectorAll("span.hljs-keyword, span.hljs-string, span.hljs-built_in")
      expect(spans.length).toBeGreaterThan(0)
    }, WAIT_TIMEOUT)
  })

  it("typescript 代码块正确高亮", async () => {
    const md = `
\`\`\`typescript
function greet(name: string): string {
  return \`Hello, \${name}!\`
}
\`\`\`
`
    const { container } = render(<MarkdownRenderer content={md} />)

    await waitFor(() => {
      const code = container.querySelector("code.hljs")
      expect(code).toBeTruthy()
      expect(code!.textContent).toContain("greet")
      expect(code!.className).toContain("language-typescript")
    }, WAIT_TIMEOUT)
  })

  it("代码块内容完整渲染（不丢失字符）", async () => {
    const code = `const x = [1, 2, 3].map(n => n * 2)`
    const md = `
\`\`\`javascript
${code}
\`\`\`
`
    const { container } = render(<MarkdownRenderer content={md} />)

    await waitFor(() => {
      const codeEl = container.querySelector("code")
      expect(codeEl?.textContent).toContain("const x")
      expect(codeEl?.textContent).toContain("[1, 2, 3]")
      expect(codeEl?.textContent).toContain("map(n => n * 2)")
    }, WAIT_TIMEOUT)
  })
})

// ============================================================
// 问题 1：GFM 表格（remark-gfm）
// ============================================================
describe("StreamdownRenderer GFM 表格", () => {
  it("完整 GFM 表格渲染为 table > thead > tbody 结构", async () => {
    const md = `
| 名称 | 值 | 单位 |
|---|---|---|
| A | 100 | kg |
| B | 200 | m |
`
    const { container } = render(<MarkdownRenderer content={md} />)

    await waitFor(() => {
      const table = container.querySelector("table")
      expect(table).toBeTruthy()
      const scroll = container.querySelector('[data-testid="markdown-table-scroll"]')
      expect(scroll?.className).toContain("overflow-x-auto")
      const thead = table!.querySelector("thead")
      expect(thead).toBeTruthy()
      const tbody = table!.querySelector("tbody")
      expect(tbody).toBeTruthy()
      const headerCells = thead!.querySelectorAll("th")
      expect(headerCells.length).toBe(3)
      const rows = tbody!.querySelectorAll("tr")
      expect(rows.length).toBe(2)
      const cell = container.querySelector("td")
      expect(cell?.className).toContain("break-words")
    }, WAIT_TIMEOUT)
  })
})

describe("StreamdownRenderer 代码块单线框版式", () => {
  it("renders code inside a single outer border without a nested inner border", async () => {
    const md = `
\`\`\`typescript
const value: number = 1
\`\`\`
`
    const { container } = render(<MarkdownRenderer content={md} />)

    await waitFor(() => {
      expect(container.querySelector(".markdown-code-pre")).toBeTruthy()
    }, WAIT_TIMEOUT)

    const codePre = container.querySelector(".markdown-code-pre")
    // Single-frame design: the inner pre must not add another border.
    expect(codePre?.className).not.toContain("border")
    const outer = codePre?.parentElement
    expect(outer?.className).toContain("border")
    expect(outer?.className).toContain("overflow-hidden")
  })
})

// ============================================================
// 问题 1：基础安全限制
// ============================================================
describe("StreamdownRenderer 基础安全限制", () => {
  it("script 标签被拦截（不执行）", async () => {
    const md = `<script>alert("xss")</script>普通文本`
    const { container } = render(<MarkdownRenderer content={md} />)

    await waitFor(() => {
      const script = container.querySelector("script")
      expect(script).toBeNull()
      expect(container.textContent).toContain("普通文本")
    }, WAIT_TIMEOUT)
  })

  it("iframe 标签被拦截", async () => {
    const md = `<iframe src="https://evil.com"></iframe>文本`
    const { container } = render(<MarkdownRenderer content={md} />)

    await waitFor(() => {
      const iframe = container.querySelector("iframe")
      expect(iframe).toBeNull()
    }, WAIT_TIMEOUT)
  })
})

// ============================================================
// 源码契约：确保关键配置不被回退
// ============================================================
describe("StreamdownRenderer 修复契约（源码扫描）", () => {
  it("streamdown-renderer.tsx 必须导入 react-markdown", async () => {
    const fs = await import("fs")
    const path = await import("path")
    const src = fs.readFileSync(
      path.resolve(__dirname, "../streamdown-renderer.tsx"),
      "utf-8",
    )
    expect(src).toMatch(/react-markdown/)
  })

  it("streamdown-renderer.tsx 必须导入 remark-gfm", async () => {
    const fs = await import("fs")
    const path = await import("path")
    const src = fs.readFileSync(
      path.resolve(__dirname, "../streamdown-renderer.tsx"),
      "utf-8",
    )
    expect(src).toMatch(/remark-gfm/)
  })

  it("streamdown-renderer.tsx 必须导入 rehype-highlight", async () => {
    const fs = await import("fs")
    const path = await import("path")
    const src = fs.readFileSync(
      path.resolve(__dirname, "../streamdown-renderer.tsx"),
      "utf-8",
    )
    expect(src).toMatch(/rehype-highlight/)
  })

  it("streamdown-renderer.tsx 必须导入 remark-math + rehype-katex", async () => {
    const fs = await import("fs")
    const path = await import("path")
    const src = fs.readFileSync(
      path.resolve(__dirname, "../streamdown-renderer.tsx"),
      "utf-8",
    )
    expect(src).toMatch(/remark-math/)
    expect(src).toMatch(/rehype-katex/)
  })
})

// ============================================================
// 来源标注链接配色（2026-11-11 紫色刺眼修复）
// 深度研究报告正文/表格中密集出现的 [来源N](url) 链接，
// 必须渲染为 muted-foreground 浅灰色，不得使用品牌紫 text-brand。
// 根因：Markdown 链接 [来源2](url) 渲染后的锚文本是「来源2」（无方括号），
// 旧正则 ^\[来源\d+\]$ 永远失配 → 全部落到 text-brand。
// [长期红线] 来源标注链接保持浅灰可读色，禁止回退为品牌紫。
// ============================================================
describe("来源标注链接配色（浅灰，非品牌紫）", () => {
  it("无括号锚文本「来源2」渲染为浅灰 muted-foreground", async () => {
    const md = `扩散潮涌向应用层 [来源2](https://example.com/a) 与 [来源3](https://example.com/b)。`
    const { container } = render(<MarkdownRenderer content={md} />)
    await waitFor(() => {
      const links = container.querySelectorAll("a")
      expect(links.length).toBe(2)
    }, WAIT_TIMEOUT)
    const links = Array.from(container.querySelectorAll("a"))
    for (const a of links) {
      expect(a.className).toContain("text-muted-foreground")
      expect(a.className).not.toContain("text-brand")
    }
  }, 20000)

  it("带空格/括号变体（来源 12、[来源5]、来源[7]）同样命中浅灰", async () => {
    const md = [
      `带空格 [来源 12](https://example.com/s) 变体。`,
      `直出括号 [[来源5]](https://example.com/p) 变体。`,
      `内嵌括号 [来源[7]](https://example.com/q) 变体。`,
    ].join("\n\n")
    const { container } = render(<MarkdownRenderer content={md} />)
    await waitFor(() => {
      expect(container.querySelectorAll("a").length).toBe(3)
    }, WAIT_TIMEOUT)
    const links = Array.from(container.querySelectorAll("a"))
    for (const a of links) {
      expect(a.className).toContain("text-muted-foreground")
      expect(a.className).not.toContain("text-brand")
    }
  }, 20000)

  it("普通外链（非来源标注）保持品牌色不变", async () => {
    const md = `参见 [官方文档](https://example.com/docs)。`
    const { container } = render(<MarkdownRenderer content={md} />)
    await waitFor(() => {
      expect(container.querySelectorAll("a").length).toBe(1)
    }, WAIT_TIMEOUT)
    const a = container.querySelector("a")!
    expect(a.className).toContain("text-brand")
    expect(a.className).not.toContain("text-muted-foreground")
  }, 20000)
})
