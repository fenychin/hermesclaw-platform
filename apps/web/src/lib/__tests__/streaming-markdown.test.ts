import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import ReactMarkdown from "react-markdown"
import remarkGfm from "remark-gfm"
import { describe, expect, it } from "vitest"
import { repairStreamingMarkdown, truncateStreamingPreview, neutralizeStrayTildes, splitStableSegments } from "../streaming-markdown"

// 与 StreamdownRenderer 生产管线同款的 remark 插件，渲染级断言删除线是否产生
function renderMarkdownHtml(markdown: string): string {
  return renderToStaticMarkup(
    createElement(ReactMarkdown, { remarkPlugins: [remarkGfm] }, markdown),
  )
}

describe("repairStreamingMarkdown", () => {
  it("closes an incomplete code fence without changing complete content", () => {
    const streaming = repairStreamingMarkdown("start\n\n```python\nprint('hello')")
    expect(streaming).toBe("start\n\n```python\nprint('hello')\n```")
    expect(repairStreamingMarkdown("```python\nprint('hello')\n```")).toBe(
      "```python\nprint('hello')\n```",
    )
  })

  it("defers an incomplete table instead of parsing a transient fragment", () => {
    const result = repairStreamingMarkdown("结论\n\n| 名称 | 值 |\n|---|---|\n| A | 10")
    expect(result).not.toContain("| A | 10")
    expect(result).toContain("*表格正在生成，完成后自动显示...*")
  })

  it("keeps a complete table renderable", () => {
    const table = "| 名称 | 值 |\n|---|---|\n| A | 10 |"
    expect(repairStreamingMarkdown(`结论\n\n${table}`)).toBe(`结论\n\n${table}`)
  })

  it("closes transient bold and inline code markers", () => {
    expect(repairStreamingMarkdown("这是 **重点")).toBe("这是 **重点**")
    expect(repairStreamingMarkdown("使用 `npm")).toBe("使用 `npm`")
  })

  it("escapes an unpaired strikethrough delimiter instead of closing at stream end", () => {
    expect(repairStreamingMarkdown("被~~删除的内容")).toBe("被\\~\\~删除的内容")
  })

  it("escapes stray tildes in numeric text without touching valid strikethrough", () => {
    expect(neutralizeStrayTildes("两地温差约 7~10°C")).toBe("两地温差约 7\\~10°C")
    expect(neutralizeStrayTildes("夏令时为 1~12 个小时")).toBe("夏令时为 1\\~12 个小时")
    expect(neutralizeStrayTildes("~~已废弃方案~~")).toBe("~~已废弃方案~~")
  })

  it("leaves tildes inside code fences and inline code untouched", () => {
    expect(neutralizeStrayTildes("```\nx = a~b\n```")).toBe("```\nx = a~b\n```")
    expect(neutralizeStrayTildes("使用 `a~b` 即可")).toBe("使用 `a~b` 即可")
  })

  it("escapes runs of three or more tildes outside code blocks", () => {
    expect(neutralizeStrayTildes("波浪线~~~测试")).toBe("波浪线\\~\\~\\~测试")
  })

  it("is idempotent for already-escaped tildes", () => {
    const once = neutralizeStrayTildes("温差 7~10°C，~~删除~~，`a~b`")
    expect(neutralizeStrayTildes(once)).toBe(once)
  })

  it("keeps streaming output free of accidental strikethrough end to end", () => {
    const streamed = repairStreamingMarkdown("注意生物钟调整，两地温差约 7~10°C，夏令时为 1~12 个小时")
    expect(streamed).not.toContain("~~")
    expect(streamed).toContain("7\\~10°C")
    expect(streamed).toContain("1\\~12 个小时")
  })

  it("truncates long previews at a line boundary and closes transient fences", () => {
    const content = `${"line\n".repeat(30)}\`\`\`python\n${"x".repeat(1200)}`
    const result = truncateStreamingPreview(content, 1000)
    expect(result.length).toBeLessThanOrEqual(1010)
    expect(result.endsWith("\n```")).toBe(true)
    expect(result).not.toContain("print('incomplete')")
  })
})

describe("跨行长删除线防护（流式截图场景重放）", () => {
  // 截图实锤场景：模型思考/正文输出孤立 "~~"（自我否定或 "~约5%" 打字习惯叠加），
  // 奇数闭合在文末追加 "~~" 后，remark-gfm 从 opener 一直划到流末尾，
  // 形成顶部贯穿多段的长删除线；完成态孤立 "~~" 无 closer 不渲染，删除线消失
  it("never lets an unpaired ~~ become a long cross-paragraph strikethrough", () => {
    const streamed = repairStreamingMarkdown(
      "~~先说结论：夏令时导致时差 11~12 个小时\n\n" +
        "两地温差约 7~10°C，酒店价格上浮 ~5%，出行前需要重新核对全部日程安排。",
    )
    expect(streamed).not.toContain("~~")
    expect(streamed).toContain("\\~\\~先说结论")
    expect(streamed).toContain("11\\~12")
    expect(streamed).toContain("7\\~10°C")
  })

  it("renders no <del> element for the unpaired-opener replay end to end", () => {
    const streamed = repairStreamingMarkdown(
      "~~先说结论：夏令时导致时差 11~12 个小时\n\n两地温差约 7~10°C",
    )
    expect(renderMarkdownHtml(streamed)).not.toContain("<del")
  })

  // remark-gfm 不会解析行内代码里的删除线定界符，配对统计必须与其对齐，
  // 否则行内代码里的孤立 "~~" 会误触发文末闭合
  it("ignores ~~ inside inline code when pairing strikethrough delimiters", () => {
    const streamed = repairStreamingMarkdown("删除线语法写作 `~~`，注意与普通文本区分")
    expect(streamed).toContain("`~~`")
    expect(streamed.endsWith("~~")).toBe(false)
    expect(renderMarkdownHtml(streamed)).not.toContain("<del")
  })

  it("keeps valid paired strikethrough renderable during streaming", () => {
    const streamed = repairStreamingMarkdown("旧方案 ~~按需付费~~ 已废弃，改用订阅制")
    expect(streamed).toBe("旧方案 ~~按需付费~~ 已废弃，改用订阅制")
    expect(renderMarkdownHtml(streamed)).toContain("<del>")
  })

  it("escapes the last unpaired opener when one ~~ sits inside inline code and one outside", () => {
    const streamed = repairStreamingMarkdown("语法是 `~~`，另外这个结论 ~~待验证")
    expect(streamed).toContain("`~~`")
    expect(streamed).toContain("\\~\\~待验证")
    expect(renderMarkdownHtml(streamed)).not.toContain("<del")
  })
})

describe("splitStableSegments", () => {
  it("splits plain paragraphs on blank-line boundaries", () => {
    const segments = splitStableSegments("第一段。\n\n第二段。\n\n第三段尾部")
    expect(segments).toEqual(["第一段。", "第二段。", "第三段尾部"])
  })

  it("never splits inside a fenced code block containing blank lines", () => {
    const segments = splitStableSegments("前文。\n\n```python\nx = 1\n\ny = 2\n```\n\n后文。")
    expect(segments).toEqual(["前文。", "```python\nx = 1\n\ny = 2\n```", "后文。"])
  })

  it("never splits inside a $$ math block containing blank lines", () => {
    const segments = splitStableSegments("$$\na = b\n\nc = d\n$$\n\n之后。")
    expect(segments).toEqual(["$$\na = b\n\nc = d\n$$", "之后。"])
  })

  it("keeps a loose ordered list together (numbering must not restart)", () => {
    const segments = splitStableSegments("1. 第一项\n\n2. 第二项\n\n3. 第三项")
    expect(segments).toEqual(["1. 第一项\n\n2. 第二项\n\n3. 第三项"])
  })

  it("keeps a blockquote with blank '>' lines together", () => {
    const segments = splitStableSegments("正文。\n\n> 引用一\n>\n> 引用二\n\n后续。")
    expect(segments).toEqual(["正文。", "> 引用一\n>\n> 引用二", "后续。"])
  })

  it("keeps table rows together", () => {
    const segments = splitStableSegments("说明。\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n结尾。")
    expect(segments).toEqual(["说明。", "| A | B |\n| --- | --- |\n| 1 | 2 |", "结尾。"])
  })

  it("returns a single segment when content has no safe boundaries", () => {
    expect(splitStableSegments("只有一段没有空行的内容")).toEqual(["只有一段没有空行的内容"])
    expect(splitStableSegments("")).toEqual([])
  })

  it("drops blank-only segments while preserving blank lines inside kept segments", () => {
    const segments = splitStableSegments("段落一。\n\n\n\n段落二。")
    expect(segments).toEqual(["段落一。", "段落二。"])
  })

  it("does not close a ``` fence on an inner ~~~ line", () => {
    const segments = splitStableSegments("```\n~~~\n\nx\n```\n\n后文。")
    expect(segments).toEqual(["```\n~~~\n\nx\n```", "后文。"])
  })

  it("keeps the whole document as one segment when a fence is still open (streaming tail)", () => {
    const segments = splitStableSegments("前文。\n\n```python\nx = 1\n\ny = 2")
    expect(segments).toEqual(["前文。", "```python\nx = 1\n\ny = 2"])
  })
})
