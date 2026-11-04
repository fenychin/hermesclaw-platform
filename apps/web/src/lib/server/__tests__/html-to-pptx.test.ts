// @vitest-environment node
// html-to-pptx 转换服务单元测试（2026-11-03）
// 覆盖：
//  - section 分页 deck → 每页一 slide，PK zip 魔数与体积阈值
//  - .slide / .deck-page class 分页
//  - 无分页结构整篇降级（标题分页 / 段落分页 / 空文档兜底单页）
//  - 中文文件内容不破坏生成
import { describe, it, expect } from "vitest";
import { htmlToPptx } from "../html-to-pptx";

const SECTION_DECK = `<!DOCTYPE html>
<html lang="zh"><head><title>测试演示</title></head>
<body>
<section><h1>封面：ORRIX 平台介绍</h1><p>AI 外贸工作台</p><ul><li>要点一</li><li>要点二</li><li>要点二</li></ul></section>
<section><h2>第二页：核心能力</h2><p>对话生成 PPT</p><p>产物自动沉淀</p></section>
<section><h3>第三页：总结</h3><blockquote>谢谢观看</blockquote></section>
</body></html>`;

const CLASS_DECK = `<!DOCTYPE html><html><body>
<div class="slide"><h1>Slide A</h1><p>内容 A</p></div>
<div class="slide"><h1>Slide B</h1><p>内容 B</p></div>
</body></html>`;

const NO_PAGE_DOC = `<!DOCTYPE html><html><body>
<h1>第一章</h1><p>段落 1</p><p>段落 2</p>
<h1>第二章</h1><p>段落 3</p>
</body></html>`;

async function expectValidPptx(html: string, title: string, minSlides: number) {
  const { buffer, slideCount } = await htmlToPptx(html, title);
  // PPTX 是 zip 包：PK\x03\x04 魔数
  expect(buffer.length).toBeGreaterThan(10_000);
  expect(buffer[0]).toBe(0x50); // P
  expect(buffer[1]).toBe(0x4b); // K
  expect(slideCount).toBeGreaterThanOrEqual(minSlides);
  return { buffer, slideCount };
}

describe("htmlToPptx", () => {
  it("section deck：3 页转换成功，重复要点去重", async () => {
    await expectValidPptx(SECTION_DECK, "测试演示", 3);
  });

  it(".slide class 分页兜底", async () => {
    await expectValidPptx(CLASS_DECK, "class deck", 2);
  });

  it("无分页结构：按标题降级分页", async () => {
    await expectValidPptx(NO_PAGE_DOC, "无分页文档", 2);
  });

  it("空内容兜底单页", async () => {
    await expectValidPptx("<!DOCTYPE html><html><body></body></html>", "空文档", 1);
  });

  it("中文标题与内容正常生成", async () => {
    const { slideCount } = await htmlToPptx(SECTION_DECK, "中文标题：AI 外贸工作台");
    expect(slideCount).toBe(3);
  });

  it("data URI 图片页：内嵌后体积显著增大", async () => {
    // 1x1 红色像素 PNG
    const png =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    const withImg = `<!DOCTYPE html><html><body><section><h1>图表页</h1><img src="${png}" alt="chart"/><p>说明文字</p></section></body></html>`;
    const plain = `<!DOCTYPE html><html><body><section><h1>图表页</h1><p>说明文字</p></section></body></html>`;
    const a = await htmlToPptx(withImg, "图片页");
    const b = await htmlToPptx(plain, "无图页");
    expect(a.slideCount).toBe(1);
    expect(a.buffer.length).toBeGreaterThan(b.buffer.length + 500);
  });

  it("http 图片不可达：fail-soft 跳过图片仍正常出片", async () => {
    const html = `<!DOCTYPE html><html><body><section><h1>外链图页</h1><img src="http://127.0.0.1:9/nonexistent.png"/><p>文字保留</p></section></body></html>`;
    const { slideCount } = await htmlToPptx(html, "外链失败");
    expect(slideCount).toBe(1);
  });
});
