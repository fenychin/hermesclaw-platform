/**
 * buildHtmlFromSections 输入形状兜底回归测试（2026-09-01 'map' 崩溃防御）
 *
 * 生产缺陷：载荷任何一跳（旧 schema 缓存行 / 新旧模块错位）缺 sections 等数组时，
 * 前端以 "Cannot read properties of undefined (reading 'map')" 硬崩溃。
 * 红线：渲染函数对任何畸形输入都不得抛异常，只允许降级为空面板。
 */
import { describe, it, expect } from "vitest"
import { buildHtmlFromSections } from "@/lib/server/research/build-html-from-sections"

const GOOD_SECTION = {
  id: "s1",
  title: "行业格局",
  summary: "摘要",
  bullets: ["要点一"],
}

describe("buildHtmlFromSections 输入兜底 [长期红线]", () => {
  it("sections 为 undefined：不抛 'map' 崩溃，返回完整 HTML 骨架（空面板降级）", () => {
    const html = buildHtmlFromSections(undefined as never, [], "t")
    expect(html.startsWith("<!DOCTYPE")).toBe(true)
    expect(html).toContain("</html>")
  })

  it("kpiMetrics 为 undefined：不崩溃（'length' 防御）", () => {
    const html = buildHtmlFromSections([GOOD_SECTION], undefined as never, "t")
    expect(html.startsWith("<!DOCTYPE")).toBe(true)
  })

  it("section 缺 bullets / bullets 非数组：不崩溃", () => {
    const html = buildHtmlFromSections(
      [{ ...GOOD_SECTION, bullets: undefined as never }, { ...GOOD_SECTION, bullets: "bad" as never }],
      [],
      "t",
    )
    expect(html.startsWith("<!DOCTYPE")).toBe(true)
  })

  it("table 行畸形（headers/rows 缺失、行非数组）：不崩溃", () => {
    const html = buildHtmlFromSections(
      [
        { ...GOOD_SECTION, table: [{ headers: undefined as never, rows: undefined as never }] },
        { ...GOOD_SECTION, table: [{ headers: ["A"], rows: [undefined as never, ["x"]] }] },
        { ...GOOD_SECTION, table: "bad" as never },
      ],
      [],
      "t",
    )
    expect(html.startsWith("<!DOCTYPE")).toBe(true)
    expect(html).toContain("<td>x</td>")
  })

  it("正常输入：幂等不变（兜底不改变合法渲染结果）", () => {
    const html = buildHtmlFromSections([GOOD_SECTION], [], "t")
    expect(html).toContain("行业格局")
    expect(html).toContain("要点一")
  })
})
