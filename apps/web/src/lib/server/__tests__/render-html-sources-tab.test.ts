/**
 * buildHtmlFromSections 信息来源章节回归测试（2026-09-02 信息源扩展 / C2）
 *
 * 红线：
 * 1. sourceUrls 非空 → 必须出现「信息来源」Tab，编号与正文 [n] 引用标记全局对齐（n = sourceList 下标 + 1）；
 * 2. LLM 不渲染来源，前端确定性渲染——按 论文/监管一手/社区/网络 分层排序，链接带 rel="noopener noreferrer"；
 * 3. 不传 sourceUrls（旧 4 参调用）→ 零变化（向后兼容，不得出现空来源面板）；
 * 4. 非法 URL 不崩溃，降级归入「网络」层。
 */
import { describe, it, expect } from "vitest"
import { buildHtmlFromSections } from "@/lib/server/research/build-html-from-sections"

const SECTIONS = [
  { id: "s1", title: "行业格局", summary: "摘要一 [1]", bullets: ["要点 [2]"] },
  { id: "s2", title: "趋势判断", summary: "摘要二", bullets: [] },
]

const SOURCES = [
  "https://arxiv.org/abs/2401.12345", // [1] 论文
  "https://www.sec.gov/Archives/edgar/data/0000320193/000032019326000006/aapl-20260628.htm", // [2] 监管一手
  "https://news.ycombinator.com/item?id=40123456", // [3] 社区
  "https://www.example.com/market-report", // [4] 网络
]

describe("buildHtmlFromSections 信息来源章节 [长期红线]", () => {
  it("sourceUrls 非空：出现信息来源 Tab + hero 计数 chip + 面板说明", () => {
    const html = buildHtmlFromSections(SECTIONS, [], "储能行业研究", undefined, SOURCES)
    expect(html).toContain('for="tab-2">信息来源')
    expect(html).toContain('<span class="chip"><b>4</b> 信息来源</span>')
    expect(html).toContain('<h3 class="panel-title">信息来源</h3>')
    expect(html).toContain("共 4 条真实检索来源")
  })

  it("[n] 编号全局对齐：n = sourceList 下标 + 1，与 LLM 引用标记同一套编号", () => {
    const html = buildHtmlFromSections(SECTIONS, [], "t", undefined, SOURCES)
    const paperPos = html.indexOf('[1]')
    const regPos = html.indexOf('[2]')
    const commPos = html.indexOf('[3]')
    const webPos = html.indexOf('[4]')
    expect(paperPos).toBeGreaterThan(-1)
    expect(regPos).toBeGreaterThan(paperPos)
    expect(commPos).toBeGreaterThan(regPos)
    expect(webPos).toBeGreaterThan(commPos)
  })

  it("按类型分层渲染：论文 → 监管一手 → 社区 → 网络，badge 类正确", () => {
    const html = buildHtmlFromSections(SECTIONS, [], "t", undefined, SOURCES)
    const p = html.indexOf("src-badge-paper")
    const r = html.indexOf("src-badge-reg")
    const c = html.indexOf("src-badge-comm")
    const w = html.indexOf("src-badge-web")
    expect(p).toBeGreaterThan(-1)
    expect(r).toBeGreaterThan(p)
    expect(c).toBeGreaterThan(r)
    expect(w).toBeGreaterThan(c)
    expect(html).toContain(">论文</span>")
    expect(html).toContain(">监管一手</span>")
    expect(html).toContain(">社区</span>")
    expect(html).toContain(">网络</span>")
  })

  it("链接安全属性：target=_blank + rel=noopener noreferrer，display 含域名", () => {
    const html = buildHtmlFromSections(SECTIONS, [], "t", undefined, SOURCES)
    expect(html).toContain('target="_blank" rel="noopener noreferrer"')
    expect(html).toContain("arxiv.org/abs/2401.12345")
    expect(html).toContain("news.ycombinator.com/item?id=40123456")
  })

  it("不传 sourceUrls（旧 4 参调用）：零来源 Tab、零 badge（向后兼容）", () => {
    const html = buildHtmlFromSections(SECTIONS, [], "t")
    expect(html).not.toContain('>信息来源</label>')
    expect(html).not.toContain('panel-title">信息来源')
    expect(html).not.toContain('class="src-badge')
    expect(html.startsWith("<!DOCTYPE")).toBe(true)
  })

  it("sourceUrls 为空数组：同上零变化", () => {
    const html = buildHtmlFromSections(SECTIONS, [], "t", undefined, [])
    expect(html).not.toContain('>信息来源</label>')
    expect(html).not.toContain('panel-title">信息来源')
    expect(html).not.toContain('class="src-badge')
  })

  it("非法 URL 不崩溃：降级归入网络层，display 回退原始字符串", () => {
    const html = buildHtmlFromSections(SECTIONS, [], "t", undefined, ["not a url"])
    expect(html.startsWith("<!DOCTYPE")).toBe(true)
    expect(html).toContain("src-badge-web")
    expect(html).toContain("[1]")
    expect(html).toContain("not a url")
  })

  it("超长 URL display 截断至 72 字符（69 + …）", () => {
    const longPath = `/${"a".repeat(100)}`
    const html = buildHtmlFromSections(SECTIONS, [], "t", undefined, [`https://www.example.com${longPath}`])
    expect(html).toContain(`www.example.com/${"a".repeat(53)}…`)
  })
})
