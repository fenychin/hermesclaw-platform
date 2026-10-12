/**
 * 一手专业信息源适配器测试（2026-09-02 信息源扩展）
 *
 * 覆盖：arXiv Atom XML 解析 / Semantic Scholar 被引排序 / OpenAlex 倒排摘要重建 /
 * SEC EDGAR 文档 URL 构造 / Federal Register / HN Algolia 热度排序 /
 * 跨源去重 / 部分失败韧性 / RESTRICTED 查询阻断。
 * 全部通过 stub global fetch 驱动，不发真实网络请求。
 */
import { afterEach, describe, expect, it, vi } from "vitest"
import {
  fanOutPrimarySources,
  searchAcademicSources,
  searchCommunitySources,
  searchRegulatorySources,
} from "../primary-sources"

type Route = { match: RegExp; body: string; status?: number }

function stubFetch(routes: Route[]): ReturnType<typeof vi.fn> {
  const fn = vi.fn(async (input: string | URL | Request) => {
    const url = String(input)
    const route = routes.find((r) => r.match.test(url))
    if (!route) throw new Error(`unexpected fetch: ${url}`)
    return new Response(route.body, { status: route.status ?? 200 })
  })
  vi.stubGlobal("fetch", fn)
  return fn
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("searchAcademicSources", () => {
  it("arXiv Atom XML 解析：[论文] 前缀 + 作者 + 日期 + 摘要", async () => {
    const xml = `<?xml version="1.0"?><feed>
      <entry>
        <id>http://arxiv.org/abs/2401.12345v1</id>
        <title>Solid-State Batteries: A Review</title>
        <published>2024-01-22T18:00:00Z</published>
        <summary>  This paper reviews
          solid-state electrolytes. </summary>
        <author><name>Alice Chen</name></author>
        <author><name>Bob Li</name></author>
      </entry>
    </feed>`
    stubFetch([
      { match: /export\.arxiv\.org/, body: xml },
      { match: /semanticscholar\.org/, body: JSON.stringify({ data: [] }) },
      { match: /api\.openalex\.org/, body: JSON.stringify({ results: [] }) },
    ])
    const out = await searchAcademicSources("solid-state batteries", 4)
    expect(out).toHaveLength(1)
    expect(out[0].title).toBe("[论文] Solid-State Batteries: A Review")
    expect(out[0].url).toBe("http://arxiv.org/abs/2401.12345v1")
    expect(out[0].snippet).toContain("Alice Chen, Bob Li，")
    expect(out[0].snippet).toContain("2024-01-22")
    expect(out[0].sourceType).toBe("paper")
  })

  it("Semantic Scholar：按被引次数降序，优先 openAccessPdf URL", async () => {
    stubFetch([
      { match: /export\.arxiv\.org/, body: "<feed></feed>", status: 500 },
      {
        match: /semanticscholar\.org/,
        body: JSON.stringify({
          data: [
            { title: "Low-cite", year: 2023, citationCount: 3, url: "https://s2.org/low" },
            {
              title: "High-cite",
              year: 2025,
              citationCount: 120,
              url: "https://s2.org/high",
              openAccessPdf: { url: "https://s2.org/high.pdf" },
            },
          ],
        }),
      },
      { match: /api\.openalex\.org/, body: JSON.stringify({ results: [] }) },
    ])
    const out = await searchAcademicSources("energy", 4)
    expect(out.map((r) => r.title)).toEqual(["[论文] High-cite", "[论文] Low-cite"])
    expect(out[0].url).toBe("https://s2.org/high.pdf")
    expect(out[0].snippet).toContain("被引 120 次")
  })

  it("OpenAlex：倒排索引重建摘要按位置拼回，无落地页且无 DOI 的条目跳过", async () => {
    stubFetch([
      { match: /export\.arxiv\.org/, body: "<feed></feed>" },
      { match: /semanticscholar\.org/, body: JSON.stringify({ data: [] }) },
      {
        match: /api\.openalex\.org/,
        body: JSON.stringify({
          results: [
            {
              display_name: "Grid Storage Economics",
              doi: "https://doi.org/10.1234/abc",
              publication_year: 2024,
              cited_by_count: 45,
              abstract_inverted_index: { Grid: [0], storage: [1], wins: [2] },
            },
            { display_name: "No landing", abstract_inverted_index: null },
          ],
        }),
      },
    ])
    const out = await searchAcademicSources("grid storage", 4)
    expect(out).toHaveLength(1)
    expect(out[0].url).toBe("https://doi.org/10.1234/abc")
    expect(out[0].snippet).toContain("Grid storage wins")
  })

  it("跨源去重：同 URL（规范化后）只保留一条；单源失败不阻断其余源（韧性）", async () => {
    const fetchFn = stubFetch([
      { match: /export\.arxiv\.org/, body: "<feed></feed>", status: 500 },
      {
        match: /semanticscholar\.org/,
        body: JSON.stringify({
          data: [{ title: "Dup Paper", year: 2024, citationCount: 9, url: "https://example.org/paper-x" }],
        }),
      },
      {
        match: /api\.openalex\.org/,
        body: JSON.stringify({
          results: [
            {
              display_name: "Dup Paper (OA copy)",
              primary_location: { landing_page_url: "https://example.org/paper-x" },
              cited_by_count: 9,
            },
          ],
        }),
      },
    ])
    const out = await searchAcademicSources("dup", 4)
    expect(out).toHaveLength(1)
    expect(out[0].title).toBe("[论文] Dup Paper")
    // arXiv 失败仍发起过请求（被 500 拒绝）
    expect(fetchFn).toHaveBeenCalled()
  })
})

describe("searchRegulatorySources", () => {
  it("SEC EDGAR：_id 构造文档 URL（accession 去连字符）+ [监管一手] 前缀", async () => {
    stubFetch([
      {
        match: /efts\.sec\.gov/,
        body: JSON.stringify({
          hits: {
            hits: [
              {
                _source: {
                  display_names: ["Apple Inc."],
                  ciks: ["0000320193"],
                  form: "10-K",
                  file_date: "2026-08-01",
                  _id: "0000320193-26-000006:aapl-20260628.htm",
                },
              },
            ],
          },
        }),
      },
      { match: /federalregister\.gov/, body: JSON.stringify({ results: [] }) },
    ])
    const out = await searchRegulatorySources("supply chain", 3)
    expect(out).toHaveLength(1)
    expect(out[0].url).toBe(
      "https://www.sec.gov/Archives/edgar/data/0000320193/000032019326000006/aapl-20260628.htm",
    )
    expect(out[0].title).toContain("[监管一手] Apple Inc. 10-K")
    expect(out[0].sourceType).toBe("regulatory")
  })

  it("Federal Register：机构名 + 标题映射", async () => {
    stubFetch([
      { match: /efts\.sec\.gov/, body: JSON.stringify({ hits: { hits: [] } }) },
      {
        match: /federalregister\.gov/,
        body: JSON.stringify({
          results: [
            {
              title: "Battery Import Tariff Rule",
              html_url: "https://www.federalregister.gov/documents/2026/07/01/x/rule",
              abstract: "Tariff adjustment.",
              publication_date: "2026-07-01",
              agencies: [{ name: "Department of Commerce" }],
            },
          ],
        }),
      },
    ])
    const out = await searchRegulatorySources("tariff", 3)
    expect(out).toHaveLength(1)
    expect(out[0].title).toContain("[监管一手] Battery Import Tariff Rule")
    expect(out[0].snippet).toContain("Department of Commerce")
  })
})

describe("searchCommunitySources", () => {
  it("HN Algolia：无外链回退 item?id，按赞数降序，[社区] 前缀", async () => {
    stubFetch([
      {
        match: /hn\.algolia\.com/,
        body: JSON.stringify({
          hits: [
            { title: "Cold take", objectID: "222", url: null, points: 12, num_comments: 4 },
            { title: "Hot take", objectID: "111", url: "https://blog.example.org/hot", points: 300, num_comments: 88 },
          ],
        }),
      },
    ])
    const out = await searchCommunitySources("batteries", 3)
    expect(out.map((r) => r.title)).toEqual(["[社区] Hot take（HN 300 赞 / 88 评论）", "[社区] Cold take（HN 12 赞 / 4 评论）"])
    expect(out[1].url).toBe("https://news.ycombinator.com/item?id=222")
    expect(out[0].sourceType).toBe("community")
  })
})

describe("fanOutPrimarySources", () => {
  it("RESTRICTED 查询（含 AWS Key 样式值）阻断外发：零 fetch、返回空", async () => {
    const fetchFn = stubFetch([])
    const out = await fanOutPrimarySources("analyze AKIAIOSFODNN7EXAMPLE battery market")
    expect(out).toEqual([])
    expect(fetchFn).not.toHaveBeenCalled()
  })

  it("三类源并行扇出：合并 + 跨类去重 + 结果齐全", async () => {
    stubFetch([
      {
        match: /export\.arxiv\.org/,
        body: `<feed><entry><id>http://arxiv.org/abs/2501.1</id><title>Electrolyte Advances</title><published>2025-01-01T00:00:00Z</published><summary>New electrolyte.</summary><author><name>C. Wu</name></author></entry></feed>`,
      },
      {
        match: /semanticscholar\.org/,
        body: JSON.stringify({ data: [{ title: "S2 Paper", year: 2025, citationCount: 30, url: "https://s2.org/p" }] }),
      },
      { match: /api\.openalex\.org/, body: JSON.stringify({ results: [] }) },
      {
        match: /efts\.sec\.gov/,
        body: JSON.stringify({
          hits: {
            hits: [
              {
                _source: {
                  display_names: ["Tesla Inc."],
                  ciks: ["1318605"],
                  form: "8-K",
                  file_date: "2026-06-30",
                  _id: "0001628280-26-012345:tsla-8k.htm",
                },
              },
            ],
          },
        }),
      },
      { match: /federalregister\.gov/, body: JSON.stringify({ results: [] }) },
      {
        match: /hn\.algolia\.com/,
        body: JSON.stringify({
          hits: [{ title: "Industry thread", objectID: "333", url: "https://news.ycombinator.com/item?id=333", points: 55, num_comments: 20 }],
        }),
      },
    ])
    const out = await fanOutPrimarySources("solid-state battery")
    const types = new Set(out.map((r) => r.sourceType))
    expect(types).toEqual(new Set(["paper", "regulatory", "community"]))
    expect(out.every((r) => r.title.startsWith("[") === true)).toBe(true)
  })
})
