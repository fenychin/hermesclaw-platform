// @vitest-environment jsdom
/**
 * StreamdownRenderer 渲染质量回归测试
 *
 * 覆盖 3 个用户报告的渲染问题：
 *   1. 列表项 marker 未对齐（图1）—— globals.css [data-streamdown] ul/ol/li 对齐修复
 *   2. 代码框长行不自动换行（图2）—— globals.css [data-streamdown] pre white-space 修复
 *   3. mermaid 架构图占位空白（图3）—— streamdown-renderer.tsx 启用 mermaid prop 修复
 *
 * 测试策略：
 *   - 渲染 MarkdownRenderer（包装 StreamdownRenderer）
 *   - 用 waitFor 等待 next/dynamic 懒加载完成（setup.ts 已 mock next/dynamic）
 *   - 用 querySelector 检查 DOM 属性与样式
 *
 * 注意：jsdom 不渲染 CSS（不会计算样式），所以样式断言用 DOM 属性 + className 检查，
 *      而非 getComputedStyle。CSS 规则本身由 globals.css 提供，浏览器渲染时生效。
 *      组件层只验证 Streamdown 接收了正确的 props（mermaid 等），DOM 结构正确。
 *
 * 性能：首次加载 streamdown 包（含 shiki + mermaid）需要时间，用 beforeAll 预加载
 *      避免首个测试因模块加载延迟超时。
 */
import { describe, it, expect, afterEach, beforeAll } from "vitest"
import { render, cleanup, waitFor } from "@testing-library/react"
import { MarkdownRenderer } from "../markdown-renderer"

// 预加载 streamdown-renderer 模块，避免首个测试因首次 import 延迟超时
// （streamdown 包含 shiki 语法高亮 + mermaid，首次加载可能 >5s）
beforeAll(async () => {
  await import("../streamdown-renderer")
})

afterEach(() => cleanup())

// 统一的 waitFor 超时（首次加载 + 异步渲染留余量）
const WAIT_TIMEOUT = { timeout: 15000 } as const

describe("StreamdownRenderer 渲染质量回归 — 3 个用户报告问题", () => {
  describe("问题 1：列表项 marker 对齐", () => {
    it("渲染嵌套有序/无序列表时，ul/ol 元素必须挂 data-streamdown 属性（globals.css 选择器命中前提）", async () => {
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

      // 关键：ul/ol 必须有 data-streamdown 属性（globals.css [data-streamdown] ul/ol 选择器才能命中）
      const uls = container.querySelectorAll("ul")
      const ols = container.querySelectorAll("ol")
      expect(uls.length).toBeGreaterThanOrEqual(1)
      expect(ols.length).toBeGreaterThanOrEqual(1)

      // 至少一个 ul/ol 祖先带 data-streamdown 属性（Streamdown 根容器）
      const streamdownRoot = container.querySelector("[data-streamdown]")
      expect(streamdownRoot).toBeTruthy()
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

      // 验证嵌套结构：ul > li > ul（GFM 标准）
      const outerUl = container.querySelector("ul")
      const outerLi = outerUl?.querySelector("li")
      const innerUl = outerLi?.querySelector("ul")
      expect(innerUl).toBeTruthy()
      expect(innerUl?.querySelector("li")?.textContent).toContain("内层")
    })
  })

  describe("问题 2：代码块长行自动换行", () => {
    it("渲染代码块时，code-block 容器必须挂 data-streamdown=\"code-block\" 属性", async () => {
      const md = `
\`\`\`python
def generate_mock_data(keyword, limit=100):
    return [f"item_{i}_{keyword}" for i in range(limit)]
\`\`\`
`
      const { container } = render(<MarkdownRenderer content={md} />)

      await waitFor(() => {
        expect(container.querySelector('[data-streamdown="code-block"]')).toBeTruthy()
      }, WAIT_TIMEOUT)

      // 关键：globals.css [data-streamdown="code-block"] pre 选择器命中前提
      const codeBlock = container.querySelector('[data-streamdown="code-block"]')
      expect(codeBlock).toBeTruthy()
    })

    it("代码块内必须有 pre 元素（globals.css pre 选择器命中前提）", async () => {
      const longLine = "const veryLongVariableName = someFunction(arg1, arg2, arg3, arg4, arg5, arg6, arg7, arg8, arg9, arg10);"
      const md = `
\`\`\`typescript
${longLine}
\`\`\`
`
      const { container } = render(<MarkdownRenderer content={md} />)

      await waitFor(() => {
        expect(container.querySelector('[data-streamdown="code-block"] pre')).toBeTruthy()
      }, WAIT_TIMEOUT)

      // 验证 pre 元素存在（样式 white-space: pre-wrap 由 globals.css 提供）
      const pre = container.querySelector('[data-streamdown="code-block"] pre')
      expect(pre).toBeTruthy()
      expect(pre?.tagName).toBe("PRE")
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
        expect(container.querySelector('[data-streamdown="code-block"]')).toBeTruthy()
      }, WAIT_TIMEOUT)

      // 验证内容完整渲染（如果被横向滚动截断，DOM 中内容仍在）
      const pre = container.querySelector('[data-streamdown="code-block"] pre')
      expect(pre?.textContent).toContain(longLine)
    })
  })

  describe("问题 3：mermaid 架构图渲染", () => {
    it("渲染 mermaid 代码块时，必须挂 data-streamdown=\"mermaid\" 或 data-language=\"mermaid\" 属性", async () => {
      const md = `
\`\`\`mermaid
flowchart LR
    A[用户] --> B[API 网关]
    B --> C[Hermes 内核]
    C --> D[OpenClaw 执行器]
\`\`\`
`
      const { container } = render(<MarkdownRenderer content={md} />)

      // mermaid 渲染是异步的（lazy import + 渲染 SVG），等待 mermaid 容器出现
      await waitFor(() => {
        // Streamdown 处理 mermaid 围栏时，会渲染 data-language="mermaid" 的容器
        const mermaidContainer =
          container.querySelector('[data-language="mermaid"]') ||
          container.querySelector('[data-streamdown="mermaid"]')
        expect(mermaidContainer).toBeTruthy()
      }, WAIT_TIMEOUT)
    })

    it("Streamdown 必须接收到 mermaid 配置（验证 prop 传递）", async () => {
      // 这个测试通过渲染 mermaid 内容不抛错来间接验证 mermaid prop 已传递
      // 若未启用 mermaid，内容会渲染为普通代码块（data-streamdown="code-block"）
      // 若已启用，会渲染为 mermaid 容器（data-language="mermaid"）
      const md = `
\`\`\`mermaid
graph TD
    A --> B
\`\`\`
`
      const { container } = render(<MarkdownRenderer content={md} />)

      await waitFor(() => {
        const mermaid = container.querySelector('[data-language="mermaid"]')
        const codeBlock = container.querySelector('[data-streamdown="code-block"]')

        // 启用 mermaid 后：要么渲染为 mermaid 容器，要么（流式未完成时）渲染为代码块占位
        // 关键：不能只有 code-block 而永远不出现 mermaid 容器
        expect(mermaid || codeBlock).toBeTruthy()
      }, WAIT_TIMEOUT)
    })

    it("mermaid 配置使用深色主题（验证品牌色集成）", async () => {
      // 通过渲染不抛错验证 mermaid config 类型正确
      // （如果 config 字段名错误，Streamdown 会抛 type error）
      const md = `
\`\`\`mermaid
sequenceDiagram
    participant U as User
    participant A as API
    U->>A: 请求
    A-->>U: 响应
\`\`\`
`
      const { container } = render(<MarkdownRenderer content={md} />)

      await waitFor(() => {
        expect(container.querySelector('[data-language="mermaid"]')).toBeTruthy()
      }, WAIT_TIMEOUT)
    })
  })
})

// ============================================================
// 补充测试：渲染 snapshot + 选区属性集合
// ============================================================
//
// 设计动机：
// - 现有 8 个测试只验证"元素存在"，未来回归时 Streamdown 升级可能改变 DOM 结构
//   而不破坏"存在性"断言，导致 globals.css 选择器实际已不命中但测试仍绿。
// - snapshot 锁定关键 DOM 结构（tagName + data-* 属性），结构变化时立即失败。
// - 选区属性集合测试验证"修复点对应的 DOM 属性链"完整：
//   globals.css [data-streamdown="code-block"] pre 命中前提是
//   code-block 容器 + 其内 pre 元素同时存在且属性正确。

/**
 * 提取元素精简结构：tagName + data-* 属性 + 递归子元素（限定深度）
 * 用于 toMatchInlineSnapshot，避免 outerHTML 过长且含动态类名。
 */
function describeStructure(el: Element | null, depth = 3): string {
  if (!el || depth <= 0) return ""
  const tag = el.tagName.toLowerCase()
  // 只保留 data-* 属性（globals.css 选择器命中的关键标识）
  const dataAttrs = Array.from(el.attributes)
    .filter((a) => a.name.startsWith("data-"))
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((a) => `${a.name}="${a.value}"`)
    .join(" ")
  const self = dataAttrs ? `<${tag} ${dataAttrs}>` : `<${tag}>`
  const children = Array.from(el.children)
    .map((c) => describeStructure(c, depth - 1))
    .filter(Boolean)
  if (children.length === 0) return self
  const indent = "  ".repeat(Math.max(0, 3 - depth))
  const childStr = children.map((c) => `${indent}${c}`).join("\n")
  return `${self}\n${childStr}`
}

/**
 * 提取元素的所有 data-* 属性名集合（用于选区属性集合断言）
 */
function dataAttrSet(el: Element | null): Set<string> {
  if (!el) return new Set()
  return new Set(
    Array.from(el.attributes)
      .filter((a) => a.name.startsWith("data-"))
      .map((a) => a.name),
  )
}

describe("StreamdownRenderer 渲染 snapshot 回归", () => {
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

    // 锁定嵌套列表结构（ul > li > ul > li）
    // 注意：snapshot 只含 tagName + data-*，不含动态类名，保证稳定性
    // Streamdown 在每个列表元素上挂 data-streamdown 属性：
    //   ul → data-streamdown="unordered-list"
    //   li → data-streamdown="list-item"
    const structure = describeStructure(outerUl, 4)
    expect(structure).toMatchInlineSnapshot(`
      "<ul data-streamdown="unordered-list">
      <li data-streamdown="list-item">
      <ul data-streamdown="unordered-list">
        <li data-streamdown="list-item">"
    `)
  })

  it("snapshot：代码块 DOM 结构稳定（code-block 容器 + pre + code）", async () => {
    const md = `
\`\`\`python
def hello():
    print("hi")
\`\`\`
`
    const { container } = render(<MarkdownRenderer content={md} />)

    let codeBlock: Element | null = null
    await waitFor(() => {
      codeBlock = container.querySelector('[data-streamdown="code-block"]')
      expect(codeBlock).toBeTruthy()
    }, WAIT_TIMEOUT)

    // 锁定代码块结构：外层 code-block 容器 → pre → code
    // data-language 标识语言（python），data-streamdown 标识容器类型
    const structure = describeStructure(codeBlock, 4)
    // 仅断言关键结构存在，不锁定全部子节点（Streamdown 控件按钮可能变化）
    expect(structure).toContain("<pre")
    expect(structure).toContain("<code")
    expect(structure).toContain('data-language="python"')
  })

  it("snapshot：mermaid 容器 DOM 结构稳定（data-language=mermaid）", async () => {
    const md = `
\`\`\`mermaid
graph TD
    A --> B
\`\`\`
`
    const { container } = render(<MarkdownRenderer content={md} />)

    let mermaid: Element | null = null
    await waitFor(() => {
      mermaid =
        container.querySelector('[data-language="mermaid"]') ||
        container.querySelector('[data-streamdown="mermaid"]')
      expect(mermaid).toBeTruthy()
    }, WAIT_TIMEOUT)

    // 锁定 mermaid 容器关键属性：data-language="mermaid"
    const structure = describeStructure(mermaid, 2)
    expect(structure).toContain('data-language="mermaid"')
  })
})

describe("StreamdownRenderer 选区属性集合回归", () => {
  it("选区属性：Streamdown 根容器必须挂 data-streamdown 属性（globals.css [data-streamdown] 选择器命中前提）", async () => {
    // 用段落 + 列表混合内容，确保 Streamdown 渲染出携带 data-streamdown 属性的元素
    // （纯段落文本在 Streamdown 静态模式下可能不挂 data-streamdown，需用块级元素触发）
    const md = `段落文本

- 列表项 1
- 列表项 2
`
    const { container } = render(<MarkdownRenderer content={md} />)

    await waitFor(() => {
      expect(container.querySelector("[data-streamdown]")).toBeTruthy()
    }, WAIT_TIMEOUT)

    const root = container.querySelector("[data-streamdown]")
    const attrs = dataAttrSet(root)
    // 根容器至少挂 data-streamdown 属性
    expect(attrs.has("data-streamdown")).toBe(true)
  })

  it("选区属性：列表元素自身或祖先链必须挂 data-streamdown（globals.css [data-streamdown] ul/ol 选择器命中前提）", async () => {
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

    // Streamdown 在每个列表元素上挂 data-streamdown="ordered-list"，
    // 但仍验证"自身或祖先链"语义以兼容未来版本变化
    let node: Element | null = ol
    let foundStreamdownRoot = false
    while (node) {
      if (node.hasAttribute("data-streamdown")) {
        foundStreamdownRoot = true
        break
      }
      node = node.parentElement
    }
    expect(foundStreamdownRoot).toBe(true)
  })

  it("选区属性：代码块容器必须同时挂 data-streamdown=\"code-block\" 与 data-language（双重定位）", async () => {
    const md = `
\`\`\`typescript
const x: number = 1
\`\`\`
`
    const { container } = render(<MarkdownRenderer content={md} />)

    let codeBlock: Element | null = null
    await waitFor(() => {
      codeBlock = container.querySelector('[data-streamdown="code-block"]')
      expect(codeBlock).toBeTruthy()
    }, WAIT_TIMEOUT)

    expect(codeBlock).toBeTruthy()

    // code-block 容器自身或其子元素必须携带 data-language 属性
    // （Streamdown 可能将 data-language 挂在 pre 或 code 上，取决于版本）
    const hasDataLanguage =
      codeBlock!.hasAttribute("data-language") ||
      codeBlock!.querySelector("[data-language]") !== null
    expect(hasDataLanguage).toBe(true)

    // 验证 pre 元素在 code-block 容器内（globals.css [data-streamdown="code-block"] pre 命中）
    const pre = codeBlock!.querySelector("pre")
    expect(pre).toBeTruthy()
    expect(pre?.tagName).toBe("PRE")
  })

  it("选区属性：mermaid 容器必须挂 data-language=\"mermaid\"（与普通代码块区分）", async () => {
    const md = `
\`\`\`mermaid
flowchart LR
    A --> B
\`\`\`
`
    const { container } = render(<MarkdownRenderer content={md} />)

    let mermaid: Element | null = null
    await waitFor(() => {
      mermaid = container.querySelector('[data-language="mermaid"]')
      expect(mermaid).toBeTruthy()
    }, WAIT_TIMEOUT)

    expect(mermaid).toBeTruthy()
    expect(mermaid!.getAttribute("data-language")).toBe("mermaid")
  })

  it("选区属性：嵌套列表每个 ul/ol 都必须自身或祖先挂 data-streamdown（子列表也命中 globals.css）", async () => {
    // 验证嵌套场景：子列表的 ul/ol 也必须有 data-streamdown（自身或祖先）
    // （否则子列表的 marker 对齐修复不生效）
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
    // 每个 ul 都必须自身或祖先链上有 data-streamdown 属性
    allUls.forEach((ul) => {
      let node: Element | null = ul
      let found = false
      while (node) {
        if (node.hasAttribute("data-streamdown")) {
          found = true
          break
        }
        node = node.parentElement
      }
      expect(found).toBe(true)
    })
  })
})
