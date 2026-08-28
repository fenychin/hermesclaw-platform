import { describe, expect, it } from "vitest"
import { repairStreamingMarkdown, truncateStreamingPreview } from "../streaming-markdown"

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

  it("truncates long previews at a line boundary and closes transient fences", () => {
    const content = `${"line\n".repeat(30)}\`\`\`python\n${"x".repeat(1200)}`
    const result = truncateStreamingPreview(content, 1000)
    expect(result.length).toBeLessThanOrEqual(1010)
    expect(result.endsWith("\n```")).toBe(true)
    expect(result).not.toContain("print('incomplete')")
  })

})
