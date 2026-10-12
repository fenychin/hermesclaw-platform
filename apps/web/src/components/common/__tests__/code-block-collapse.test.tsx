// @vitest-environment jsdom
/**
 * 代码框超长代码自动折叠回归测试
 *
 * 需求：对话框一次性输出数百行 HTML/PPT 代码导致代码框过高、不便阅读；
 * 生成完成后默认折叠超长代码，用户点击「展开」后再阅读。
 *
 * 验证点：
 *  - 短代码（≤24 行）不渲染折叠开关，保持展开
 *  - 超长代码（>24 行）生成完成后默认折叠
 *  - 点击「展开/折叠」开关可切换
 *  - 折叠状态下点击代码区渐变遮罩即可展开（点击即展开）
 *  - 折叠状态下「眼睛」HTML 预览按钮仍可用
 *  - 流式动画→完成 过程中自动折叠
 */
import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup, waitFor, screen, fireEvent } from "@testing-library/react";
import { MarkdownRenderer } from "../markdown-renderer";

afterEach(() => cleanup());

const WAIT_TIMEOUT = { timeout: 15000 } as const;

const longHtml = Array.from({ length: 40 }, (_, i) => `<div id="row-${i}">line ${i}</div>`).join("\n");
const shortHtml = `<h1>hi</h1>`;

const longMd = `\`\`\`html\n${longHtml}\n\`\`\``;
const shortMd = `\`\`\`html\n${shortHtml}\n\`\`\``;

describe("CodeBlock 超长代码折叠", () => {
  it("短代码（≤24 行）不渲染折叠开关", async () => {
    render(<MarkdownRenderer content={shortMd} />);
    await new Promise((r) => setTimeout(r, 50));
    await waitFor(() => {
      expect(screen.queryByTestId("code-block-collapse-toggle")).toBeNull();
      expect(screen.queryByTestId("code-block-collapsed-cover")).toBeNull();
    }, WAIT_TIMEOUT);
  });

  it("超长代码生成完成后默认折叠（显示「展开」+ 渐变遮罩）", async () => {
    render(<MarkdownRenderer content={longMd} />);
    const toggle = await screen.findByTestId("code-block-collapse-toggle", undefined, WAIT_TIMEOUT);
    await waitFor(() => {
      expect(toggle.textContent).toContain("展开");
      expect(screen.getByTestId("code-block-collapsed-cover")).toBeTruthy();
    }, WAIT_TIMEOUT);
  });

  it("点击「展开」开关展开代码，再次点击折叠", async () => {
    render(<MarkdownRenderer content={longMd} />);
    const toggle = await screen.findByTestId("code-block-collapse-toggle", undefined, WAIT_TIMEOUT);
    // 初始：折叠
    expect(screen.getByTestId("code-block-collapsed-cover")).toBeTruthy();
    // 点击展开
    fireEvent.click(toggle);
    await waitFor(() => {
      expect(screen.queryByTestId("code-block-collapsed-cover")).toBeNull();
      expect(toggle.textContent).toContain("折叠");
    }, WAIT_TIMEOUT);
    // 再次点击折叠
    fireEvent.click(toggle);
    await waitFor(() => {
      expect(screen.getByTestId("code-block-collapsed-cover")).toBeTruthy();
      expect(toggle.textContent).toContain("展开");
    }, WAIT_TIMEOUT);
  });

  it("折叠状态下点击代码区遮罩即可展开", async () => {
    render(<MarkdownRenderer content={longMd} />);
    const cover = await screen.findByTestId("code-block-collapsed-cover", undefined, WAIT_TIMEOUT);
    fireEvent.click(cover);
    await waitFor(() => {
      expect(screen.queryByTestId("code-block-collapsed-cover")).toBeNull();
    }, WAIT_TIMEOUT);
  });

  it("折叠状态下「眼睛」HTML 预览按钮仍可用", async () => {
    render(<MarkdownRenderer content={longMd} />);
    const eye = await screen.findByTestId("code-block-html-preview", undefined, WAIT_TIMEOUT);
    expect(screen.getByTestId("code-block-collapsed-cover")).toBeTruthy();
    // 折叠时仍可点击眼睛预览，不报错
    fireEvent.click(eye);
    expect(screen.getByTestId("code-block-html-preview")).toBeTruthy();
  });

  it("代码块内容完整保留在 DOM 中（折叠仅限视觉裁切）", async () => {
    render(<MarkdownRenderer content={longMd} />);
    await screen.findByTestId("code-block-collapsed-cover", undefined, WAIT_TIMEOUT);
    const codeEl = screen.getByText(/row-39/);
    expect(codeEl).toBeTruthy();
  });
});