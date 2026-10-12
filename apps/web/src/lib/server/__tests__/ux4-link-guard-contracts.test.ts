/**
 * UX-4 外链弹窗契约测试。
 *
 * 通过源码扫描确保关键修复不被回退：
 * 1. StreamdownRenderer 启用了 linkSafety 并渲染 ExternalLinkGuardModal
 * 2. 非 Streamdown 场景（研究报告来源、搜索结果、证据 URI）使用 SafeExternalLink 或 ExternalLinkGuardModal
 */
import { describe, it, expect } from "vitest"
import { readFileSync } from "fs"
import { resolve } from "path"

const WEB_ROOT = resolve(__dirname, "../../../..")

function readSrc(relativePath: string): string {
  return readFileSync(resolve(WEB_ROOT, relativePath), "utf-8")
}

describe("UX-4 Streamdown 链接安全契约", () => {
  it("streamdown-renderer.tsx 必须使用 ExternalLinkGuardModal 拦截外链点击", () => {
    const src = readSrc("src/components/common/streamdown-renderer.tsx")
    expect(src).toMatch(/import\s*\{[^}]*ExternalLinkGuardModal[^}]*\}\s*from\s*["']@\/components\/common\/external-link-guard["']/)
    expect(src).toMatch(/handleLinkClick/)
    expect(src).toMatch(/<ExternalLinkGuardModal/)
  })
})

describe("UX-4 非 Streamdown 外链替换契约", () => {
  it("research-report-card.tsx 来源列表必须使用 SafeExternalLink", () => {
    const src = readSrc("src/components/pages/new/research-report-card.tsx")
    expect(src).toMatch(/import\s*\{[^}]*SafeExternalLink[^}]*\}\s*from\s*["']@\/components\/common\/external-link-guard["']/)
    expect(src).toMatch(/<SafeExternalLink\s+url=\{s\.url\}/)
    expect(src).not.toMatch(/<a\s+href=\{s\.url\}/)
  })

  it("sources-drawer.tsx 必须使用 SafeExternalLink 展示来源 URL", () => {
    const src = readSrc("src/components/pages/new/research-report-card-v2/sources-drawer.tsx")
    expect(src).toMatch(/import\s*\{[^}]*SafeExternalLink[^}]*\}\s*from\s*["']@\/components\/common\/external-link-guard["']/)
    expect(src).toMatch(/<SafeExternalLink\s+url=\{source\.url\}/)
    expect(src).not.toMatch(/<a\s+href=\{source\.url\}/)
  })

  it("search-result-card.tsx 必须使用 ExternalLinkGuardModal", () => {
    const src = readSrc("src/components/search/search-result-card.tsx")
    expect(src).toMatch(/import\s*\{[^}]*ExternalLinkGuardModal[^}]*\}\s*from\s*["']@\/components\/common\/external-link-guard["']/)
    expect(src).toMatch(/<ExternalLinkGuardModal/)
  })

  it("answer-evidence-item.tsx 必须使用 SafeExternalLink 展示证据 URI", () => {
    const src = readSrc("src/components/conversation/answer/answer-evidence-item.tsx")
    expect(src).toMatch(/import\s*\{[^}]*SafeExternalLink[^}]*\}\s*from\s*["']@\/components\/common\/external-link-guard["']/)
    expect(src).toMatch(/<SafeExternalLink\s+url=\{evidence\.uri!\}/)
    expect(src).not.toMatch(/<a\s+href=\{evidence\.uri\}/)
  })
})
