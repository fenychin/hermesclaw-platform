/**
 * PDF 管线端到端集成测试（真实 Chromium）
 *
 * 默认跳过（避免常规 CI 启动浏览器）；置 COMPASS_PDF_E2E=1 运行：
 *   COMPASS_PDF_E2E=1 npx vitest run src/app/api/diagnosis/proposals/pdf/__tests__/pdf.real-browser.test.ts
 */

import { describe, expect, it } from "vitest";
import { renderProposalHtml } from "@/lib/server/compass-pdf-html";

const e2e = process.env.COMPASS_PDF_E2E === "1";

describe.skipIf(!e2e)("PDF 管线端到端（真实 Chromium，需 COMPASS_PDF_E2E=1）", () => {
  it("Markdown → 矢量 PDF（%PDF 魔数 + 多页 + 真实分页）", async () => {
    const { chromium } = await import("playwright");
    const markdown = [
      "# 端到端验证方案",
      "",
      "## 一、执行摘要与三本经营账",
      "",
      "| 经营账 | 金额 | 比例条 |",
      "| --- | --- | --- |",
      "| 省人账 | HK$79,200 | ██████░░░░ 60% |",
      "| 省钱账 | HK$170,000 | ██████████ 100% |",
      "",
      Array.from({ length: 60 }, (_, i) => `${i + 1}. 这是一个用于撑起多页分页的段落条目，验证跨页断行与表头重复。`).join("\n"),
      "",
      "## 二、属地合规与治理边界分析",
      "",
      "结尾段落，用于验证最后一页渲染完整。",
    ].join("\n");

    const html = renderProposalHtml({ title: "端到端验证方案", meta: "E2E", markdown });

    const browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext({
        javaScriptEnabled: false,
        viewport: { width: 794, height: 1123 },
      });
      const page = await context.newPage();
      await page.setContent(html, { waitUntil: "load" });
      const pdf = await page.pdf({ format: "A4", printBackground: true, margin: { top: 0, right: 0, bottom: 0, left: 0 } });
      await context.close();

      expect(pdf.length).toBeGreaterThan(10_000);
      expect(Buffer.from(pdf.subarray(0, 5)).toString()).toBe("%PDF-");
      // 多页内容 → 至少 3 页（60 个条目 + 两个章节）
      const pageMarkerCount = (Buffer.from(pdf).toString("latin1").match(/\/Type\s*\/Page[^s]/g) ?? []).length;
      expect(pageMarkerCount).toBeGreaterThanOrEqual(3);
    } finally {
      await browser.close();
    }
  });
});
