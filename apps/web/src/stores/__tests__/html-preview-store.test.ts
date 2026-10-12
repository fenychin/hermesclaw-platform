import { describe, it, expect, beforeEach } from "vitest";
import { useHtmlPreviewStore, toPrintableHtml } from "../html-preview-store";

describe("html-preview-store", () => {
  beforeEach(() => {
    useHtmlPreviewStore.setState({
      html: "",
      title: "HTML 预览",
      open: false,
      fullscreen: false,
      previewKey: "",
    });
  });

  it("openPreview 写入 html/title 并打开侧边栏（全屏复位为 false）", () => {
    useHtmlPreviewStore.getState().openPreview("<h1>hi</h1>", { title: "名片效果" });
    const s = useHtmlPreviewStore.getState();
    expect(s.html).toBe("<h1>hi</h1>");
    expect(s.title).toBe("名片效果");
    expect(s.open).toBe(true);
    expect(s.fullscreen).toBe(false);
    expect(s.previewKey).toBeTruthy();
  });

  it("closePreview 关闭侧边栏（保留已预览内容）", () => {
    useHtmlPreviewStore.getState().openPreview("<p>x</p>");
    useHtmlPreviewStore.getState().closePreview();
    expect(useHtmlPreviewStore.getState().open).toBe(false);
    expect(useHtmlPreviewStore.getState().html).toBe("<p>x</p>");
  });

  it("toggleFullscreen 切换全屏态", () => {
    useHtmlPreviewStore.getState().openPreview("<p>x</p>");
    expect(useHtmlPreviewStore.getState().fullscreen).toBe(false);
    useHtmlPreviewStore.getState().toggleFullscreen();
    expect(useHtmlPreviewStore.getState().fullscreen).toBe(true);
    useHtmlPreviewStore.getState().toggleFullscreen();
    expect(useHtmlPreviewStore.getState().fullscreen).toBe(false);
  });

  it("openPreview 提供自定义 key 时使用该 key（供 iframe 稳定复用）", () => {
    useHtmlPreviewStore.getState().openPreview("<b>a</b>", { key: "html:5:<b>a</" });
    expect(useHtmlPreviewStore.getState().previewKey).toBe("html:5:<b>a</");
  });
});

describe("toPrintableHtml", () => {
  it("完整文档透传", () => {
    const doc = "<!DOCTYPE html>\n<html><head></head><body>ok</body></html>";
    expect(toPrintableHtml(doc)).toBe(doc);
  });

  it("片段内容包裹为完整 HTML 文档", () => {
    const html = toPrintableHtml("<h1>Hello</h1><p>World</p>");
    expect(html).toMatch(/^<!DOCTYPE html>/);
    expect(html).toContain("<body");
    expect(html).toContain("<h1>Hello</h1>");
    expect(html).toContain("</html>");
  });

  it("SVG 片段包裹为完整 HTML 文档", () => {
    const html = toPrintableHtml('<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>');
    expect(html).toMatch(/^<!DOCTYPE html>/);
    expect(html).toContain("<svg");
    expect(html).toContain("</html>");
  });

  it("无标签纯文本也包裹（不抛错）", () => {
    const html = toPrintableHtml("just text");
    expect(html).toMatch(/^<!DOCTYPE html>/);
    expect(html).toContain("just text");
  });

  it("以 <head> 开头的片段被识别为文档透传", () => {
    const html = toPrintableHtml("<head><style>body{}</style></head><body>1</body>");
    expect(html.startsWith("<head>")).toBe(true);
  });
});