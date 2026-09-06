// @vitest-environment jsdom
/**
 * 代码框「眼睛」HTML 预览入口回归测试
 *
 * 验证：HTML/SVG 代码块在工具栏渲染"眼睛"预览按钮，点击后把代码内容写入
 * useHtmlPreviewStore（供右侧 <HtmlPreviewSidebar /> 渲染真实网页效果）；
 * 非网页语言（python/ts）不渲染预览按钮。
 */
import { describe, it, expect, afterEach, beforeEach } from "vitest";
import { render, cleanup, waitFor, screen, fireEvent } from "@testing-library/react";
import { MarkdownRenderer } from "../markdown-renderer";
import { useHtmlPreviewStore } from "@/stores/html-preview-store";

afterEach(() => cleanup());

const WAIT_TIMEOUT = { timeout: 15000 } as const;

beforeEach(() => {
  useHtmlPreviewStore.setState({
    html: "",
    title: "HTML 预览",
    open: false,
    fullscreen: false,
    previewKey: "",
  });
});

describe("CodeBlock 眼睛预览按钮", () => {
  it("html 代码块渲染眼睛按钮", async () => {
    render(<MarkdownRenderer content={"```html\n<h1>hi</h1>\n```"} />);
    await waitFor(() => {
      expect(screen.getByTestId("code-block-html-preview")).toBeTruthy();
    }, WAIT_TIMEOUT);
  });

  it("svg 代码块渲染眼睛按钮", async () => {
    render(<MarkdownRenderer content={'```svg\n<svg viewBox="0 0 10 10"><circle r="4"/></svg>\n```'} />);
    await waitFor(() => {
      expect(screen.getByTestId("code-block-html-preview")).toBeTruthy();
    }, WAIT_TIMEOUT);
  });

  it("python 代码块不渲染眼睛按钮", async () => {
    render(<MarkdownRenderer content={"```python\nprint('hi')\n```"} />);
    await new Promise((r) => setTimeout(r, 50));
    await waitFor(() => {
      expect(screen.queryByTestId("code-block-html-preview")).toBeNull();
    }, WAIT_TIMEOUT);
  });

  it("点击眼睛按钮把代码内容写入预览 store 并打开侧边栏", async () => {
    const code = "<button>点击我</button>";
    render(<MarkdownRenderer content={"```html\n" + code + "\n```"} />);
    const eye = await screen.findByTestId("code-block-html-preview", undefined, WAIT_TIMEOUT);
    fireEvent.click(eye);
    const s = useHtmlPreviewStore.getState();
    expect(s.html).toContain(code);
    expect(s.open).toBe(true);
    expect(s.previewKey).toContain("html:");
  });

  it("同一 html 代码块重复点击时 previewKey 稳定（避免 iframe 无谓重载）", async () => {
    const code = "<b>stable</b>";
    render(<MarkdownRenderer content={"```html\n" + code + "\n```"} />);
    const eye = await screen.findByTestId("code-block-html-preview", undefined, WAIT_TIMEOUT);
    fireEvent.click(eye);
    const k1 = useHtmlPreviewStore.getState().previewKey;
    fireEvent.click(eye);
    const k2 = useHtmlPreviewStore.getState().previewKey;
    expect(k1).toBe(k2);
  });
});